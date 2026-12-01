import type { Map as MapLibreMap } from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import {
  coordinate,
  lastPoint,
  meters,
  observedEvent,
  isActive,
  trackSegments,
  type Coordinate,
  type PlaybackPoint,
  type ScenarioEvent,
} from "../lib/telemetry.ts";
import { currentDeparture, MAX_INTERP_GAP_S, PRESENTATION_BUFFER_S, sampleBracket, SIM_FLAG_OUTLIER, SIM_FLAG_REPEAT, upperBound } from "../lib/sim-adapter.ts";
import type { SimBusTrip } from "../lib/sim-types.ts";
import { bezier, roundedRoadPath, type CurveSpan, type RoadPoint } from "../lib/road-curve.ts";

const METERS_PER_DEG_LAT = 111_195;
const DEFAULT_ORIGIN: Coordinate = [73.4398, 61.2523];
const EARTH_CIRCUMFERENCE_M = 40075016.686;
const DEFAULT_FOV_DEG = 58;
const MAX_HEADING_COST = 4.5; // A perpendicular match would cost 5.
const MAX_ROAD_SNAP_M = 20;
export const RIGHT_HAND_LANE_OFFSET_M = 2.15;
export const MIN_BUS_HEADWAY_M = 17.5;

export type CompiledRoutePath = {
  originLon: number;
  originLat: number;
  cosLat: number;
  coords: Coordinate[];
  x: Float64Array;
  z: Float64Array;
  cumDist: Float64Array;
  segDx: Float64Array;
  segDz: Float64Array;
  segLen: Float64Array;
  spans: (CurveSpan | null)[];
  totalLength: number;
};

function clamp(value: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, value));
}
function shortestAngleDiff(from: number, to: number) {
  return (((to - from + 180) % 360 + 360) % 360) - 180;
}
function heading(dx: number, dz: number) {
  return ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
}
function toXZ(lon: number, lat: number, route: Pick<CompiledRoutePath, "originLon" | "originLat" | "cosLat">): RoadPoint {
  return { x: (lon - route.originLon) * METERS_PER_DEG_LAT * route.cosLat,
    z: (route.originLat - lat) * METERS_PER_DEG_LAT };
}
function toLngLat(point: RoadPoint, route: Pick<CompiledRoutePath, "originLon" | "originLat" | "cosLat">): Coordinate {
  return [route.originLon + point.x / (METERS_PER_DEG_LAT * route.cosLat),
    route.originLat - point.z / METERS_PER_DEG_LAT];
}
export function compileRoutePath(rawCoords: Coordinate[], origin: Coordinate = DEFAULT_ORIGIN, tight = false): CompiledRoutePath | null {
  const frame = { originLon: origin[0], originLat: origin[1], cosLat: Math.cos(origin[1] * Math.PI / 180) };
  const { vertices, spans } = roundedRoadPath(rawCoords.map((coord) => toXZ(...coord, frame)),
    tight ? { radius: 12, maxCut: 10, tolerance: 0.65 } : { radius: 24, maxCut: 25, tolerance: 1 });
  const n = vertices.length;
  if (n < 2) return null;
  const x = Float64Array.from(vertices, (v) => v.x);
  const z = Float64Array.from(vertices, (v) => v.z);
  const cumDist = new Float64Array(n);
  const segDx = new Float64Array(n - 1);
  const segDz = new Float64Array(n - 1);
  const segLen = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    segDx[i] = x[i + 1] - x[i];
    segDz[i] = z[i + 1] - z[i];
    segLen[i] = Math.hypot(segDx[i], segDz[i]);
    cumDist[i + 1] = cumDist[i] + segLen[i];
  }
  return { ...frame, coords: vertices.map((p) => toLngLat(p, frame)), x, z, cumDist, segDx, segDz, segLen,
    spans, totalLength: cumDist[n - 1] };
}

function routeFrame(route: CompiledRoutePath, s: number) {
  s = clamp(s, 0, route.totalLength);
  const index = Math.min(upperBound(route.cumDist, s) - 1, route.segLen.length - 1);
  const fraction = (s - route.cumDist[index]) / route.segLen[index];
  const span = route.spans[index];
  const u = span ? span.from + fraction * (span.to - span.from) : fraction;
  const point = span ? bezier(span.curve.points, u) : {
    x: route.x[index] + route.segDx[index] * fraction,
    z: route.z[index] + route.segDz[index] * fraction,
  };
  const tangent = span ? bezier(span.curve.derivatives, u) : { x: route.segDx[index], z: route.segDz[index] };
  return { s, point, tangent, index };
}

