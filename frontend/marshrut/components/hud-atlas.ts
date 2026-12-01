import * as THREE from "three";
import type { AtmospherePreset } from "@/lib/sim-types";

export type BusHudTone =
  | "on_time"
  | "late"
  | "deviation"
  | "normal"
  | "jam"
  | "gap";

export type CanonicalBusHudTone = "on_time" | "late" | "deviation";

export type BusHudItem = {
  id: string;
  routeLabel: string;
  speedKmh: number;
  tone: BusHudTone;
  selected: boolean;
  offRouteMeters?: number;
  /** Local ENU position in meters (X=East, Y=Up, Z=South). */
  x: number;
  y: number;
  z: number;
};

export function normalizeBusHudTone(tone: BusHudTone): CanonicalBusHudTone {
  if (tone === "deviation") return "deviation";
  if (tone === "late" || tone === "jam" || tone === "gap") return "late";
  return "on_time";
}

export function statusLabelForTone(tone: BusHudTone, offRouteMeters?: number): string {
  if (tone === "gap") return "Нет GPS";
  switch (normalizeBusHudTone(tone)) {
    case "deviation":
      return offRouteMeters === undefined ? "Сход с маршрута" : `${Math.round(offRouteMeters)} м от плана`;
    case "late":
      return "Опаздывает";
    default:
      return "Вовремя";
  }
}

const ATLAS_W = 2048;
const ATLAS_H = 1024;
const COLS = 8;
const ROWS = 8;
const SLOT_W = ATLAS_W / COLS; // 256
const SLOT_H = ATLAS_H / ROWS; // 128
export const MAX_HUD_SLOTS = COLS * ROWS;

const VERTEX_SHADER = /* glsl */ `
  attribute vec3 aAnchor;
  attribute vec2 aUvOffset;
  attribute vec2 aScale;
  attribute float aOpacity;

  uniform vec3 uCamRight;
  uniform vec3 uCamUp;
  uniform vec3 uCamPos;

  varying vec2 vUv;
  varying float vOpacity;

  void main() {
    vOpacity = aOpacity;
    vUv = vec2(
      aUvOffset.x + uv.x * ${1 / COLS},
      aUvOffset.y + uv.y * ${1 / ROWS}
    );

    if (aOpacity <= 0.001) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float dist = length(aAnchor - uCamPos);
    // Keep liquid-glass pills sleek and legible across zoom 12.5..20
    float worldW = clamp(dist * 0.115, 2.2, 200.0) * aScale.x;
    float worldH = worldW * 0.5 * aScale.y;
    float lift = clamp(dist * 0.02, 0.45, 28.0);

    vec3 center = aAnchor + vec3(0.0, lift, 0.0) + uCamUp * (worldH * 0.55);
    vec3 worldPos = center
      + uCamRight * (position.x * worldW)
      + uCamUp * (position.y * worldH);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  varying vec2 vUv;
  varying float vOpacity;

  void main() {
    if (vOpacity <= 0.001) discard;
    vec4 tex = texture2D(uAtlas, vUv);
    float alpha = tex.a * vOpacity;
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(tex.rgb, alpha);
    #include <colorspace_fragment>
  }
`;

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

type TonePalette = {
  accent: string;
  border: string;
  selectedBorder: string;
  pillBg: string;
  pillFg: string;
  statusChipBg: string;
  statusText: string;
};

/**
 * Clean 3-color status palette (zero neon):
 *  - on_time (Вовремя): Blue #2563eb
 *  - late (Опаздывает): Orange #ea580c
 *  - deviation (Сбился с пути): Red #dc2626
 */
