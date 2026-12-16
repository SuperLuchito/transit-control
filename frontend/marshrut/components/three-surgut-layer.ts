import {
  MercatorCoordinate,
  type CustomLayerInterface,
  type CustomRenderMethodInput,
  type Map as MapLibreMap,
} from "maplibre-gl";
import { demoBase } from "@/lib/demo";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { AtmospherePreset, SimCartography } from "@/lib/sim-types";
import type { Coordinate } from "@/lib/telemetry";
import {
  DEFAULT_BUS_MODELS,
  createDetailedProceduralBus,
  normalizeBusModelRoot,
  type BusModelPreset,
} from "@/lib/bus-models";
import { BusHudAtlas, type BusHudItem, type BusHudTone } from "./hud-atlas";
import { buildRealisticBuildings } from "./building-geometry";
import {
  buildRoadInfrastructure,
} from "./road-infrastructure";
import { buildCityGreenery } from "./city-greenery";

export const SURGUT_ORIGIN: Coordinate = [73.4398, 61.2523];
const SHELTER_COORD: Coordinate = [73.439824, 61.248417];
const MAX_BUSES = 256;
const MAX_FORWARD_RIBBON_PTS = 96;
const DEFAULT_PROCEDURAL_MODEL_ID = "procedural-liaz";

export type RenderBusState = {
  id: string;
  routeLabel: string;
  lon: number;
  lat: number;
  headingDeg: number;
  speedKmh: number;
  tone: BusHudTone;
  selected: boolean;
  offRouteMeters?: number;
  braking: boolean;
  indicator: -1 | 0 | 1;
};

export type BusModelConfig = {
  defaultModelId: string;
  overrides: Record<string, string>;
  customModels: BusModelPreset[];
};

type AtmosphereLighting = {
  sunColor: number;
  sunIntensity: number;
  sunDir: THREE.Vector3;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  shadowOpacity: number;
  headlampEmissive: number;
  tailLampEmissive: number;
  displayEmissive: number;
  exposure: number;
};

const LIGHTING: Record<AtmospherePreset, AtmosphereLighting> = {
  day: {
    sunColor: 0xfff7eb,
    sunIntensity: 2.55,
    sunDir: new THREE.Vector3(0.55, 0.68, 0.45).normalize(),
    hemiSky: 0xd8ecff,
    hemiGround: 0x8f9988,
    hemiIntensity: 1.08,
    shadowOpacity: 0.25,
    headlampEmissive: 0.18,
    tailLampEmissive: 0.35,
    displayEmissive: 0.45,
    exposure: 1.04,
  },
  dusk: {
    sunColor: 0xffa45e,
    sunIntensity: 1.9,
    sunDir: new THREE.Vector3(-0.68, 0.38, 0.58).normalize(),
    hemiSky: 0x627fb5,
    hemiGround: 0x262c38,
    hemiIntensity: 0.85,
    shadowOpacity: 0.34,
    headlampEmissive: 1.35,
    tailLampEmissive: 1.5,
    displayEmissive: 1.0,
    exposure: 1.02,
  },
  night: {
    sunColor: 0x8ab4e6,
    sunIntensity: 1.08,
    sunDir: new THREE.Vector3(-0.52, 0.58, 0.6).normalize(),
    hemiSky: 0x2d446e,
    hemiGround: 0x151a24,
    hemiIntensity: 0.66,
    shadowOpacity: 0.38,
    headlampEmissive: 1.9,
    tailLampEmissive: 1.85,
    displayEmissive: 1.2,
    exposure: 1.0,
  },
};

function statusHexForTone(tone: BusHudTone): number {
  if (tone === "deviation") return 0xb63b36;
  if (tone === "late" || tone === "jam" || tone === "gap") return 0xc7662d;
  return 0x407bab;
}

// ============================================================================
// Clean Matte Shaders (ZERO arcade/sci-fi neon glow, NormalBlending only)
// ============================================================================

const SIMPLE_UV_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Interactive Tesla-style Dynamic Forward Path Ribbon (45m lead-ahead lane carpet).
 * Soft translucent status-colored carpet with clean painted directional chevrons
 * gently advancing ahead of the selected bus — matte & crisp, zero neon bloom.
 */
const FORWARD_RIBBON_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTotalLength;
  varying vec2 vUv;

  void main() {
    float s = vUv.x;
    float across = abs(vUv.y - 0.5) * 2.0;

    // Crisp anti-aliased carpet body + subtle clean side rails
    float bodyEdge = 1.0 - smoothstep(0.88, 1.0, across);
    float sideRail = smoothstep(0.76, 0.85, across) * (1.0 - smoothstep(0.92, 0.99, across));

    // Smooth entry near bus front bumper and soft taper fade-out toward the 45m tip
    float fadeIn = smoothstep(0.0, 2.2, s);
    float fadeOut = 1.0 - smoothstep(max(4.0, uTotalLength - 11.0), max(5.0, uTotalLength), s);
    float longitudinal = fadeIn * fadeOut;

    // Clean painted forward directional chevrons advancing gently along the path
    float spacing = 7.2;
    float chevronShift = across * 1.45;
    float phase = fract((s + chevronShift) / spacing);
    float band = smoothstep(0.08, 0.15, phase) * (1.0 - smoothstep(0.24, 0.31, phase));
    float chevronWidth = 1.0 - smoothstep(0.64, 0.76, across);
    float chevron = band * chevronWidth;

    vec3 carpetCol = mix(uColor, vec3(1.0), chevron * 0.62 + sideRail * 0.25);
    float alpha = (bodyEdge * 0.42 + sideRail * 0.17 + chevron * 0.30) * longitudinal;
    if (alpha < 0.01) discard;

    gl_FragColor = vec4(carpetCol, clamp(alpha, 0.0, 0.84));
    #include <colorspace_fragment>
  }