function lanePoint(route: CompiledRoutePath, s: number, laneOffsetM: number) {
  const frame = routeFrame(route, s);
  if (laneOffsetM === 0) return frame;
  const left = Math.max(0, frame.s - 3.5);
  const right = Math.min(route.totalLength, frame.s + 3.5);
  let { x: dx, z: dz } = frame.tangent;
  if (route.spans[frame.index] || left < route.cumDist[frame.index] || right > route.cumDist[frame.index + 1]) {
    const back = routeFrame(route, left).point;
    const ahead = routeFrame(route, right).point;
    dx = ahead.x - back.x;
    dz = ahead.z - back.z;
  }
  // Near a reversal the chord can almost cancel out. Fade the offset towards the centerline there.
  const length = Math.max(Math.hypot(dx, dz), (right - left) * 0.6);
  frame.point.x -= (dz / length) * laneOffsetM;
  frame.point.z += (dx / length) * laneOffsetM;
  return frame;
}

export function sampleRouteAtArcLength(route: CompiledRoutePath, s: number, laneOffsetM = 0) {
  const { point, tangent, index, s: along } = lanePoint(route, s, laneOffsetM);
  const rear = Math.max(0, along - 4.5);
  const front = Math.min(route.totalLength, along + 4.5);
  let { x: dx, z: dz } = tangent;
  // The body follows the chord through the road under the bus, not a point on the centerline.
  if (route.spans[index] || rear - 3.5 < route.cumDist[index] || front + 3.5 > route.cumDist[index + 1]) {
    const a = lanePoint(route, rear, laneOffsetM).point;
    const b = lanePoint(route, front, laneOffsetM).point;
    dx = b.x - a.x;
    dz = b.z - a.z;
  }
  const [lon, lat] = toLngLat(point, route);
  return { lon, lat, x: point.x, z: point.z, headingDeg: heading(dx, dz), s: along };
}

export function projectOntoRoute(route: CompiledRoutePath, lon: number, lat: number, course: number | null, hint?: number) {
  const p = toXZ(lon, lat, route);
  const angle = (course ?? 0) * Math.PI / 180;
  const vx = Math.sin(angle), vz = -Math.cos(angle);
  let score = Infinity;
  let distanceM = Infinity, s = 0, headingCost = 0;
  for (let i = 0; i < route.segLen.length; i++) {
    const dx = route.segDx[i], dz = route.segDz[i], length = route.segLen[i];
    const ux = p.x - route.x[i], uz = p.z - route.z[i];
    const t = clamp((ux * dx + uz * dz) / (length * length), 0, 1);
    const x = ux - dx * t, z = uz - dz * t;
    const d2 = x * x + z * z;
    if (d2 > (score + 1) ** 2) continue;
    const d = Math.sqrt(d2);
    const candidate = route.cumDist[i] + t * length;
    const directional = course === null ? 0 : 5 * (1 - (vx * dx + vz * dz) / length);
    const jump = hint === undefined ? 0 : Math.max(0, hint - candidate - 25, candidate - hint - 220);
    const total = d + directional + Math.min(jump * 0.28, 500);
    if (total < score) {
      score = total;
      s = candidate;
      distanceM = d;
      headingCost = directional;
    }
  }
  return { s, distanceM, headingCost };
}

export function extractForwardPath(route: CompiledRoutePath, s: number, length = 45, step = 2.25, lane = RIGHT_HAND_LANE_OFFSET_M) {
  if (route.totalLength - s < 2 || length <= 0 || step <= 0) return [];
  let previous = lanePoint(route, s, lane).point;
  const points = [toLngLat(previous, route)];
  let distance = 0;
  while (s < route.totalLength && distance < length) {
    s = Math.min(s + step, route.totalLength);
    const point = lanePoint(route, s, lane).point;
    const span = Math.hypot(point.x - previous.x, point.z - previous.z);
    const part = Math.min(span, length - distance);
    if (part > 0) {
      const ratio = part / span;
      points.push(toLngLat({ x: previous.x + ratio * (point.x - previous.x),
        z: previous.z + ratio * (point.z - previous.z) }, route));
      distance += part;
    }
    previous = point;
  }
  return points;
}

