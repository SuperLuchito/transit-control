import { demoBase } from "./demo.ts";
import * as THREE from "three";

export type BusFrontAxis = "auto" | "+X" | "-X" | "+Z" | "-Z";
export type BusModelPreset = {
  id: string;
  name: string;
  url: string;
  description: string;
  detailUrl?: string;
  lengthM?: number;
  isCustom?: boolean;
  front?: BusFrontAxis;
};

export const DEFAULT_BUS_MODEL_ID = "nefaz-5299";
export const DEFAULT_BUS_MODELS: BusModelPreset[] = [
  {
    id: DEFAULT_BUS_MODEL_ID,
    name: "НЕФАЗ-5299 · Сургут",
    url: demoBase + "/models/nefaz-5299-fleet.glb",
    detailUrl: demoBase + "/models/nefaz-5299-detail.glb",
    description: "Бирюзовый городской НЕФАЗ с салоном, дверями и рабочей оптикой.",
    lengthM: 12.55,
    front: "-X",
  },
  {
    id: "procedural-liaz",
    name: "Городской автобус (детальный 3D)",
    url: "procedural:liaz",
    description:
      "Реалистичный низкопольный городской автобус 12 м с панорамным стеклом и салоном",
  },
  {
    id: "surgut-glb",
    name: "Сургут GLB (из проекта)",
    url: demoBase + "/models/surgut-bus.glb",
    description: "Низкопольный автобус из Сургута",
    front: "+X",
  },
];

function makeMesh(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Creates a sculpted 2D side-elevation profile (X = length, Y = height)
 * for a modern Russian 12m low-floor city bus (LiAZ-5292 / NefAZ-5299 style),
 * nose facing +X, extruded symmetrically across Z.
 */
function buildSculptedBodyGeometry(
  lengthX: number,
  widthZ: number,
  yBottom: number,
  yTop: number,
): THREE.BufferGeometry {
  const halfL = lengthX * 0.5; // 6.0m
  const shape = new THREE.Shape();

  // Start at rear bottom bumper (-X)
  shape.moveTo(-halfL + 0.14, yBottom);
  // Flat underbody forward toward front bumper
  shape.lineTo(halfL - 0.24, yBottom);
  // Rounded lower front bumper curve
  shape.quadraticCurveTo(halfL, yBottom + 0.04, halfL, yBottom + 0.36);
  // Lower front fascia up to windshield beltline
  shape.lineTo(halfL - 0.03, yBottom + 1.05);
  // Aerodynamic raked panoramic front nose up to roof fairing
  shape.quadraticCurveTo(halfL - 0.08, yTop - 0.55, halfL - 0.32, yTop - 0.12);
  // Smooth front roof brow rounding
  shape.quadraticCurveTo(halfL - 0.46, yTop, halfL - 0.72, yTop);
  // Roofline back to rear fairing
  shape.lineTo(-halfL + 0.34, yTop);
  // Slight rear roof curve
  shape.quadraticCurveTo(-halfL + 0.06, yTop, -halfL, yTop - 0.24);
  // Slightly raked rear engine panel down to bumper
  shape.lineTo(-halfL, yBottom + 0.22);
  shape.quadraticCurveTo(-halfL, yBottom, -halfL + 0.14, yBottom);

  const extrudeDepth = widthZ - 0.12;
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.05,
    bevelSegments: 3,
    curveSegments: 10,
  });
  // Center extrusion around Z = 0
  geom.translate(0, 0, -extrudeDepth * 0.5);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a clean, realistic 12.0m x 2.55m x 3.15m modern Russian low-floor
 * city transit bus (LiAZ-5292 / NefAZ-5299 style), aligned nose-to-+X,
 * right curb doors on +Z, and wheels strictly touching Y = 0.
 */