`;

/**
 * Exact Mercator-aligned Surgut floating-origin coordinate converter.
 * Maps [lon, lat] into local meters (X=East, Y=Up, Z=South) with zero drift vs MapLibre layers.
 */
export class SurgutProjection {
  readonly originMc: MercatorCoordinate;
  readonly meterScale: number;
  readonly originMatrix: THREE.Matrix4;

  constructor(origin: Coordinate = SURGUT_ORIGIN) {
    this.originMc = MercatorCoordinate.fromLngLat(origin, 0);
    this.meterScale = this.originMc.meterInMercatorCoordinateUnits();

    const translate = new THREE.Matrix4().makeTranslation(
      this.originMc.x,
      this.originMc.y,
      this.originMc.z,
    );
    const scale = new THREE.Matrix4().makeScale(
      this.meterScale,
      -this.meterScale,
      this.meterScale,
    );
    const rotX = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    this.originMatrix = translate.multiply(scale).multiply(rotX);
  }

  lngLatToLocal(lon: number, lat: number): { x: number; z: number } {
    const mc = MercatorCoordinate.fromLngLat([lon, lat], 0);
    return {
      x: (mc.x - this.originMc.x) / this.meterScale,
      z: (mc.y - this.originMc.y) / this.meterScale,
    };
  }
}

type InstancedBusPart = {
  mesh: THREE.InstancedMesh;
  material: THREE.MeshStandardMaterial;
  role: "headlamp" | "taillamp" | "brake" | "left" | "right" | "left-off" | "right-off" | "display" | "other";
};

type LoadedBusModel = {
  id: string;
  url: string;
  group: THREE.Group;
  parts: InstancedBusPart[];
  status: "loading" | "ready" | "error";
};

type WorldHandle = {
  group: THREE.Group;
  setAtmosphere(preset: AtmospherePreset): void;
  dispose(): void;
};

function extractInstancedPartsFromRoot(
  root: THREE.Object3D,
  atmosphere: AtmospherePreset,
): InstancedBusPart[] {
  const cfg = LIGHTING[atmosphere];
  const parts: InstancedBusPart[] = [];
  root.updateMatrixWorld(true);

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawGeom = obj.geometry;
    if (!rawGeom) return;

    const geom = rawGeom.clone();
    geom.applyMatrix4(obj.matrixWorld);

    const srcMat = Array.isArray(obj.material)
      ? obj.material[0]
      : obj.material;
    const name = [srcMat?.name, obj.name].filter(Boolean).join(" ").toLowerCase();

    let mat: THREE.MeshStandardMaterial;
    if (srcMat instanceof THREE.MeshStandardMaterial) {
      mat = srcMat.clone();
    } else if (srcMat && "color" in srcMat && srcMat.color instanceof THREE.Color) {
      mat = new THREE.MeshStandardMaterial({
        color: srcMat.color.clone(),
        roughness: 0.48,
        metalness: 0.1,
      });
    } else {
      mat = new THREE.MeshStandardMaterial({
        color: 0xe8ece8,
        roughness: 0.5,
      });
    }

    let role: InstancedBusPart["role"] = "other";
    if (name.includes("turn-left") || name.includes("indicator_left")) {
      role = "left";
    } else if (name.includes("turn-right") || name.includes("indicator_right")) {
      role = "right";
    } else if (name.includes("headlamp") || name.includes("headlight")) {
      role = "headlamp";
      mat.emissive = new THREE.Color(0xfff1c9);
      mat.emissiveIntensity = cfg.headlampEmissive;
    } else if (name.includes("tail") || name.includes("brake") || name.includes("задн")) {
      role = "taillamp";
      mat.emissive = new THREE.Color(0xe62938);
      mat.emissiveIntensity = cfg.tailLampEmissive;
    } else if (name.includes("destination") || name.includes("display") || name.includes("led")) {
      role = "display";
      mat.emissive = new THREE.Color(0xf5a623);
      mat.emissiveIntensity = cfg.displayEmissive;
    } else if (name.includes("glazing") || name.includes("windscreen") || name.includes("glass")) {
      mat.roughness = Math.min(mat.roughness, 0.16);
      mat.metalness = Math.max(mat.metalness, 0.32);
    }

    const im = new THREE.InstancedMesh(geom, mat, MAX_BUSES);
    im.count = 0;
    im.visible = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.castShadow = false;
    im.receiveShadow = true;
    im.frustumCulled = false;
    im.renderOrder = 10;
    parts.push({ mesh: im, material: mat, role });
    if (role === "taillamp") {
      const brake = mat.clone();
      brake.emissiveIntensity = cfg.tailLampEmissive + 2.4;
      const lamp = new THREE.InstancedMesh(geom.clone(), brake, MAX_BUSES);
      lamp.count = 0;
      lamp.visible = false;
      lamp.frustumCulled = false;
      lamp.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      parts.push({ mesh: lamp, material: brake, role: "brake" });
    }
    if ((role === "left" || role === "right") && name.includes("indicator_")) {
      const off = mat.clone();
      off.emissiveIntensity = 0;
      off.color.multiplyScalar(0.55);
      const lens = new THREE.InstancedMesh(geom.clone(), off, MAX_BUSES);
      lens.count = 0;
      lens.visible = false;
      lens.frustumCulled = false;
      lens.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mat.emissive.setHex(0xe47617);
      mat.emissiveIntensity = 1.6;
      parts.push({ mesh: lens, material: off, role: role === "left" ? "left-off" : "right-off" });
    }
  });

  return parts;
}

function attachTurnSignals(root: THREE.Object3D) {
  const material = new THREE.MeshStandardMaterial({ color: 0xf2b343, emissive: 0xe1751f, emissiveIntensity: 0.85, roughness: 0.65 });
  for (const side of [-1, 1]) {
    const group = new THREE.Group();
    const name = side === 1 ? "turn-right" : "turn-left";
    for (const x of [6.009, -6.009]) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.13, 0.24), material);
      mesh.name = name;
      mesh.position.set(x, 0.85, side * 1.04);
      group.add(mesh);
    }
    root.add(group);
  }
}

export class ThreeSurgutLayer implements CustomLayerInterface {
  readonly id = "surgut-three-3d";
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;

  readonly projection = new SurgutProjection(SURGUT_ORIGIN);

  private readonly toEnu = (lon: number, lat: number): [number, number] => {
    const p = this.projection.lngLatToLocal(lon, lat);
    return [p.x, p.z];
  };

  private map: MapLibreMap | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly gltfLoader = new GLTFLoader();

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly shadowPlane: THREE.Mesh;
  private readonly shadowMat: THREE.ShadowMaterial;
  private readonly contactShadows: THREE.InstancedMesh;
  private readonly shadowCenter = new THREE.Vector2(Infinity, Infinity);
  private readonly haze = new THREE.Fog(0xd8e5e7, 230, 1700);

  // Integrated realistic Surgut 3D world modules
  private buildingsHandle: WorldHandle | null = null;
  private roadsHandle: WorldHandle | null = null;
  private greeneryHandle: WorldHandle | null = null;
  private shelterGroup: THREE.Object3D | null = null;

  private pendingCartography: SimCartography | null = null;
  private worldRouteLines: Coordinate[][] = [];
  private worldStops: Coordinate[] = [];

  // Multi-model swappable instanced bus fleet
  private readonly busGroup = new THREE.Group();
  private readonly modelRegistry = new Map<string, LoadedBusModel>();
  private defaultBusModelId = DEFAULT_PROCEDURAL_MODEL_ID;
  private busModelOverrides: Record<string, string> = {};
  private knownPresets = new Map<string, BusModelPreset>();

  // Interactive Dynamic Forward Path Ribbon (45m Tesla-style lead-ahead carpet)
  private readonly forwardRibbonMesh: THREE.Mesh;
  private readonly forwardRibbonMat: THREE.ShaderMaterial;
  private readonly forwardRibbonPositions = new Float32Array(
    MAX_FORWARD_RIBBON_PTS * 2 * 3,
  );
  private readonly forwardRibbonUvs = new Float32Array(
    MAX_FORWARD_RIBBON_PTS * 2 * 2,
  );
  private readonly forwardRibbonIndices = new Uint16Array(
    (MAX_FORWARD_RIBBON_PTS - 1) * 6,
  );
  private readonly forwardRibbonPosAttr: THREE.BufferAttribute;
  private readonly forwardRibbonUvAttr: THREE.BufferAttribute;
  private readonly forwardRibbonPtsScratch: Array<{ x: number; z: number }> = [];

  private readonly hudAtlas = new BusHudAtlas();
  private readonly hudScene = new THREE.Scene();
  readonly hudLayer: CustomLayerInterface = {
    id: "surgut-bus-labels",
    type: "custom",
    renderingMode: "2d",
    render: (gl) => this.renderScene(gl, this.hudScene),
  };

  private atmosphere: AtmospherePreset = "day";
  private mode3d = true;
  private buses: RenderBusState[] = [];
  private disposed = false;

  // Reusable scratch objects (zero per-frame allocations)
  private readonly mvpMat = new THREE.Matrix4();
  private readonly invMvpMat = new THREE.Matrix4();
  private readonly camWorldMat = new THREE.Matrix4();
  private readonly camEye = new THREE.Vector3();
  private readonly camRight = new THREE.Vector3(1, 0, 0);
  private readonly camUp = new THREE.Vector3(0, 1, 0);
  private readonly camFwd = new THREE.Vector3(0, 0, -1);
  private readonly camBack = new THREE.Vector3(0, 0, 1);
  private readonly scratchW0 = new THREE.Vector3();
  private readonly scratchWR = new THREE.Vector3();
  private readonly scratchWF = new THREE.Vector3();
  private readonly dummyObj = new THREE.Object3D();
  private readonly hudScratch: BusHudItem[] = [];

  constructor() {
    this.camera.matrixAutoUpdate = false;

    for (const preset of DEFAULT_BUS_MODELS) {
      this.knownPresets.set(preset.id, preset);
    }

    const cfg = LIGHTING[this.atmosphere];

    this.hemiLight = new THREE.HemisphereLight(
      cfg.hemiSky,
      cfg.hemiGround,
      cfg.hemiIntensity,
    );
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(cfg.sunColor, cfg.sunIntensity);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.radius = 2.1;
    this.sunLight.shadow.bias = -0.00042;
    this.sunLight.shadow.normalBias = 0.06;
    const frustum = 340;
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 1400;
    this.sunLight.shadow.camera.left = -frustum;
    this.sunLight.shadow.camera.right = frustum;
    this.sunLight.shadow.camera.top = frustum;
    this.sunLight.shadow.camera.bottom = -frustum;
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Transparent shadow-catching ground plane right above MapLibre basemap
    this.shadowMat = new THREE.ShadowMaterial({
      color: 0x0b1220,
      opacity: cfg.shadowOpacity,
      depthWrite: false,
    });
    const groundGeom = new THREE.PlaneGeometry(2600, 2600);
    groundGeom.rotateX(-Math.PI / 2);
    this.shadowPlane = new THREE.Mesh(groundGeom, this.shadowMat);
    this.shadowPlane.position.y = 0.025;
    this.shadowPlane.receiveShadow = true;
    this.shadowPlane.frustumCulled = false;
    this.shadowPlane.renderOrder = 1;
    this.scene.add(this.shadowPlane);
    this.scene.fog = this.haze;
    const contact = new THREE.PlaneGeometry(13, 3.5);
    contact.rotateX(-Math.PI / 2);
    const contactMaterial = new THREE.ShaderMaterial({
      vertexShader: SIMPLE_UV_VERTEX.replace("vec4(position, 1.0)", "instanceMatrix * vec4(position, 1.0)"),
      fragmentShader: `
        varying vec2 vUv;
        void main() {
          vec2 sides = min(vUv, 1.0-vUv);
          float alpha = smoothstep(0.0, 0.25, sides.x) * smoothstep(0.0, 0.34, sides.y);
          gl_FragColor = vec4(0.08, 0.09, 0.1, 0.34*alpha);
        }
      `,
      transparent: true, depthWrite: false,
    });
    this.contactShadows = new THREE.InstancedMesh(contact, contactMaterial, MAX_BUSES);
    this.contactShadows.count = 0;
    this.contactShadows.frustumCulled = false;
    this.contactShadows.renderOrder = 2;
    this.contactShadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.contactShadows);

    // Pre-allocated dynamic Tesla-style 45m forward path ribbon
    for (let i = 0; i < MAX_FORWARD_RIBBON_PTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      const o = i * 6;
      this.forwardRibbonIndices[o] = a;
      this.forwardRibbonIndices[o + 1] = c;
      this.forwardRibbonIndices[o + 2] = b;
      this.forwardRibbonIndices[o + 3] = b;
      this.forwardRibbonIndices[o + 4] = c;
      this.forwardRibbonIndices[o + 5] = d;
    }
    const forwardGeom = new THREE.BufferGeometry();
    this.forwardRibbonPosAttr = new THREE.BufferAttribute(
      this.forwardRibbonPositions,
      3,
    );
    this.forwardRibbonUvAttr = new THREE.BufferAttribute(
      this.forwardRibbonUvs,
      2,
    );
    this.forwardRibbonPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.forwardRibbonUvAttr.setUsage(THREE.DynamicDrawUsage);
    forwardGeom.setAttribute("position", this.forwardRibbonPosAttr);
    forwardGeom.setAttribute("uv", this.forwardRibbonUvAttr);
    forwardGeom.setIndex(
      new THREE.BufferAttribute(this.forwardRibbonIndices, 1),
    );
    forwardGeom.setDrawRange(0, 0);

    this.forwardRibbonMat = new THREE.ShaderMaterial({
      vertexShader: SIMPLE_UV_VERTEX,
      fragmentShader: FORWARD_RIBBON_FRAGMENT,
      uniforms: {
        uColor: { value: new THREE.Color(0x2563eb) },
        uTotalLength: { value: 45.0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    this.forwardRibbonMesh = new THREE.Mesh(forwardGeom, this.forwardRibbonMat);
    this.forwardRibbonMesh.visible = false;
    this.forwardRibbonMesh.frustumCulled = false;
    this.forwardRibbonMesh.renderOrder = 8;
    this.scene.add(this.forwardRibbonMesh);

    // Synchronously build the detailed procedural LiAZ bus model so frame 0 renders immediately
    this.ensureModelLoaded(DEFAULT_PROCEDURAL_MODEL_ID);
    this.scene.add(this.busGroup);

    // Single-draw-call GPU HUD billboards
    this.hudAtlas.setAtmosphere(this.atmosphere);
    this.hudScene.add(this.hudAtlas.mesh);
  }

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.disposed = false;

    const cfg = LIGHTING[this.atmosphere];
    this.renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl,
      antialias: true,
    });
    this.renderer.autoClear = false;
    this.renderer.setPixelRatio(1);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = cfg.exposure;

    this.loadShelterAsset();
    this.ensureRequestedModelsLoaded();

    if (this.pendingCartography) {
      this.rebuildWorldAssets();
    }
  }

  onRemove() {
    this.disposed = true;
    this.disposeAllBusModels();
    this.disposeWorldAssets();

    if (this.shelterGroup) {
      this.scene.remove(this.shelterGroup);
      this.shelterGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material?.dispose();
          }
        }
      });
      this.shelterGroup = null;
    }

    this.forwardRibbonMesh.geometry.dispose();
    this.forwardRibbonMat.dispose();
    this.shadowPlane.geometry.dispose();
    this.contactShadows.geometry.dispose();
    (this.contactShadows.material as THREE.Material).dispose();
    this.shadowMat.dispose();
    this.hudAtlas.dispose();
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  setAtmosphere(preset: AtmospherePreset) {
    this.atmosphere = preset;
    const cfg = LIGHTING[preset];

    this.sunLight.color.setHex(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;
    this.hemiLight.color.setHex(cfg.hemiSky);
    this.hemiLight.groundColor.setHex(cfg.hemiGround);
    this.hemiLight.intensity = cfg.hemiIntensity;
    this.shadowMat.opacity = cfg.shadowOpacity;
    this.haze.color.setHex(preset === "day" ? 0xd8e5e7 : preset === "dusk" ? 0x454c61 : 0x252f3d);
    if (this.renderer) this.renderer.shadowMap.needsUpdate = true;
    if (this.renderer) {
      this.renderer.toneMappingExposure = cfg.exposure;
    }

    this.buildingsHandle?.setAtmosphere(preset);
    this.roadsHandle?.setAtmosphere(preset);
    this.greeneryHandle?.setAtmosphere(preset);

    for (const model of this.modelRegistry.values()) {
      for (const part of model.parts) {
        if (part.role === "headlamp") {
          part.material.emissiveIntensity = cfg.headlampEmissive;
        } else if (part.role === "taillamp" || part.role === "brake") {
          part.material.emissiveIntensity = cfg.tailLampEmissive + (part.role === "brake" ? 2.4 : 0);
        } else if (part.role === "display") {
          part.material.emissiveIntensity = cfg.displayEmissive;
        }
      }
    }

    this.hudAtlas.setAtmosphere(preset);
    this.map?.triggerRepaint();
  }

  setMode3D(mode3d: boolean) {
    this.mode3d = mode3d;
    if (this.buildingsHandle) {
      this.buildingsHandle.group.visible = mode3d;
    }
    if (this.greeneryHandle) {
      this.greeneryHandle.group.visible = mode3d;
    }
    if (this.shelterGroup) {
      this.shelterGroup.visible = mode3d;
    }
    this.shadowPlane.visible = mode3d;
    this.map?.triggerRepaint();
  }

  setCartography(cartography: SimCartography | null) {
    this.pendingCartography = cartography;
    if (!this.map) return;
    this.rebuildWorldAssets();
  }

  setWorldContext(
    cartography: SimCartography | null,
    routeLines: Coordinate[][],
    stops: Coordinate[],
  ) {
    const cartoChanged = cartography !== this.pendingCartography;
    this.pendingCartography = cartography;
    this.worldRouteLines = routeLines;
    this.worldStops = stops;
    if (!this.map) return;

    if (cartoChanged) {
      this.rebuildWorldAssets();
    } else if (this.pendingCartography) {
      this.rebuildRoadInfrastructureOnly();
    }
  }

  /**
   * Instant hot-swap of global fleet bus model, per-bus model overrides, and custom Blender .glb uploads.
   */
  setBusModels(config: BusModelConfig) {
    this.defaultBusModelId = config.defaultModelId || DEFAULT_PROCEDURAL_MODEL_ID;
    this.busModelOverrides = { ...config.overrides };

    const activeIds = new Set<string>();
    this.knownPresets.clear();
    for (const p of DEFAULT_BUS_MODELS) {
      this.knownPresets.set(p.id, p);
      activeIds.add(p.id);
      if (p.detailUrl) {
        const detailId = p.id + ":detail";
        this.knownPresets.set(detailId, { ...p, id: detailId, url: p.detailUrl });
        activeIds.add(detailId);
      }
    }
    for (const p of config.customModels) {
      this.knownPresets.set(p.id, p);
      activeIds.add(p.id);
    }

    // Dispose removed custom models that are no longer registered
    for (const [id, loaded] of this.modelRegistry.entries()) {
      if (!activeIds.has(id) && id !== DEFAULT_PROCEDURAL_MODEL_ID) {
        this.disposeLoadedModel(loaded);
        this.modelRegistry.delete(id);
      }
    }

    this.ensureRequestedModelsLoaded();
    this.syncBusInstances();
    this.map?.triggerRepaint();
  }

  setBuses(buses: RenderBusState[]) {
    this.buses = buses;
  }

  /**
   * Updates the 45m Tesla-style forward path lane carpet directly ahead of the selected bus.
   * Zero per-frame heap allocations via pre-allocated dynamic BufferAttributes.
   */
  setForwardRibbon(coords: Coordinate[], tone: BusHudTone) {
    if (!coords || coords.length < 2) {
      this.forwardRibbonMesh.visible = false;
      this.forwardRibbonMesh.geometry.setDrawRange(0, 0);
      return;
    }

    const count = Math.min(coords.length, MAX_FORWARD_RIBBON_PTS);
    const pts = this.forwardRibbonPtsScratch;
    pts.length = count;
    for (let i = 0; i < count; i++) {
      const p = this.projection.lngLatToLocal(coords[i][0], coords[i][1]);
      pts[i] = p;
    }

    const halfWidth = 1.25; // ~3.44m crisp lane carpet
    const y = 0.19;
    let dist = 0;

    for (let i = 0; i < count; i++) {
      const p = pts[i];
      if (i > 0) {
        dist += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      }

      let tx = 0;
      let tz = 0;
      if (i === 0) {
        tx = pts[1].x - p.x;
        tz = pts[1].z - p.z;
      } else if (i === count - 1) {
        tx = p.x - pts[i - 1].x;
        tz = p.z - pts[i - 1].z;
      } else {
        const dx1 = p.x - pts[i - 1].x;
        const dz1 = p.z - pts[i - 1].z;
        const l1 = Math.hypot(dx1, dz1) || 1;
        const dx2 = pts[i + 1].x - p.x;
        const dz2 = pts[i + 1].z - p.z;
        const l2 = Math.hypot(dx2, dz2) || 1;
        tx = dx1 / l1 + dx2 / l2;
        tz = dz1 / l1 + dz2 / l2;
      }
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;

      const px = -tz * halfWidth;
      const pz = tx * halfWidth;

      const posOff = i * 6;
      this.forwardRibbonPositions[posOff] = p.x - px;
      this.forwardRibbonPositions[posOff + 1] = y;
      this.forwardRibbonPositions[posOff + 2] = p.z - pz;
      this.forwardRibbonPositions[posOff + 3] = p.x + px;
      this.forwardRibbonPositions[posOff + 4] = y;
      this.forwardRibbonPositions[posOff + 5] = p.z + pz;

      const uvOff = i * 4;
      this.forwardRibbonUvs[uvOff] = dist;
      this.forwardRibbonUvs[uvOff + 1] = 0;
      this.forwardRibbonUvs[uvOff + 2] = dist;
      this.forwardRibbonUvs[uvOff + 3] = 1;
    }

    this.forwardRibbonPosAttr.needsUpdate = true;
    this.forwardRibbonUvAttr.needsUpdate = true;
    this.forwardRibbonMesh.geometry.setDrawRange(0, (count - 1) * 6);
    this.forwardRibbonMat.uniforms.uColor.value.setHex(statusHexForTone(tone));
    this.forwardRibbonMat.uniforms.uTotalLength.value = Math.max(4.0, dist);
    this.forwardRibbonMesh.visible = true;
  }

  private disposeWorldAssets() {
    if (this.buildingsHandle) {
      this.scene.remove(this.buildingsHandle.group);
      this.buildingsHandle.dispose();
      this.buildingsHandle = null;
    }
    if (this.roadsHandle) {
      this.scene.remove(this.roadsHandle.group);
      this.roadsHandle.dispose();
      this.roadsHandle = null;
    }
    if (this.greeneryHandle) {
      this.scene.remove(this.greeneryHandle.group);
      this.greeneryHandle.dispose();
      this.greeneryHandle = null;
    }
  }

  private rebuildRoadInfrastructureOnly() {
    if (this.roadsHandle) {
      this.scene.remove(this.roadsHandle.group);
      this.roadsHandle.dispose();
      this.roadsHandle = null;
    }
    if (!this.pendingCartography) return;

    const roads = buildRoadInfrastructure(
      this.pendingCartography,
      this.worldRouteLines,
      this.worldStops,
      SURGUT_ORIGIN,
      this.toEnu,
    );
    roads.setAtmosphere(this.atmosphere);
    this.roadsHandle = roads;
    this.scene.add(roads.group);
    this.map?.triggerRepaint();
  }

  private rebuildWorldAssets() {
    this.disposeWorldAssets();
    const cartography = this.pendingCartography;
    if (!cartography) return;

    // 1. Realistic 3D road surfaces, curbs, dashed markings, zebra crosswalks, lane arrows
    const roads = buildRoadInfrastructure(
      cartography,
      this.worldRouteLines,
      this.worldStops,
      SURGUT_ORIGIN,
      this.toEnu,
    );
    roads.setAtmosphere(this.atmosphere);
    this.roadsHandle = roads;
    this.scene.add(roads.group);

    // 2. Realistic architectural 3D buildings (socle, sky-blue window facades, parapets, penthouses)
    const buildings = buildRealisticBuildings(cartography, this.toEnu);
    buildings.setAtmosphere(this.atmosphere);
    buildings.group.visible = this.mode3d;
    this.buildingsHandle = buildings;
    this.scene.add(buildings.group);

    // 3. Instanced realistic Siberian trees (deciduous & conifers, zero overlap with roads/buildings)
    const greenery = buildCityGreenery(cartography, SURGUT_ORIGIN, this.toEnu);
    greenery.setAtmosphere(this.atmosphere);
    greenery.group.visible = this.mode3d;
    this.greeneryHandle = greenery;
    this.scene.add(greenery.group);

    if (this.renderer) this.renderer.shadowMap.needsUpdate = true;
    this.map?.triggerRepaint();
  }

  private disposeLoadedModel(loaded: LoadedBusModel) {
    this.busGroup.remove(loaded.group);
    for (const part of loaded.parts) {
      part.mesh.geometry.dispose();
      part.material.dispose();
    }
    loaded.parts = [];
  }

  private disposeAllBusModels() {
    for (const loaded of this.modelRegistry.values()) {
      this.disposeLoadedModel(loaded);
    }
    this.modelRegistry.clear();
  }

  private ensureRequestedModelsLoaded() {
    const needed = new Set<string>();
    needed.add(DEFAULT_PROCEDURAL_MODEL_ID);
    needed.add(this.defaultBusModelId);
    for (const modelId of Object.values(this.busModelOverrides)) {
      if (modelId) needed.add(modelId);
    }
    for (const id of needed) {
      this.ensureModelLoaded(id);
      if (this.knownPresets.has(id + ":detail")) this.ensureModelLoaded(id + ":detail");
    }
  }

  private ensureModelLoaded(modelId: string) {
    const preset = this.knownPresets.get(modelId);
    const url =
      preset?.url ??
      (modelId === DEFAULT_PROCEDURAL_MODEL_ID ? "procedural:liaz" : "");
    if (!url) return;

    const existing = this.modelRegistry.get(modelId);
    if (existing && existing.url === url) return;
    if (existing) {
      this.disposeLoadedModel(existing);
      this.modelRegistry.delete(modelId);
    }

    const group = new THREE.Group();
    group.name = `bus-model-${modelId}`;
    this.busGroup.add(group);

    if (url.startsWith("procedural:")) {
      const proceduralRoot = createDetailedProceduralBus();
      attachTurnSignals(proceduralRoot);
      const parts = extractInstancedPartsFromRoot(
        proceduralRoot,
        this.atmosphere,
      );
      for (const p of parts) group.add(p.mesh);
      this.modelRegistry.set(modelId, {
        id: modelId,
        url,
        group,
        parts,
        status: "ready",
      });
      return;
    }

    const entry: LoadedBusModel = {
      id: modelId,
      url,
      group,
      parts: [],
      status: "loading",
    };
    this.modelRegistry.set(modelId, entry);

    this.gltfLoader.load(
      url,
      (gltf) => {
        if (this.disposed || this.modelRegistry.get(modelId) !== entry) return;
        try {
          const normalized = normalizeBusModelRoot(gltf.scene, preset?.lengthM ?? 12, preset?.front);
          if (modelId === "surgut-glb") attachTurnSignals(normalized);
          const parts = extractInstancedPartsFromRoot(
            normalized,
            this.atmosphere,
          );
          if (parts.length > 0) {
            for (const p of parts) entry.group.add(p.mesh);
            entry.parts = parts;
            entry.status = "ready";
            this.syncBusInstances();
            this.map?.triggerRepaint();
          } else {
            entry.status = "error";
          }
        } catch (err) {
          console.warn(`Failed to normalize bus model "${modelId}":`, err);
          entry.status = "error";
        }
      },
      undefined,
      (err) => {
        if (this.disposed || this.modelRegistry.get(modelId) !== entry) return;
        console.warn(`Failed to load bus model "${modelId}" (${url}):`, err);
        entry.status = "error";
      },
    );
  }

  private loadShelterAsset() {
    this.gltfLoader.load(
      demoBase + "/models/park-za-saymoy-shelter.glb",
      (gltf) => {
        if (this.disposed) return;
        const root = gltf.scene;
        const pos = this.projection.lngLatToLocal(
          SHELTER_COORD[0],
          SHELTER_COORD[1],
        );
        root.position.set(pos.x, 0.04, pos.z);
        root.rotation.y = (-76 * Math.PI) / 180;
        root.visible = this.mode3d;
        root.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
            obj.renderOrder = 9;
          }
        });
        if (this.renderer) this.renderer.shadowMap.needsUpdate = true;
        this.shelterGroup = root;
        this.scene.add(root);
        this.map?.triggerRepaint();
      },
      undefined,
      () => {
        /* Shelter is an optional visual landmark */
      },
    );
  }

  private resolveReadyModelId(vehicleId: string, selected: boolean): string {
    const desired =
      this.busModelOverrides[vehicleId] || this.defaultBusModelId;
    if (this.mode3d && selected && this.modelRegistry.get(desired + ":detail")?.status === "ready") {
      return desired + ":detail";
    }
    const loaded = this.modelRegistry.get(desired);
    if (loaded && loaded.status === "ready" && loaded.parts.length > 0) {
      return desired;
    }
    return DEFAULT_PROCEDURAL_MODEL_ID;
  }

  private syncBusInstances() {
    const bounds = this.map?.getBounds();
    const visible = bounds ? this.buses.filter((bus) => (
      bus.lon >= bounds.getWest() - 0.0006 && bus.lon <= bounds.getEast() + 0.0006 &&
      bus.lat >= bounds.getSouth() - 0.0003 && bus.lat <= bounds.getNorth() + 0.0003
    )) : this.buses;
    const count = Math.min(visible.length, MAX_BUSES);
    this.hudScratch.length = 0;
    this.contactShadows.count = count;
    for (const model of this.modelRegistry.values()) {
      for (const part of model.parts) part.mesh.count = 0;
    }

    for (let i = 0; i < count; i++) {
      const bus = visible[i];
      const local = this.projection.lngLatToLocal(bus.lon, bus.lat);
      const rotY = ((90 - bus.headingDeg) * Math.PI) / 180;

      this.dummyObj.position.set(local.x, 0.06, local.z);
      this.dummyObj.rotation.set(0, rotY, 0);
      this.dummyObj.scale.set(1, 1, 1);
      this.dummyObj.updateMatrix();

      const modelId = this.resolveReadyModelId(bus.id, bus.selected);
      const model = this.modelRegistry.get(modelId);
      if (model) {
        for (const part of model.parts) {
          if ((part.role === "brake" && !bus.braking) || (part.role === "taillamp" && bus.braking) ||
              (part.role === "left" && bus.indicator !== -1) || (part.role === "right" && bus.indicator !== 1) ||
              (part.role === "left-off" && bus.indicator === -1) || (part.role === "right-off" && bus.indicator === 1)) continue;
          part.mesh.setMatrixAt(part.mesh.count++, this.dummyObj.matrix);
        }
      }
      this.dummyObj.position.y = 0.075;
      this.dummyObj.updateMatrix();
      this.contactShadows.setMatrixAt(i, this.dummyObj.matrix);

      this.hudScratch.push({
        id: bus.id,
        routeLabel: bus.routeLabel,
        speedKmh: bus.speedKmh,
        tone: bus.tone,
        selected: bus.selected,
        offRouteMeters: bus.offRouteMeters,
        x: local.x,
        y: 0.06,
        z: local.z,
      });
    }

    this.contactShadows.instanceMatrix.needsUpdate = count > 0;
    for (const model of this.modelRegistry.values()) {
      for (const part of model.parts) {
        part.mesh.visible = part.mesh.count > 0;
        if (part.mesh.visible) part.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  get visibleHudCount() {
    return this.hudAtlas.visibleCount;
  }

  modelIdFor(vehicleId: string) {
    return this.resolveReadyModelId(vehicleId, this.buses.some((bus) => bus.id === vehicleId && bus.selected));
  }

  private syncCameraFromMapLibre(options: CustomRenderMethodInput) {
    const mainMatrix = options.defaultProjectionData.mainMatrix;
    this.mvpMat.fromArray(mainMatrix as unknown as number[]);
    this.mvpMat.multiply(this.projection.originMatrix);

    this.invMvpMat.copy(this.mvpMat).invert();
    const e = this.invMvpMat.elements;
    const wEye = e[11];

    if (Math.abs(wEye) > 1e-12 && Number.isFinite(wEye)) {
      this.camEye.set(e[8] / wEye, e[9] / wEye, e[10] / wEye);
      this.scratchW0.set(0, 0, 0).applyMatrix4(this.invMvpMat);
      this.scratchWR.set(0.2, 0, 0).applyMatrix4(this.invMvpMat);
      this.scratchWF.set(0, 0, 0.5).applyMatrix4(this.invMvpMat);

      this.camFwd.subVectors(this.scratchWF, this.camEye).normalize();
      this.camRight.subVectors(this.scratchWR, this.scratchW0).normalize();
      this.camUp.crossVectors(this.camRight, this.camFwd).normalize();
      this.camBack.copy(this.camFwd).negate();
      this.camRight.crossVectors(this.camUp, this.camBack).normalize();

      this.camWorldMat
        .makeBasis(this.camRight, this.camUp, this.camBack)
        .setPosition(this.camEye);

      this.camera.position.copy(this.camEye);
      this.camera.matrixWorld.copy(this.camWorldMat);
      this.camera.matrixWorldInverse.copy(this.camWorldMat).invert();
      this.camera.projectionMatrix.multiplyMatrices(
        this.mvpMat,
        this.camWorldMat,
      );
      this.camera.projectionMatrixInverse
        .copy(this.camera.projectionMatrix)
        .invert();
    } else {
      this.camera.matrixWorld.identity();
      this.camera.matrixWorldInverse.identity();
      this.camera.projectionMatrix.copy(this.mvpMat);
      this.camera.projectionMatrixInverse.copy(this.invMvpMat);
    }
  }

  private syncSunShadowBox() {
    if (!this.map) return;
    const center = this.map.getCenter();
    const local = this.projection.lngLatToLocal(center.lng, center.lat);
    const tx = Math.round(local.x / 42) * 42;
    const tz = Math.round(local.z / 42) * 42;
    if (this.shadowCenter.x === tx && this.shadowCenter.y === tz) return;
    this.shadowCenter.set(tx, tz);
    if (this.renderer) this.renderer.shadowMap.needsUpdate = true;

    const dir = LIGHTING[this.atmosphere].sunDir;
    this.sunLight.target.position.set(tx, 0, tz);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.position.set(tx + dir.x * 540, dir.y * 540, tz + dir.z * 540);

    this.shadowPlane.position.set(tx, 0.025, tz);
  }

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput) {
    if (!this.renderer || !this.map || this.disposed) return;

    this.syncCameraFromMapLibre(options);
    this.syncSunShadowBox();
    this.syncBusInstances();

    this.hudAtlas.setCameraBasis(this.camRight, this.camUp, this.camEye);
    this.hudAtlas.update(this.hudScratch, this.map.getZoom(), this.camEye, this.camera,
      gl.drawingBufferWidth / (window.devicePixelRatio || 1), gl.drawingBufferHeight / (window.devicePixelRatio || 1));

    this.renderScene(gl, this.scene);
  }

  private renderScene(gl: WebGLRenderingContext | WebGL2RenderingContext, scene: THREE.Scene) {
    if (!this.renderer || this.disposed) return;
    this.renderer.resetState();
    this.renderer.setViewport(
      0,
      0,
      gl.drawingBufferWidth,
      gl.drawingBufferHeight,
    );
    this.renderer.render(scene, this.camera);
    if ("bindVertexArray" in gl) gl.bindVertexArray(null);
  }
}