const projected = new WeakMap<SimBusTrip, Map<CompiledRoutePath, ReturnType<typeof projectOntoRoute>[]>>();
function projectedSamples(bus: SimBusTrip, route: CompiledRoutePath) {
  let byRoute = projected.get(bus);
  if (!byRoute) projected.set(bus, byRoute = new Map());
  const cached = byRoute.get(route);
  if (cached) return cached;
  let last: ReturnType<typeof projectOntoRoute> | undefined;
  let lastMeasured = -Infinity;
  let lastReceived = -Infinity;
  let previousSpeed = Infinity;
  const order = bus.mx.map((_, i) => i).filter((i) => !(bus.flg[i] & SIM_FLAG_REPEAT))
    .sort((a, b) => bus.mx[a] - bus.mx[b]);
  const values: ReturnType<typeof projectOntoRoute>[] = [];
  for (const i of order) {
    const gap = bus.mx[i] - lastMeasured;
    const previous = last && gap <= MAX_INTERP_GAP_S && lastReceived <= bus.rx[i] ? last : undefined;
    const course = bus.spd[i] >= 1 ? bus.hdg[i] : null;
    const point = projectOntoRoute(route, bus.lon[i], bus.lat[i], course, previous?.s);
    values[i] = point;
    if (point.distanceM <= MAX_ROAD_SNAP_M && point.headingCost <= MAX_HEADING_COST && !(bus.flg[i] & SIM_FLAG_OUTLIER)) {
      if (previous && Math.abs(point.s - previous.s) <= 7 &&
        (point.s < previous.s || (bus.spd[i] < 1 && previousSpeed < 1))) point.s = previous.s;
      last = point;
      lastMeasured = bus.mx[i];
      lastReceived = bus.rx[i];
      previousSpeed = bus.spd[i];
    }
  }
  byRoute.set(route, values);
  return values;
}

function observationPosition(bus: SimBusTrip, index: number): Coordinate {
  return [bus.lon[index], bus.lat[index]];
}

function connectedSpan(bus: SimBusTrip, left: number, right: number,
  routes: CompiledRoutePath[], availableAt = Infinity) {
  if ((bus.flg[left] | bus.flg[right]) & SIM_FLAG_OUTLIER) return null;
  const gap = bus.mx[right] - bus.mx[left];
  if (gap > MAX_INTERP_GAP_S || (left !== right && gap <= 0)) return null;
  const straight = meters(observationPosition(bus, left), observationPosition(bus, right));
  if (straight > 44 * gap + 12) return null;
  // A tight turn can cover much more road than the chord between its GPS fixes.
  const speedDistance = gap * Math.min(44, (bus.spd[left] + bus.spd[right]) / 7.2);
  const maxTravel = Math.max(straight * 2.2 + 12, speedDistance * 1.2 + 12);
  const delivered = Math.max(bus.rx[left], bus.rx[right]);
  const limit = Math.min(availableAt, Math.max(delivered, bus.mx[left] + PRESENTATION_BUFFER_S));
  const incoming: number[] = [], outgoing: number[] = [];
  let available = delivered;
  if (routes.length > 1) {
    let time = bus.mx[left];
    while (true) {
      const previous = sampleBracket(bus, time - 0.000001, delivered, true)?.left;
      if (previous === undefined || bus.mx[left] - bus.mx[previous] > PRESENTATION_BUFFER_S
          || time - bus.mx[previous] > MAX_INTERP_GAP_S) break;
      incoming.push(previous);
      time = bus.mx[previous];
    }
    time = bus.mx[right];
    while (true) {
      const next = sampleBracket(bus, time, limit, true)?.right;
      if (next == null || bus.mx[next] > bus.mx[left] + PRESENTATION_BUFFER_S) break;
      outgoing.push(next);
      available = Math.max(available, bus.rx[next]);
      time = bus.mx[next];
    }
  }
  let best: { path: CompiledRoutePath; start: number; end: number; available: number } | null = null;
  let cost = Infinity;
  for (const path of routes) {
    const samples = projectedSamples(bus, path);
    const a = samples[left], b = samples[right];
    if (a.distanceM > MAX_ROAD_SNAP_M || b.distanceM > MAX_ROAD_SNAP_M ||
      a.headingCost > MAX_HEADING_COST || b.headingCost > MAX_HEADING_COST) continue;
    const travel = b.s - a.s;
    if (travel < 0 || travel > maxTravel) continue;
    // Nearby observations disambiguate a fork while the two endpoints still fit both branches.
    const contextCost = (indices: number[]) => indices.reduce((max, index) => {
      const sample = samples[index];
      return Math.max(max, Math.min(30, sample.distanceM + sample.headingCost));
    }, 0);
    const score = a.distanceM + b.distanceM + a.headingCost + b.headingCost
      + Math.abs(travel - straight) * 0.05 + contextCost(incoming) * 0.35 + contextCost(outgoing) * 0.5;
    if (score < cost) {
      best = { path, start: a.s, end: b.s, available };
      cost = score;
    }
  }
  return best;
}