export function createDetailedProceduralBus(): THREE.Group {
  const group = new THREE.Group();
  group.name = "procedural-liaz-bus";

  // Shared materials with semantic names for atmosphere lighting control
  const bodyWhiteMat = new THREE.MeshStandardMaterial({
    name: "bus_body_white",
    color: 0xf4f6f9,
    roughness: 0.34,
    metalness: 0.08,
  });

  const liveryBlueMat = new THREE.MeshStandardMaterial({
    name: "bus_livery_cobalt",
    color: 0x1d4ed8,
    roughness: 0.32,
    metalness: 0.14,
  });

  const accentBlueMat = new THREE.MeshStandardMaterial({
    name: "bus_livery_accent",
    color: 0x2563eb,
    roughness: 0.36,
    metalness: 0.12,
  });

  const trimDarkMat = new THREE.MeshStandardMaterial({
    name: "bus_trim_charcoal",
    color: 0x232830,
    roughness: 0.68,
    metalness: 0.14,
  });

  const roofUnitMat = new THREE.MeshStandardMaterial({
    name: "bus_roof_hvac",
    color: 0xe6ebf0,
    roughness: 0.46,
    metalness: 0.1,
  });

  const glazingMat = new THREE.MeshStandardMaterial({
    name: "bus_windscreen_glazing",
    color: 0x3b6e98,
    roughness: 0.1,
    metalness: 0.48,
    transparent: true,
    opacity: 0.8,
  });

  const interiorDarkMat = new THREE.MeshStandardMaterial({
    name: "bus_interior_cabin",
    color: 0x18202a,
    roughness: 0.9,
    metalness: 0.05,
  });

  const seatMat = new THREE.MeshStandardMaterial({
    name: "bus_interior_seats",
    color: 0x28476e,
    roughness: 0.82,
    metalness: 0.04,
  });

  const tireMat = new THREE.MeshStandardMaterial({
    name: "bus_tire_rubber",
    color: 0x1f2328,
    roughness: 0.88,
    metalness: 0.06,
  });

  const rimMat = new THREE.MeshStandardMaterial({
    name: "bus_alloy_rim",
    color: 0xc2cbd4,
    roughness: 0.28,
    metalness: 0.74,
  });

  const mirrorGlassMat = new THREE.MeshStandardMaterial({
    name: "bus_mirror_glass",
    color: 0xcfe4f5,
    roughness: 0.08,
    metalness: 0.85,
  });

  const headlampMat = new THREE.MeshStandardMaterial({
    name: "bus_headlamp",
    color: 0xfff8e6,
    emissive: 0xffefc2,
    emissiveIntensity: 0.38,
    roughness: 0.16,
    metalness: 0.1,
  });

  const taillampMat = new THREE.MeshStandardMaterial({
    name: "bus_taillamp",
    color: 0xc82330,
    emissive: 0xdc2626,
    emissiveIntensity: 0.46,
    roughness: 0.22,
    metalness: 0.1,
  });

  const displayMat = new THREE.MeshStandardMaterial({
    name: "bus_destination_display",
    color: 0xd69028,
    emissive: 0xc97f1d,
    emissiveIntensity: 0.45,
    roughness: 0.42,
    metalness: 0.06,
  });

  // -------------------------------------------------------------------------
  // 1. Sculpted upper municipal white body (12.0m x 2.55m, Y: 0.42 .. 2.86m)
  // -------------------------------------------------------------------------
  const bodyGeom = buildSculptedBodyGeometry(11.96, 2.52, 0.42, 2.86);
  group.add(makeMesh("bus_main_body", bodyGeom, bodyWhiteMat));

  // Lower cobalt-blue municipal stripe wrapping both sides & bumpers
  const lowerStripe = new THREE.BoxGeometry(11.88, 0.56, 2.555);
  lowerStripe.translate(-0.02, 0.78, 0);
  group.add(makeMesh("bus_livery_lower_stripe", lowerStripe, liveryBlueMat));

  // Clean upper cobalt pinstripe just below window beltline
  const thinStripe = new THREE.BoxGeometry(11.52, 0.08, 2.56);
  thinStripe.translate(-0.08, 1.14, 0);
  group.add(makeMesh("bus_livery_pinstripe", thinStripe, accentBlueMat));

  // Front & rear dark charcoal bumpers / lower valence skirt
  const frontBumper = new THREE.BoxGeometry(0.28, 0.36, 2.48);
  frontBumper.translate(5.86, 0.56, 0);
  group.add(makeMesh("bus_front_bumper", frontBumper, trimDarkMat));

  const rearBumper = new THREE.BoxGeometry(0.24, 0.38, 2.48);
  rearBumper.translate(-5.88, 0.58, 0);
  group.add(makeMesh("bus_rear_bumper", rearBumper, trimDarkMat));

  // Rear engine vent louvers (-X)
  const rearGrille = new THREE.BoxGeometry(0.06, 0.44, 1.56);
  rearGrille.translate(-5.99, 1.08, 0);
  group.add(makeMesh("bus_rear_grille", rearGrille, trimDarkMat));

  // -------------------------------------------------------------------------
  // 2. Dark interior cabin & passenger seat silhouettes visible through glass
  // -------------------------------------------------------------------------
  const cabinCore = new THREE.BoxGeometry(11.1, 1.24, 2.26);
  cabinCore.translate(0.02, 1.88, 0);
  group.add(makeMesh("bus_interior_cabin", cabinCore, interiorDarkMat));

  // Seat rows (left & right aisles visible behind tinted side windows)
  const seatPositionsX = [-4.4, -3.5, -2.6, -1.7, -0.8, 0.9, 1.8, 2.7, 3.6];
  for (let i = 0; i < seatPositionsX.length; i++) {
    const sx = seatPositionsX[i];
    for (const side of [-0.72, 0.72]) {
      const seatBack = new THREE.BoxGeometry(0.14, 0.62, 0.52);
      seatBack.translate(sx, 1.58, side);
      group.add(makeMesh(`bus_seat_${i}_${side > 0 ? "r" : "l"}`, seatBack, seatMat));
    }
  }

  // -------------------------------------------------------------------------
  // 3. Panoramic blue-tinted reflective glazing + window pillars
  // -------------------------------------------------------------------------
  // Dark window band backing recessed flush along sides
  const sideFrameBand = new THREE.BoxGeometry(11.16, 1.18, 2.555);
  sideFrameBand.translate(0.02, 1.94, 0);
  group.add(makeMesh("bus_window_band_trim", sideFrameBand, trimDarkMat));

  // Side passenger glazing (left & right continuous flush panes)
  const sideGlassL = new THREE.BoxGeometry(10.84, 1.06, 0.04);
  sideGlassL.translate(-0.02, 1.94, -1.278);
  group.add(makeMesh("bus_side_glazing_left", sideGlassL, glazingMat));

  const sideGlassR = new THREE.BoxGeometry(10.84, 1.06, 0.04);
  sideGlassR.translate(-0.02, 1.94, 1.278);
  group.add(makeMesh("bus_side_glazing_right", sideGlassR, glazingMat));

  // Crisp vertical window mullions / structural pillars along both sides
  const pillarXs = [-5.4, -3.9, -2.4, -0.9, 0.6, 2.1, 3.6, 4.95];
  for (let i = 0; i < pillarXs.length; i++) {
    const px = pillarXs[i];
    const pillar = new THREE.BoxGeometry(0.11, 1.16, 2.575);
    pillar.translate(px, 1.94, 0);
    group.add(makeMesh(`bus_window_pillar_${i}`, pillar, trimDarkMat));
  }

  // Curved raked panoramic front windshield (+X)
  const frontGlass = new THREE.BoxGeometry(0.08, 1.38, 2.34);
  frontGlass.rotateZ(0.12);
  frontGlass.translate(5.86, 1.96, 0);
  group.add(makeMesh("bus_front_windscreen", frontGlass, glazingMat));

  // Windshield A-pillars framing the panoramic glass
  for (const side of [-1.2, 1.2]) {
    const aPillar = new THREE.BoxGeometry(0.16, 1.44, 0.12);
    aPillar.rotateZ(0.12);
    aPillar.translate(5.84, 1.96, side);
    group.add(makeMesh(`bus_a_pillar_${side > 0 ? "r" : "l"}`, aPillar, trimDarkMat));
  }

  // Recessed rear window (-X)
  const rearFrame = new THREE.BoxGeometry(0.06, 0.88, 2.16);
  rearFrame.translate(-5.98, 2.1, 0);
  group.add(makeMesh("bus_rear_window_frame", rearFrame, trimDarkMat));

  const rearGlass = new THREE.BoxGeometry(0.05, 0.76, 2.02);
  rearGlass.translate(-6.0, 2.1, 0);
  group.add(makeMesh("bus_rear_glazing", rearGlass, glazingMat));

  // -------------------------------------------------------------------------
  // 4. Three double-leaf passenger doors on +Z (Russian right curb side)
  // -------------------------------------------------------------------------
  const doorXs = [4.55, 0.25, -4.15];
  for (let i = 0; i < doorXs.length; i++) {
    const dx = doorXs[i];
    // Door frame recess
    const doorTrim = new THREE.BoxGeometry(1.12, 2.04, 0.04);
    doorTrim.translate(dx, 1.48, 1.272);
    group.add(makeMesh(`bus_door_frame_${i}`, doorTrim, trimDarkMat));

    // Twin vertical glass panels in each door leaf
    for (const leafOff of [-0.26, 0.26]) {
      const doorGlass = new THREE.BoxGeometry(0.42, 1.72, 0.04);
      doorGlass.translate(dx + leafOff, 1.56, 1.288);
      group.add(makeMesh(`bus_door_glazing_${i}_${leafOff > 0 ? "b" : "a"}`, doorGlass, glazingMat));
    }
  }

  // -------------------------------------------------------------------------
  // 5. Destination LED display boards (matte amber, zero blinding neon)
  // -------------------------------------------------------------------------
  const frontBezel = new THREE.BoxGeometry(0.09, 0.26, 1.62);
  frontBezel.rotateZ(0.14);
  frontBezel.translate(5.74, 2.66, 0);
  group.add(makeMesh("bus_destination_bezel", frontBezel, trimDarkMat));

  const frontDisplay = new THREE.BoxGeometry(0.06, 0.16, 1.42);
  frontDisplay.rotateZ(0.14);
  frontDisplay.translate(5.77, 2.66, 0);
  group.add(makeMesh("bus_destination_display_front", frontDisplay, displayMat));

  // Curb-side route number board (+Z)
  const sideDisplay = new THREE.BoxGeometry(0.68, 0.16, 0.04);
  sideDisplay.translate(2.85, 2.34, 1.292);
  group.add(makeMesh("bus_destination_display_side", sideDisplay, displayMat));

  // -------------------------------------------------------------------------
  // 6. Side mirrors on articulated arms
  // -------------------------------------------------------------------------
  for (const side of [-1, 1]) {
    const zSign = side;
    // Extending upper arm
    const arm = new THREE.BoxGeometry(0.36, 0.05, 0.24);
    arm.translate(5.86, 2.18, zSign * 1.32);
    group.add(makeMesh(`bus_mirror_arm_${side > 0 ? "r" : "l"}`, arm, trimDarkMat));

    // Mirror housing
    const housing = new THREE.BoxGeometry(0.14, 0.36, 0.1);
    housing.translate(6.02, 2.02, zSign * 1.42);
    group.add(makeMesh(`bus_mirror_housing_${side > 0 ? "r" : "l"}`, housing, trimDarkMat));

    // Reflective glass facing rear
    const glass = new THREE.BoxGeometry(0.03, 0.3, 0.08);
    glass.translate(5.95, 2.02, zSign * 1.42);
    group.add(makeMesh(`bus_mirror_glass_${side > 0 ? "r" : "l"}`, glass, mirrorGlassMat));
  }

  // -------------------------------------------------------------------------
  // 7. Rooftop HVAC / AC fairing module (brings total height cleanly to 3.15m)
  // -------------------------------------------------------------------------
  const hvacMain = new THREE.BoxGeometry(3.85, 0.29, 1.68);
  hvacMain.translate(0.35, 3.005, 0);
  group.add(makeMesh("bus_roof_hvac_unit", hvacMain, roofUnitMat));

  // Front aerodynamic fairing wedge on HVAC
  const hvacFront = new THREE.BoxGeometry(0.52, 0.22, 1.62);
  hvacFront.rotateZ(-0.26);
  hvacFront.translate(2.44, 2.95, 0);
  group.add(makeMesh("bus_roof_hvac_fairing", hvacFront, roofUnitMat));

  // Dark side intake grilles on HVAC unit
  const hvacVents = new THREE.BoxGeometry(2.6, 0.14, 1.71);
  hvacVents.translate(0.35, 2.99, 0);
  group.add(makeMesh("bus_roof_hvac_vents", hvacVents, trimDarkMat));

  // Rear roof hatch / electronics fairing
  const rearHatch = new THREE.BoxGeometry(1.5, 0.14, 1.35);
  rearHatch.translate(-3.4, 2.93, 0);
  group.add(makeMesh("bus_roof_rear_hatch", rearHatch, roofUnitMat));

  // -------------------------------------------------------------------------
  // 8. Four wheel wells + rubber tires (R = 0.50m, Y = 0.50m -> bottom at Y = 0)
  //    + metallic alloy rims
  // -------------------------------------------------------------------------
  const wheelRadius = 0.5;
  const tireWidth = 0.32;
  const axlesX = [3.25, -2.85];
  const wheelZ = 1.1;

  for (let a = 0; a < axlesX.length; a++) {
    const ax = axlesX[a];
    for (const side of [-1, 1]) {
      const wz = side * wheelZ;

      // Dark wheel well arch housing
      const arch = new THREE.CylinderGeometry(
        wheelRadius + 0.08,
        wheelRadius + 0.08,
        0.4,
        18,
        1,
        false,
        0,
        Math.PI,
      );
      arch.rotateZ(Math.PI / 2);
      arch.rotateY(Math.PI / 2);
      arch.translate(ax, wheelRadius + 0.03, side * 1.11);
      group.add(
        makeMesh(`bus_wheel_well_${a}_${side > 0 ? "r" : "l"}`, arch, trimDarkMat),
      );

      // Rubber tire touching strictly Y = 0.00
      const tire = new THREE.CylinderGeometry(
        wheelRadius,
        wheelRadius,
        tireWidth,
        24,
      );
      tire.rotateX(Math.PI / 2);
      tire.translate(ax, wheelRadius, wz);
      group.add(
        makeMesh(`bus_tire_${a}_${side > 0 ? "r" : "l"}`, tire, tireMat),
      );

      // Brushed metallic alloy rim
      const rim = new THREE.CylinderGeometry(0.28, 0.28, tireWidth + 0.025, 18);
      rim.rotateX(Math.PI / 2);
      rim.translate(ax, wheelRadius, wz);
      group.add(makeMesh(`bus_rim_${a}_${side > 0 ? "r" : "l"}`, rim, rimMat));

      // Center axle hubcap
      const hub = new THREE.CylinderGeometry(0.11, 0.11, tireWidth + 0.045, 12);
      hub.rotateX(Math.PI / 2);
      hub.translate(ax, wheelRadius, wz);
      group.add(
        makeMesh(`bus_hub_${a}_${side > 0 ? "r" : "l"}`, hub, trimDarkMat),
      );
    }
  }

  // -------------------------------------------------------------------------
  // 9. Warm headlights (+X) & crisp red vertical taillights (-X)
  // -------------------------------------------------------------------------
  for (const side of [-0.94, 0.94]) {
    const headlamp = new THREE.BoxGeometry(0.08, 0.18, 0.34);
    headlamp.translate(5.98, 0.82, side);
    group.add(
      makeMesh(`bus_headlamp_${side > 0 ? "r" : "l"}`, headlamp, headlampMat),
    );

    const fogLamp = new THREE.BoxGeometry(0.07, 0.1, 0.18);
    fogLamp.translate(5.99, 0.56, side * 0.98);
    group.add(
      makeMesh(`bus_headlamp_fog_${side > 0 ? "r" : "l"}`, fogLamp, headlampMat),
    );

    const taillamp = new THREE.BoxGeometry(0.08, 0.42, 0.18);
    taillamp.translate(-5.99, 0.98, side * 1.08);
    group.add(
      makeMesh(`bus_taillamp_${side > 0 ? "r" : "l"}`, taillamp, taillampMat),
    );
  }

  // Subtle top rear brake light bar
  const topBrake = new THREE.BoxGeometry(0.06, 0.07, 0.68);
  topBrake.translate(-5.98, 2.74, 0);
  group.add(makeMesh("bus_taillamp_center", topBrake, taillampMat));

  group.updateMatrixWorld(true);
  return group;
}