function toneColors(
  tone: BusHudTone,
  atmosphere: AtmospherePreset,
): TonePalette {
  const dark = atmosphere !== "day";
  const canonical = normalizeBusHudTone(tone);

  switch (canonical) {
    case "deviation":
      return {
        accent: "#dc2626",
        border: dark ? "rgba(220, 38, 38, 0.72)" : "rgba(220, 38, 38, 0.5)",
        selectedBorder: "#dc2626",
        pillBg: "#dc2626",
        pillFg: "#ffffff",
        statusChipBg: dark
          ? "rgba(220, 38, 38, 0.24)"
          : "rgba(220, 38, 38, 0.11)",
        statusText: dark ? "#fca5a5" : "#b91c1c",
      };
    case "late":
      return {
        accent: "#ea580c",
        border: dark ? "rgba(234, 88, 12, 0.72)" : "rgba(234, 88, 12, 0.48)",
        selectedBorder: "#ea580c",
        pillBg: "#ea580c",
        pillFg: "#ffffff",
        statusChipBg: dark
          ? "rgba(234, 88, 12, 0.24)"
          : "rgba(234, 88, 12, 0.12)",
        statusText: dark ? "#fdba74" : "#c2410c",
      };
    default:
      return {
        accent: "#2563eb",
        border: dark ? "rgba(37, 99, 235, 0.64)" : "rgba(37, 99, 235, 0.36)",
        selectedBorder: "#2563eb",
        pillBg: "#2563eb",
        pillFg: "#ffffff",
        statusChipBg: dark
          ? "rgba(37, 99, 235, 0.22)"
          : "rgba(37, 99, 235, 0.1)",
        statusText: dark ? "#93c5fd" : "#1d4ed8",
      };
  }
}

function shortRouteBadge(label: string): string {
  const m = label.match(/\d+[А-Яа-яA-Za-z]?/);
  if (m) return `№${m[0]}`;
  return label.slice(0, 4) || "№10";
}

function shortVehicleId(id: string): string {
  return id.length > 9 ? id.slice(0, 9) : id;
}

export class BusHudAtlas {
  readonly mesh: THREE.InstancedMesh;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.ShaderMaterial;

  private readonly anchors = new Float32Array(MAX_HUD_SLOTS * 3);
  private readonly uvOffsets = new Float32Array(MAX_HUD_SLOTS * 2);
  private readonly scales = new Float32Array(MAX_HUD_SLOTS * 2);
  private readonly opacities = new Float32Array(MAX_HUD_SLOTS);

  private readonly anchorAttr: THREE.InstancedBufferAttribute;
  private readonly uvOffsetAttr: THREE.InstancedBufferAttribute;
  private readonly scaleAttr: THREE.InstancedBufferAttribute;
  private readonly opacityAttr: THREE.InstancedBufferAttribute;

  private readonly slotHashes: string[] = new Array(MAX_HUD_SLOTS).fill("");
  private readonly idToSlot = new Map<string, number>();
  private nextSlot = 0;
  private atmosphere: AtmospherePreset = "day";

  // Camera basis cache for zero-allocation screen-space decluttering & distance culling
  private readonly camRight = new THREE.Vector3(1, 0, 0);
  private readonly camUp = new THREE.Vector3(0, 1, 0);
  private readonly projScratch = new THREE.Vector3();
  private readonly candidates: Array<{
    item: BusHudItem;
    dist: number;
    bounds: [number, number, number, number];
    opacity: number;
    compact: boolean;
    scale: number;
  }> = [];
  private readonly accepted: [number, number, number, number][] = [];
  private readonly center = new THREE.Vector3();