export type RoadTraceSpan = {
  from: number; to: number; available: number; coordinates: Coordinate[];
};

export function roadTraceSpans(bus: SimBusTrip, routes: CompiledRoutePath[]): RoadTraceSpan[] {
  const indices = bus.mx.map((_, i) => i).filter((i) => !(bus.flg[i] & (SIM_FLAG_REPEAT | SIM_FLAG_OUTLIER)))
    .sort((a, b) => bus.mx[a] - bus.mx[b]);
  const spans: RoadTraceSpan[] = [];
  for (let i = 1; i < indices.length; i++) {
    const left = indices[i - 1], right = indices[i];
    const span = connectedSpan(bus, left, right, routes);
    if (!span) continue;
    const { path, start, end } = span;
    const coordinates = [toLngLat(routeFrame(path, start).point, path)];
    for (let j = upperBound(path.cumDist, start); j < path.cumDist.length && path.cumDist[j] < end; j++) {
      coordinates.push(path.coords[j]);
    }
    coordinates.push(toLngLat(routeFrame(path, end).point, path));
    spans.push({ from: bus.mx[left], to: bus.mx[right], available: span.available, coordinates });
  }
  return spans;
}

export function roadTraceLines(spans: RoadTraceSpan[], from: number, to: number, availableAt: number) {
  const lines: Coordinate[][] = [];
  let prior: RoadTraceSpan | undefined;
  for (const span of spans) {
    if (span.from < from || span.to > to || span.available > availableAt) continue;
    const current = lines.at(-1);
    if (current && prior?.to === span.from && meters(current.at(-1)!, span.coordinates[0]) < 0.2) {
      for (const point of span.coordinates.slice(1)) current.push(point);
    } else {
      lines.push([...span.coordinates]);
    }
    prior = span;
  }
  return lines;
}

// Integrate a nonnegative speed curve with the measured endpoint speeds and exact observed distance.
export function distanceAtTime(distance: number, seconds: number, v0: number, v1: number, elapsed: number) {
  if (distance <= 0 || elapsed <= 0) return 0;
  if (elapsed >= seconds) return distance;
  const ramp = Math.min(seconds / 3, distance / Math.max(0.001, v0 + v1));
  const cruise = (distance - (v0 + v1) * ramp / 2) / (seconds - ramp);
  if (elapsed < ramp) return elapsed * (v0 + (cruise - v0) * elapsed / (2 * ramp));
  const right = seconds - elapsed;
  if (right < ramp) return distance - right * (v1 + (cruise - v1) * right / (2 * ramp));
  return (v0 + cruise) * ramp / 2 + cruise * (elapsed - ramp);
}

export type SmoothBusPose = {
  lon: number; lat: number; speedKmh: number; headingDeg: number;
  quality: "observed" | "estimated" | "stale"; routeS: number | null;
  routePath: CompiledRoutePath | null; laneOffset: number;
  outside: boolean; braking: boolean;
};

function offsetMeters(origin: Coordinate, bearing: number, meters: number): Coordinate {
  const angle = bearing * Math.PI / 180;
  return [origin[0] + meters * Math.sin(angle) / (Math.cos(origin[1] * Math.PI / 180) * METERS_PER_DEG_LAT),
    origin[1] + meters * Math.cos(angle) / METERS_PER_DEG_LAT];
}