export async function validateBusFile(file: File) {
  if (!file.name.toLowerCase().endsWith(".glb") || file.size > 20 * 1024 * 1024 || file.size < 24) {
    throw new Error("Выбери модель GLB размером до 20 МБ.");
  }
  const bytes = await file.arrayBuffer();
  const header = new DataView(bytes);
  const jsonLength = header.getUint32(12, true);
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 ||
      header.getUint32(8, true) !== file.size || jsonLength > file.size - 20 ||
      header.getUint32(16, true) !== 0x4e4f534a) throw new Error("Файл не является моделью glTF 2.0.");
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength)));
  if (!gltf.meshes?.length || [...gltf.buffers ?? [], ...gltf.images ?? []].some(
    (item: { uri?: string }) => item.uri && !item.uri.startsWith("data:"),
  )) throw new Error("Нужен GLB со встроенными сеткой и текстурами.");
  if (gltf.extensionsRequired?.includes("KHR_draco_mesh_compression")) {
    throw new Error("Экспортируй GLB из Blender без сжатия Draco.");
  }
}

export function normalizeBusModelRoot(root: THREE.Object3D, targetLengthM = 12, front: BusFrontAxis = "auto") {
  const wrapper = new THREE.Group();
  wrapper.add(root);
  const box = new THREE.Box3().setFromObject(wrapper, true);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  if (box.isEmpty() || !Number.isFinite(size.length()) || Math.min(size.x, size.z) < 1e-5) {
    throw new Error("У модели нет объёмной геометрии.");
  }

  let axis = front;
  if (axis === "auto") {
    const long = size.z > size.x ? "z" : "x";
    let evidence = 0;
    root.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      const label = [node.name, ...materials.map((m) => m.name)].join(" ");
      const direction = /head.?la|head.?li|wind.?scr|windshield|front|перед|фар/i.test(label) ? 1
        : /rear|tail|brake|зад|стоп/i.test(label) ? -1 : 0;
      if (!direction) return;
      const partCenter = new THREE.Box3().setFromObject(node, true).getCenter(new THREE.Vector3());
      const off = partCenter[long] - center[long];
      if (Math.abs(off) > size[long] * 0.26) evidence += off * direction;
    });
    axis = long === "x" ? (evidence < 0 ? "-X" : "+X") : (evidence < 0 ? "-Z" : "+Z");
  }

  const rotation = { "+X": 0, "-X": Math.PI, "+Z": Math.PI / 2, "-Z": -Math.PI / 2 };
  const alignment = new THREE.Group();
  wrapper.add(alignment);
  alignment.add(root);
  alignment.rotation.y = rotation[axis];
  box.setFromObject(wrapper, true);
  const scale = targetLengthM / box.getSize(size).x;
  if (size.y * scale > 5 || size.z * scale > 6 || size.y * scale < 1) {
    throw new Error("Проверь ось носа и размеры модели автобуса.");
  }
  alignment.scale.setScalar(scale);
  box.setFromObject(wrapper, true);
  box.getCenter(center);
  alignment.position.set(-center.x, -box.min.y, -center.z);
  wrapper.updateMatrixWorld(true);
  return wrapper;
}