  get visibleCount() {
    return this.mesh.count;
  }

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = ATLAS_W;
    this.canvas.height = ATLAS_H;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable for HUD atlas");
    }
    this.ctx = ctx;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.needsUpdate = true;

    const geom = new THREE.PlaneGeometry(1, 1);
    this.anchorAttr = new THREE.InstancedBufferAttribute(this.anchors, 3);
    this.uvOffsetAttr = new THREE.InstancedBufferAttribute(this.uvOffsets, 2);
    this.scaleAttr = new THREE.InstancedBufferAttribute(this.scales, 2);
    this.opacityAttr = new THREE.InstancedBufferAttribute(this.opacities, 1);

    this.anchorAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvOffsetAttr.setUsage(THREE.DynamicDrawUsage);
    this.scaleAttr.setUsage(THREE.DynamicDrawUsage);
    this.opacityAttr.setUsage(THREE.DynamicDrawUsage);

    geom.setAttribute("aAnchor", this.anchorAttr);
    geom.setAttribute("aUvOffset", this.uvOffsetAttr);
    geom.setAttribute("aScale", this.scaleAttr);
    geom.setAttribute("aOpacity", this.opacityAttr);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uAtlas: { value: this.texture },
        uCamRight: { value: new THREE.Vector3(1, 0, 0) },
        uCamUp: { value: new THREE.Vector3(0, 1, 0) },
        uCamPos: { value: new THREE.Vector3(0, 100, 100) },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.InstancedMesh(geom, this.material, MAX_HUD_SLOTS);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 25;
  }

  setAtmosphere(preset: AtmospherePreset) {
    if (this.atmosphere === preset) return;
    this.atmosphere = preset;
    // Invalidate all slot hashes so active pills redraw in the new frosted palette
    this.slotHashes.fill("");
  }

  setCameraBasis(
    right: THREE.Vector3,
    up: THREE.Vector3,
    pos: THREE.Vector3,
  ) {
    this.camRight.copy(right).normalize();
    this.camUp.copy(up).normalize();
    this.material.uniforms.uCamRight.value.copy(this.camRight);
    this.material.uniforms.uCamUp.value.copy(this.camUp);
    this.material.uniforms.uCamPos.value.copy(pos);
  }

  private allocSlot(id: string): number {
    const existing = this.idToSlot.get(id);
    if (existing !== undefined) return existing;
    const slot = this.nextSlot % MAX_HUD_SLOTS;
    this.nextSlot++;
    // Evict previous occupant if wrapped
    for (const [k, v] of this.idToSlot) {
      if (v === slot) {
        this.idToSlot.delete(k);
        break;
      }
    }
    this.idToSlot.set(id, slot);
    this.slotHashes[slot] = "";
    return slot;
  }

  private drawSlot(slot: number, item: BusHudItem, compact: boolean) {
    const col = slot % COLS;
    const row = Math.floor(slot / COLS);
    const ox = col * SLOT_W;
    const oy = row * SLOT_H;
    const ctx = this.ctx;

    ctx.clearRect(ox, oy, SLOT_W, SLOT_H);

    const dark = this.atmosphere !== "day";
    const colors = toneColors(item.tone, this.atmosphere);
    const badge = shortRouteBadge(item.routeLabel);
    const statusLabel = statusLabelForTone(item.tone, item.offRouteMeters);
    const fontFamily =
      '-apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, system-ui, sans-serif';

    ctx.save();

    if (compact) {
      // Compact frosted liquid-glass pill centered inside the 256x128 slot
      const pw = 148;
      const ph = 64;
      const px = ox + (SLOT_W - pw) / 2;
      const py = oy + (SLOT_H - ph) / 2;

      // Soft diffused shadow
      ctx.shadowColor = dark
        ? "rgba(0, 0, 0, 0.36)"
        : "rgba(15, 23, 42, 0.16)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 3;

      roundRectPath(ctx, px, py, pw, ph, ph / 2);
      const bgGrad = ctx.createLinearGradient(px, py, px, py + ph);
      if (dark) {
        bgGrad.addColorStop(0, "rgba(24, 34, 52, 0.90)");
        bgGrad.addColorStop(1, "rgba(16, 23, 37, 0.88)");
      } else {
        bgGrad.addColorStop(0, "rgba(255, 255, 255, 0.94)");
        bgGrad.addColorStop(1, "rgba(244, 248, 253, 0.90)");
      }
      ctx.fillStyle = bgGrad;
      ctx.fill();

      ctx.shadowColor = "transparent";
      ctx.lineWidth = item.selected ? 4 : 2.5;
      ctx.strokeStyle = item.selected ? colors.selectedBorder : colors.border;
      ctx.stroke();

      // Specular liquid-glass inner top rim
      roundRectPath(ctx, px + 2, py + 2, pw - 4, ph - 4, ph / 2 - 2);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = dark
        ? "rgba(255, 255, 255, 0.12)"
        : "rgba(255, 255, 255, 0.9)";
      ctx.stroke();

      // Solid 3-color status dot
      ctx.beginPath();
      ctx.arc(px + 28, py + ph / 2, 10, 0, Math.PI * 2);
      ctx.fillStyle = colors.accent;
      ctx.fill();

      // Route label
      ctx.fillStyle = dark ? "#f8fafc" : "#0f172a";
      ctx.font = `700 28px ${fontFamily}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(badge, px + 48, py + ph / 2 + 1);

      ctx.restore();
      return;
    }

    // Full liquid-glass pill: 236x106 inside 256x128 with safe padding for shadow
    const padX = 10;
    const padY = 10;
    const w = SLOT_W - padX * 2;
    const h = SLOT_H - padY * 2;
    const x = ox + padX;
    const y = oy + padY;

    // Soft ambient card shadow
    ctx.shadowColor = dark ? "rgba(0, 0, 0, 0.42)" : "rgba(15, 23, 42, 0.16)";
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;

    roundRectPath(ctx, x, y, w, h, 24);
    const cardGrad = ctx.createLinearGradient(x, y, x, y + h);
    if (dark) {
      cardGrad.addColorStop(
        0,
        item.selected ? "rgba(28, 41, 64, 0.95)" : "rgba(22, 31, 48, 0.90)",
      );
      cardGrad.addColorStop(
        1,
        item.selected ? "rgba(19, 29, 47, 0.93)" : "rgba(15, 22, 36, 0.88)",
      );
    } else {
      cardGrad.addColorStop(
        0,
        item.selected
          ? "rgba(255, 255, 255, 0.97)"
          : "rgba(255, 255, 255, 0.92)",
      );
      cardGrad.addColorStop(
        1,
        item.selected
          ? "rgba(246, 250, 255, 0.94)"
          : "rgba(245, 248, 252, 0.88)",
      );
    }
    ctx.fillStyle = cardGrad;
    ctx.fill();

    // Clear shadow for crisp inner drawing
    ctx.shadowColor = "transparent";

    // Crisp outer border in exact status color
    ctx.lineWidth = item.selected ? 4 : 2.4;
    ctx.strokeStyle = item.selected ? colors.selectedBorder : colors.border;
    ctx.stroke();

    // Delicate top-edge white liquid-glass highlight
    roundRectPath(ctx, x + 2.5, y + 2.5, w - 5, h - 5, 22);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = dark
      ? "rgba(255, 255, 255, 0.12)"
      : "rgba(255, 255, 255, 0.92)";
    ctx.stroke();

    // -----------------------------------------------------------------------
    // Row 1: Solid 3-color Route Badge (`№10`) + Bus ID (`bus-01`) + Speed
    // -----------------------------------------------------------------------
    const badgeW = 66;
    const badgeH = 34;
    const badgeX = x + 14;
    const badgeY = y + 14;
    roundRectPath(ctx, badgeX, badgeY, badgeW, badgeH, 12);
    ctx.fillStyle = colors.pillBg;
    ctx.fill();

    ctx.fillStyle = colors.pillFg;
    ctx.font = `700 20px ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badge, badgeX + badgeW / 2, badgeY + badgeH / 2 + 1);

    // Bus ID
    ctx.fillStyle = dark ? "#f8fafc" : "#0f172a";
    ctx.font = `700 20px ${fontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(shortVehicleId(item.id), badgeX + badgeW + 10, badgeY + 18);

    // -----------------------------------------------------------------------
    // Row 2: Tinted 3-color status pill (`Вовремя`/`Опаздывает`/`Сбился с пути`)
    //        + crisp speed readout (`28 км/ч`)
    // -----------------------------------------------------------------------
    const row2Y = y + 58;
    const chipH = 34;

    const distanceLabel = item.offRouteMeters !== undefined;
    ctx.font = `700 ${distanceLabel ? 19 : 17}px ${fontFamily}`;
    const labelMetrics = ctx.measureText(statusLabel);
    const chipW = distanceLabel ? w - 28 : Math.min(150, Math.ceil(labelMetrics.width) + 28);

    roundRectPath(ctx, x + 14, row2Y, chipW, chipH, 11);
    ctx.fillStyle = colors.statusChipBg;
    ctx.fill();

    // Status dot inside chip
    ctx.beginPath();
    ctx.arc(x + 26, row2Y + chipH / 2, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = colors.accent;
    ctx.fill();

    // Clear Russian status label
    ctx.fillStyle = colors.statusText;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(statusLabel, x + 36, row2Y + chipH / 2 + 0.5, chipW - 26);

    // Right-aligned speed readout
    const spd = Math.round(Math.max(0, item.speedKmh));
    ctx.fillStyle = dark ? "#cbd5e1" : "#334155";
    ctx.font = `600 ${distanceLabel ? 15 : 17}px ${fontFamily}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${spd} км/ч`, x + w - 14, distanceLabel ? badgeY + 18 : row2Y + chipH / 2 + 0.5);

    ctx.restore();
  }

  /**
   * Updates active HUD billboards in a single instanced draw call with:
   *  - Strict distance culling in close/chase views (fade 90..140m, hide >140m)
   *  - 2D screen-space collision decluttering (105px x 48px exclusion box)
   *  - Simultaneous badge caps (<=10 in chase/close view, <=18 in overview)
   *  - Selected bus always prioritized and visible
   */
  update(items: BusHudItem[], zoom: number, camPos: THREE.Vector3, camera: THREE.Camera, vw: number, vh: number) {
    const close = zoom >= 17.2 || camPos.y < 60;
    const maxVisible = close ? 8 : 14;
    this.candidates.length = 0;
    for (const item of items) {
      this.center.set(item.x, item.y + 4.95, item.z);
      const dist = this.center.distanceTo(camPos);
      const maxRange = close ? 155 : 950;
      if (!item.selected && (zoom < 12.5 || dist > maxRange)) continue;
      const opacity = item.selected ? 1 : Math.min(1, (maxRange - dist) / (close ? 48 : 180));
      if (opacity < 0.04) continue;

      const compact = !item.selected && (zoom < 14.8 || dist > (close ? 72 : 360));
      const scale = item.selected ? (item.offRouteMeters === undefined ? 1.14 : 1.58) : compact ? 0.8 : 0.94;
      const width = Math.max(2.2, Math.min(200, dist * 0.115)) * scale;
      this.center.y += Math.max(0.45, Math.min(28, dist * 0.02));
      this.center.addScaledVector(this.camUp, width * 0.275);
      this.projScratch.copy(this.center).project(camera);
      if (Math.abs(this.projScratch.z) > 1) continue;
      const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const corner = this.projScratch.copy(this.center)
            .addScaledVector(this.camRight, sx * width / 2)
            .addScaledVector(this.camUp, sy * width / 4).project(camera);
          const x = (corner.x * 0.5 + 0.5) * vw;
          const y = (0.5 - corner.y * 0.5) * vh;
          bounds[0] = Math.min(bounds[0], x);
          bounds[1] = Math.min(bounds[1], y);
          bounds[2] = Math.max(bounds[2], x);
          bounds[3] = Math.max(bounds[3], y);
        }
      }
      if (bounds[0] < 80 || bounds[1] < (vw > 1580 ? 85 : 132) || bounds[2] > vw - 80 || bounds[3] > vh - 105) continue;
      this.candidates.push({ item, dist, opacity, compact, scale, bounds });
    }
    this.candidates.sort((a, b) => Number(b.item.selected) - Number(a.item.selected) || a.dist - b.dist);
    this.accepted.length = 0;
    let count = 0;
    let atlasDirty = false;
    for (const { item, opacity, compact, scale, bounds } of this.candidates) {
      if (count >= maxVisible) break;
      if (this.accepted.some((b) => bounds[0] < b[2] + 4 && bounds[2] + 4 > b[0] &&
          bounds[1] < b[3] + 4 && bounds[3] + 4 > b[1])) continue;
      this.accepted.push(bounds);
      const speed = Math.round(item.speedKmh / 2) * 2;
      const slot = this.allocSlot(item.id);
      const canonicalTone = normalizeBusHudTone(item.tone);
      const hash = `${this.atmosphere}|${compact}|${item.selected}|${canonicalTone}|${item.tone}|${item.routeLabel}|${speed}|${item.offRouteMeters ?? ""}`;
      if (this.slotHashes[slot] !== hash) {
        this.drawSlot(slot, { ...item, speedKmh: speed }, compact);
        this.slotHashes[slot] = hash;
        atlasDirty = true;
      }
      const col = slot % COLS;
      const row = Math.floor(slot / COLS);
      this.anchors[count * 3] = item.x;
      this.anchors[count * 3 + 1] = item.y + 4.95;
      this.anchors[count * 3 + 2] = item.z;
      this.uvOffsets[count * 2] = col / COLS;
      this.uvOffsets[count * 2 + 1] = (ROWS - 1 - row) / ROWS;
      this.scales[count * 2] = scale;
      this.scales[count * 2 + 1] = 1;
      this.opacities[count] = opacity;
      count++;
    }
    this.mesh.count = count;
    this.anchorAttr.needsUpdate = true;
    this.uvOffsetAttr.needsUpdate = true;
    this.scaleAttr.needsUpdate = true;
    this.opacityAttr.needsUpdate = true;
    if (atlasDirty) {
      this.texture.needsUpdate = true;
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