export function sampleSmoothSimBusPose(
  bus: SimBusTrip, second: number, availableAt: number, route?: CompiledRoutePath,
  laneOffset = RIGHT_HAND_LANE_OFFSET_M, alternatives: CompiledRoutePath[] = [], requireRoad = false,
): SmoothBusPose | null {
  if (second > bus.end_s + 8) return null;
  const bracket = sampleBracket(bus, second, availableAt, true);
  if (!bracket) return null;
  const { left, right } = bracket;
  const paths = route ? [route, ...alternatives] : alternatives;

  function lastKnown(): SmoothBusPose | null {
    let time = second;
    for (let attempt = 0; attempt < 16; attempt++) {
      const previous = sampleBracket(bus, time, availableAt, true)?.left;
      if (previous === undefined) return null;
      const match = connectedSpan(bus, previous, previous, paths, availableAt);
      if (match || !requireRoad) {
        const position = match ? sampleRouteAtArcLength(match.path, match.start, laneOffset)
          : { lon: bus.lon[previous], lat: bus.lat[previous], headingDeg: bus.hdg[previous] ?? 0 };
        return { ...position, speedKmh: 0, quality: "stale", routeS: null, routePath: null,
          laneOffset: 0, outside: false, braking: false };
      }
      time = bus.mx[previous] - 0.000001;
    }
    return null;
  }

  if ((bus.flg[left] & SIM_FLAG_OUTLIER) || second - bus.mx[left] > MAX_INTERP_GAP_S ||
      (right === null && Math.min(availableAt, bus.end_s) - bus.mx[left] > MAX_INTERP_GAP_S)) return lastKnown();
  const next = right ?? left;
  const a = observationPosition(bus, left), b = observationPosition(bus, next);
  const gap = bus.mx[next] - bus.mx[left];
  const distance = meters(a, b);
  const elapsed = second - bus.mx[left];
  if ((bus.flg[next] & SIM_FLAG_OUTLIER) || distance > 44 * gap + 12) return lastKnown();
  const speedA = bus.spd[left], speedB = bus.spd[next];
  const t = gap > 0 ? clamp(elapsed / gap, 0, 1) : 0;
  const speedKmh = speedA + (speedB - speedA) * t;
  const outside = Boolean(bus.outside[left]);
  const braking = gap > 0 && (speedA - speedB) / gap >= 1.05;
  const span = connectedSpan(bus, left, next, paths, availableAt);
  if (span) {
    const s = span.start + distanceAtTime(span.end - span.start, gap, speedA / 3.6, speedB / 3.6, elapsed);
    const pose = sampleRouteAtArcLength(span.path, s, laneOffset);
    return { ...pose, speedKmh, quality: "estimated", routeS: s, routePath: span.path, laneOffset, outside, braking };
  }
  if (requireRoad) return lastKnown();

  const from = connectedSpan(bus, left, left, paths, availableAt);
  const to = connectedSpan(bus, next, next, paths, availableAt);
  const start = from ? sampleRouteAtArcLength(from.path, from.start, laneOffset) : { lon: a[0], lat: a[1] };
  const end = to ? sampleRouteAtArcLength(to.path, to.start, laneOffset) : { lon: b[0], lat: b[1] };
  const fraction = distance > 0 ? distanceAtTime(distance, gap, speedA / 3.6, speedB / 3.6, elapsed) / distance : t;
  const course = distance > 0.25
    ? heading((end.lon - start.lon) * Math.cos(start.lat * Math.PI / 180), start.lat - end.lat)
    : bus.hdg[left] ?? 0;
  const lon = start.lon + (end.lon - start.lon) * fraction;
  const lat = start.lat + (end.lat - start.lat) * fraction;
  return { lon, lat, headingDeg: course, speedKmh, routeS: null, routePath: null, laneOffset: 0, outside, braking,
    quality: elapsed > 0 && right !== null ? "estimated" : "observed" };
}

export function turnSignal(pose: SmoothBusPose, second: number): -1 | 0 | 1 {
  if (!pose.routePath || pose.routeS === null || pose.speedKmh < 5 || Math.floor(second * 2) % 2 !== 0) return 0;
  const ahead = sampleRouteAtArcLength(pose.routePath, pose.routeS + 15);
  const turn = shortestAngleDiff(pose.headingDeg, ahead.headingDeg);
  return turn > 23 ? 1 : turn < -23 ? -1 : 0;
}

export type HeadwayAdjustableBus = {
  id: string; lon: number; lat: number; headingDeg: number; speedKmh: number;
  routeS: number | null; routePath: CompiledRoutePath | null; laneOffset: number;
  tripId: string; departure: number; quality?: SmoothBusPose["quality"];
};

type HeadwayState = {
  tripId: string;
  route: { path: CompiledRoutePath; s: number; desired: number } | null;
  position: Pick<HeadwayAdjustableBus, "lon" | "lat" | "headingDeg">;
};
export type BusMotionCache = Map<string, HeadwayState>;
const roadFrame = { originLon: DEFAULT_ORIGIN[0], originLat: DEFAULT_ORIGIN[1], cosLat: Math.cos(DEFAULT_ORIGIN[1] * Math.PI / 180) };

export function resolveBusHeadwaySpacing(buses: HeadwayAdjustableBus[], modelDelta: number, memory: BusMotionCache) {
  function previous(bus: HeadwayAdjustableBus) {
    const item = memory.get(bus.id);
    return item?.tripId === bus.tripId ? item : undefined;
  }
  function save(bus: HeadwayAdjustableBus, route: HeadwayState["route"]) {
    const { lon, lat, headingDeg } = bus;
    memory.set(bus.id, { tripId: bus.tripId, route, position: { lon, lat, headingDeg } });
  }

  const groups = new Map<CompiledRoutePath, HeadwayAdjustableBus[]>();
  for (const bus of buses) {
    if (!bus.routePath || bus.routeS === null) {
      const last = previous(bus);
      // A moving source may resume far away after packet loss. Keep the last rendered fix during the gap.
      if (last && bus.quality === "stale") Object.assign(bus, last.position);
      save(bus, null);
      continue;
    }
    const list = groups.get(bus.routePath) ?? [];
    list.push(bus);
    groups.set(bus.routePath, list);
  }
  for (const [path, group] of groups) {
    const progress = (bus: HeadwayAdjustableBus) => {
      const old = previous(bus)?.route;
      return old?.path === path ? old.s : bus.routeS!;
    };
    group.sort((a, b) => progress(b) - progress(a) || a.departure - b.departure || a.id.localeCompare(b.id));
    let leader = Infinity;
    for (const bus of group) {
      const wanted = bus.routeS!;
      const last = previous(bus);
      const old = last?.route;
      // GPS tracks are independent. Reserve space on a shared lane if it fits near the measured pose.
      const target = clamp(leader - MIN_BUS_HEADWAY_M, Math.max(0, wanted - MIN_BUS_HEADWAY_M), wanted);
      let s = last ? wanted : target;
      if (old?.path === path) {
        const speed = bus.speedKmh / 3.6;
        const advance = clamp(wanted - old.desired, 0, Math.max(22, speed * 1.5) * modelDelta);
        const release = Math.min(2, speed / 2) * modelDelta;
        s = clamp(target, old.s, old.s + advance + release);
        if (modelDelta > 0 && (s !== wanted || old.s !== old.desired)) bus.speedKmh = 3.6 * (s - old.s) / modelDelta;
      } else if (last && old && old.desired > old.s) {
        // The plan and a bypass can share the same street with different arc origins.
        const shifted = Math.max(0, wanted - Math.min(MIN_BUS_HEADWAY_M, old.desired - old.s));
        const pose = sampleRouteAtArcLength(path, shifted, bus.laneOffset);
        const prior: Coordinate = [last.position.lon, last.position.lat];
        if (Math.abs(shortestAngleDiff(last.position.headingDeg, pose.headingDeg)) < 65 &&
          meters(prior, [pose.lon, pose.lat]) < meters(prior, [bus.lon, bus.lat])) s = shifted;
      }
      if (s !== wanted) Object.assign(bus, sampleRouteAtArcLength(path, s, bus.laneOffset));
      bus.routeS = s;
      leader = s;
      save(bus, { path, s, desired: wanted });
    }
  }
}

export function classifySimBusTone(bus: SimBusTrip, pose: Pick<SmoothBusPose, "outside"> & Partial<Pick<SmoothBusPose, "quality">>, second: number, availableAt: number, startMs: number) {
  if (pose.quality === "stale") return "gap";
  if (pose.outside && currentDeparture(bus, second, availableAt).length) return "deviation";
  const now = startMs + second * 1000;
  const passed = bus.math.stops.filter((stop) => stop.available_s <= availableAt && stop.actual_at &&
    Date.parse(stop.actual_at) <= now).at(-1);
  if (passed?.schedule_status === "late") return "late";
  if (bus.math.stops.some((stop) => Date.parse(stop.planned_at) + 900_000 < now &&
      (stop.available_s > availableAt || !stop.actual_at || Date.parse(stop.actual_at) > now))) return "late";
  return "on_time";
}

export function altitudeToZoom(
  map: MapLibreMap,
  altitudeMeters: number,
  pitchDeg: number,
  latDeg: number,
  fovDeg = DEFAULT_FOV_DEG,
): number {
  const h = Math.max(240, map.getContainer().clientHeight || 800);
  const dPx = h / 2 / Math.tan(((fovDeg / 2) * Math.PI) / 180);
  const cosPitch = Math.max(0.16, Math.cos((pitchDeg * Math.PI) / 180));
  const dMeters = Math.max(10, altitudeMeters) / cosPitch;
  const cosLat = Math.max(0.1, Math.cos((latDeg * Math.PI) / 180));
  const zoom = Math.log2(
    (EARTH_CIRCUMFERENCE_M * cosLat * dPx) / (512 * dMeters),
  );
  return Math.min(20.5, Math.max(11, zoom));
}

export function zoomToAltitude(
  map: MapLibreMap,
  zoom: number,
  pitchDeg: number,
  latDeg: number,
  fovDeg = DEFAULT_FOV_DEG,
): number {
  const h = Math.max(240, map.getContainer().clientHeight || 800);
  const dPx = h / 2 / Math.tan(((fovDeg / 2) * Math.PI) / 180);
  const cosPitch = Math.max(0.16, Math.cos((pitchDeg * Math.PI) / 180));
  const cosLat = Math.max(0.1, Math.cos((latDeg * Math.PI) / 180));
  const mpp = (EARTH_CIRCUMFERENCE_M * cosLat) / (512 * Math.pow(2, zoom));
  return mpp * dPx * cosPitch;
}

type Spring = { value: number; velocity: number };
export function smoothDamp(state: Spring, target: number, seconds: number, dt: number) {
  const omega = 2 / seconds;
  const away = state.value - target;
  const impulse = (state.velocity + omega * away) * dt;
  const decay = Math.exp(-omega * dt);
  state.value = target + (away + impulse) * decay;
  state.velocity = (state.velocity - omega * impulse) * decay;
  return state.value;
}

export function dampBearing(state: Spring, target: number, seconds: number, dt: number) {
  return smoothDamp(state, state.value + shortestAngleDiff(state.value, target), seconds, dt);
}

export function createDroneChaseState() {
  return {
    initialized: false,
    x: { value: 0, velocity: 0 },
    z: { value: 0, velocity: 0 },
    bearing: { value: 0, velocity: 0 },
  };
}

export function followCamera(
  map: MapLibreMap,
  pose: { lon: number; lat: number; headingDeg: number; speedKmh: number },
  state: ReturnType<typeof createDroneChaseState>,
  dt: number,
) {
  const pitch = 66;
  const altitude = 13.8;
  const bus = toXZ(pose.lon, pose.lat, roadFrame);
  if (!state.initialized) {
    state.initialized = true;
    state.x = { value: bus.x, velocity: 0 };
    state.z = { value: bus.z, velocity: 0 };
    state.bearing = { value: pose.headingDeg, velocity: 0 };
  }
  const bearing = dampBearing(state.bearing, pose.headingDeg, 0.66, dt);
  const x = smoothDamp(state.x, bus.x, 0.32, dt);
  const z = smoothDamp(state.z, bus.z, 0.32, dt);
  const [lon, lat] = toLngLat({ x, z }, roadFrame);
  const center = offsetMeters([lon, lat], bearing, 12);
  const zoom = altitudeToZoom(map, altitude, pitch, center[1]);
  const current = map.getCenter();
  if (meters(center, [current.lng, current.lat]) < 0.02 &&
    Math.abs(shortestAngleDiff(map.getBearing(), bearing)) < 0.05 &&
    Math.abs(map.getZoom() - zoom) < 0.0001 && map.getPitch() === pitch) return;
  map.jumpTo({ center, zoom, pitch, bearing });
}

export function addGpsLayers(map: MapLibreMap) {
  if (!map.getSource("diagnostics")) {
    map.addSource("diagnostics", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  if (!map.getLayer("gps-tether")) {
    map.addLayer({
      id: "gps-tether",
      type: "line",
      source: "diagnostics",
      filter: ["==", ["get", "kind"], "tether"],
      paint: {
        "line-color": "#a855f7",
        "line-width": 2,
        "line-dasharray": [2, 2],
      },
    });
  }
  if (!map.getLayer("gps-bias-trace")) {
    map.addLayer({
      id: "gps-bias-trace",
      type: "line",
      source: "diagnostics",
      filter: ["==", ["get", "kind"], "bias"],
      paint: {
        "line-color": "#9333ea",
        "line-width": 2.5,
        "line-opacity": 0.72,
      },
    });
  }
  if (!map.getLayer("gps-observations")) {
    map.addLayer({
      id: "gps-observations",
      type: "circle",
      source: "diagnostics",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": [
          "case",
          ["==", ["get", "kind"], "outlier"],
          7,
          ["==", ["get", "kind"], "truth"],
          6,
          4,
        ],
        "circle-color": [
          "case",
          ["==", ["get", "kind"], "truth"],
          "#10b981",
          "#fbf4ff",
        ],
        "circle-opacity": ["get", "alpha"],
        "circle-stroke-color": [
          "case",
          ["==", ["get", "kind"], "truth"],
          "#d1fae5",
          "#9333ea",
        ],
        "circle-stroke-opacity": ["get", "alpha"],
        "circle-stroke-width": 2,
      },
    });
  }
  if (!map.getLayer("gps-text")) {
    map.addLayer({
      id: "gps-text",
      type: "symbol",
      source: "diagnostics",
      filter: ["==", ["get", "kind"], "outlier"],
      layout: {
        "text-field": ["get", "label"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12.5,
        "text-anchor": "left",
        "text-offset": [0.7, 0],
      },
      paint: {
        "text-color": "#9333ea",
        "text-halo-color": "#fbf4ff",
        "text-halo-width": 2.2,
      },
    });
  }
}

export function diagnostics(
  rows: PlaybackPoint[],
  truthRows: PlaybackPoint[] | undefined,
  cursor: number,
  reliable: PlaybackPoint | undefined,
  suspect: Set<string>,
  configured: ScenarioEvent[],
): FeatureCollection {
  const features: FeatureCollection["features"] = [];
  const truth = truthRows ? lastPoint(truthRows, cursor) : undefined;
  if (truth)
    features.push({
      type: "Feature",
      properties: { kind: "truth", alpha: 1 },
      geometry: { type: "Point", coordinates: coordinate(truth) },
    });
  const visible = observedEvent(rows, cursor)
    .filter((p) => cursor - (p.receivedSecond ?? p.second) <= 90)
    .slice(-14);
  const outliers = visible.filter((point) => suspect.has(point.timestamp));
  const standout = outliers.at(-1);
  for (const segment of trackSegments(
    visible.filter(
      (point) =>
        !outliers.includes(point) &&
        configured.some(
          (event) => event.kind === "gps_bias" && isActive(event, point.second),
        ),
    ),
  )) {
    features.push({
      type: "Feature",
      properties: { kind: "bias" },
      geometry: { type: "LineString", coordinates: segment },
    });
  }
  for (const p of visible) {
    if (outliers.includes(p) && p !== standout) continue;
    const outlier = p === standout;
    const reference = outlier
      ? reliable
      : undefined;
    const amount = reference
      ? Math.round(meters(coordinate(reference), coordinate(p)))
      : null;
    if (reference)
      features.push({
        type: "Feature",
        properties: { kind: "tether" },
        geometry: {
          type: "LineString",
          coordinates: [coordinate(reference), coordinate(p)],
        },
      });
    const age = cursor - (p.receivedSecond ?? p.second);
    const alpha = outlier
      ? Math.max(0.45, 1 - age / 120)
      : Math.max(0.15, 1 - age / 95);
    features.push({
      type: "Feature",
      properties: {
        kind: outlier ? "outlier" : "raw",
        alpha,
        label: outlier
          ? "Выброс GPS" + (amount !== null ? " · " + amount + " м" : "")
          : "",
      },
      geometry: { type: "Point", coordinates: coordinate(p) },
    });
  }
  return { type: "FeatureCollection", features };
}
