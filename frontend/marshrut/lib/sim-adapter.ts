import { defaultScenario, type Coordinate, type Detected, type Fleet, type PlaybackPoint, type Report } from "./telemetry.ts";
import type { SimBundle, SimBusTrip, SimRun, SimTruth } from "./sim-types.ts";

export const SIM_FLAG_DELAYED = 1;
export const SIM_FLAG_REPEAT = 2;
export const SIM_FLAG_OUTLIER = 4;
export const MAX_INTERP_GAP_S = 15;
export const PRESENTATION_BUFFER_S = 20;

export type SimBusPose = {
  lon: number;
  lat: number;
  speedKmh: number;
  headingDeg: number;
  accuracyM: number | null;
  flags: number;
  quality: "observed" | "estimated" | "unknown";
  active: boolean;
};

const rowsCache = new WeakMap<SimBusTrip, PlaybackPoint[]>();
const byVehicleCache = new WeakMap<SimBundle, Map<string, SimBusTrip[]>>();
const busStartMsCache = new WeakMap<SimBusTrip, number>();

export function hydrateRun(run: SimRun): SimBundle {
  if (run.schema !== "marshrut-sim-v2" || run.mode !== "computed") {
    throw new Error("Сервер не вернул вычисленный прогон.");
  }
  const start = Date.parse(run.meta.start_at);
  const buses: SimBusTrip[] = run.trips.map((trip) => ({
    ...trip, rx: [], mx: [], lon: [], lat: [], spd: [], hdg: [], acc: [], flg: [], outside: [], packets: [],
  }));
  const byTrip = new Map(buses.map((trip) => [trip.trip_id, trip]));
  const outliers = new Map(buses.map((trip) => [trip.trip_id, new Set(trip.math.outlier_ids)]));
  const observed = new Set<string>();
  for (const packet of run.deliveries) {
    const { observation: obs, received_at: received } = packet;
    const bus = byTrip.get(obs.trip_id);
    if (!bus) continue;
    const rx = (Date.parse(received) - start) / 1000;
    const mx = (Date.parse(obs.measured_at) - start) / 1000;
    let flags = rx > mx + 0.05 ? SIM_FLAG_DELAYED : 0;
    if (observed.has(obs.observation_id)) flags |= SIM_FLAG_REPEAT;
    if (outliers.get(obs.trip_id)?.has(obs.observation_id)) flags |= SIM_FLAG_OUTLIER;
    observed.add(obs.observation_id);
    bus.rx.push(rx);
    bus.mx.push(mx);
    bus.lon.push(obs.position[0]);
    bus.lat.push(obs.position[1]);
    bus.spd.push(obs.speed_kmh ?? 0);
    bus.hdg.push(obs.heading_deg);
    bus.acc.push(obs.accuracy_m);
    bus.flg.push(flags);
    bus.outside.push(bus.math.outside[obs.observation_id] ?? 0);
    bus.packets.push(packet);
  }
  for (const bus of buses) busStartMsCache.set(bus, start);
  return { ...run, buses };
}

export function simTripRows(bus: SimBusTrip): PlaybackPoint[] {
  const cached = rowsCache.get(bus);
  if (cached) return cached;
  const byId = new Map<string, PlaybackPoint>();
  for (const [i, packet] of bus.packets.entries()) {
    const obs = packet.observation;
    const repeated = byId.get(obs.observation_id);
    if (repeated) {
      repeated.repeatSecond ??= bus.rx[i];
      continue;
    }
    byId.set(obs.observation_id, {
      second: bus.mx[i], receivedSecond: bus.rx[i], observationId: obs.observation_id,
      timestamp: obs.measured_at, accuracyM: obs.accuracy_m, vehicle_id: obs.vehicle_id,
      latitude: obs.position[1], longitude: obs.position[0],
      speed_kmh: obs.speed_kmh ?? 0, course: obs.heading_deg ?? 0,
    });
  }
  const rows = [...byId.values()].sort((a, b) => a.second - b.second);
  rowsCache.set(bus, rows);
  return rows;
}

function tripsByVehicle(bundle: SimBundle) {
  const cached = byVehicleCache.get(bundle);
  if (cached) return cached;
  const grouped = new Map<string, SimBusTrip[]>();
  for (const trip of bundle.buses) {
    const trips = grouped.get(trip.vehicle_id) ?? [];
    trips.push(trip);
    grouped.set(trip.vehicle_id, trips);
  }
  for (const trips of grouped.values()) trips.sort((a, b) => a.start_s - b.start_s);
  byVehicleCache.set(bundle, grouped);
  return grouped;
}

export function activeSimTrips(bundle: SimBundle, second: number) {
  const active = new Map<string, SimBusTrip>();
  for (const [id, trips] of tripsByVehicle(bundle)) {
    const trip = trips.findLast((t) => (t.rx[0] ?? t.start_s) <= second) ?? trips[0];
    active.set(id, trip);
  }
  return active;
}

export function simBundleToSessionData(bundle: SimBundle) {
  const start = Date.parse(bundle.meta.start_at);
  const fleet: Fleet = {};
  for (const [id, trips] of tripsByVehicle(bundle)) {
    fleet[id] = trips.flatMap(simTripRows).sort((a, b) => a.second - b.second);
  }
  const modelStart = new Date(start + 5 * 3600 * 1000).toISOString();
  const scenario = bundle.settings ?? {
    ...defaultScenario,
    vehicles: bundle.meta.vehicles, trips: bundle.meta.trips,
    route: bundle.id === "import" ? bundle.routes[0].route_id : "mixed",
    date: modelStart.slice(0, 10), start: modelStart.slice(11, 16),
    threshold: bundle.meta.threshold_m, seed: bundle.meta.seed,
    sample_interval_s: bundle.meta.sample_interval_s,
  };
  const initialSelected = bundle.id !== "local" && bundle.id !== "import" && fleet["bus-02"]
    ? "bus-02" : Object.keys(fleet)[0] ?? "";
  const first = bundle.deliveries[0];
  const initialCursor = bundle.id === "local"
    ? Math.min(bundle.meta.duration_s, first ? (Date.parse(first.received_at) - start) / 1000 + MAX_INTERP_GAP_S : 0)
    : bundle.id === "surgut-100"
      ? Math.min(bundle.meta.duration_s, bundle.meta.peak_at_s + MAX_INTERP_GAP_S + 30)
      : bundle.meta.first_event_s || bundle.meta.peak_at_s;
  return { scenario, fleet, start, initialSelected, initialCursor };
}

export function truthRows(truth: SimTruth | null, trip: SimBusTrip | undefined, startMs: number) {
  const run = truth?.ground_truth.find((item) => item.trip_id === trip?.trip_id);
  return run?.positions.map(({ model_at, position }): PlaybackPoint => ({
    second: (Date.parse(model_at) - startMs) / 1000,
    vehicle_id: trip!.vehicle_id,
    timestamp: model_at,
    longitude: position[0], latitude: position[1],
    speed_kmh: 0, course: 0,
  }));
}

export function upperBound(values: ArrayLike<number>, target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid] <= target) low = mid + 1;
    else high = mid;
  }
  return low;
}

const chronoCache = new WeakMap<SimBusTrip, { times: number[]; indices: number[] }>();
export function sampleBracket(bus: SimBusTrip, second: number, availableAt: number, usableOnly = false) {
  let index = chronoCache.get(bus);
  if (!index) {
    const indices = bus.mx.map((_, i) => i)
      .filter((i) => !(bus.flg[i] & SIM_FLAG_REPEAT))
      .sort((a, b) => bus.mx[a] - bus.mx[b]);
    index = { indices, times: indices.map((i) => bus.mx[i]) };
    chronoCache.set(bus, index);
  }
  const after = upperBound(index.times, second);
  let position = after - 1;
  const available = (i: number) => bus.rx[i] <= availableAt && !(usableOnly && (bus.flg[i] & SIM_FLAG_OUTLIER));
  while (position >= 0 && !available(index.indices[position])) position--;
  if (position < 0) return null;
  const left = index.indices[position];
  const nextPosition = usableOnly ? after : position + 1;
  for (let i = nextPosition; i < index.indices.length; i++) {
    const next = index.indices[i];
    if (bus.mx[next] - bus.mx[left] > MAX_INTERP_GAP_S) break;
    if (bus.mx[next] > bus.mx[left] && available(next)) return { left, right: next };
    if (!usableOnly) break;
  }
  return { left, right: null };
}

export function sampleSimBusPose(bus: SimBusTrip, second: number, smooth = true, availableAt = second): SimBusPose | null {
  const bracket = sampleBracket(bus, second, availableAt);
  if (!bracket) return null;
  const { left, right } = bracket;
  const pose: SimBusPose = {
    lon: bus.lon[left], lat: bus.lat[left], speedKmh: bus.spd[left],
    headingDeg: bus.hdg[left] ?? 0, accuracyM: bus.acc[left], flags: bus.flg[left],
    quality: second - bus.mx[left] >= MAX_INTERP_GAP_S ? "unknown" : "observed",
    active: second <= bus.end_s + MAX_INTERP_GAP_S,
  };
  if (!smooth || right === null || second === bus.mx[left] ||
      ((bus.flg[left] | bus.flg[right]) & SIM_FLAG_OUTLIER)) return pose;
  const t = (second - bus.mx[left]) / (bus.mx[right] - bus.mx[left]);
  const heading = bus.hdg[right] ?? pose.headingDeg;
  return {
    ...pose,
    lon: pose.lon + t * (bus.lon[right] - pose.lon),
    lat: pose.lat + t * (bus.lat[right] - pose.lat),
    speedKmh: pose.speedKmh + t * (bus.spd[right] - pose.speedKmh),
    headingDeg: (pose.headingDeg + (((heading - pose.headingDeg + 540) % 360) - 180) * t + 360) % 360,
    quality: "estimated",
  };
}

export function simBusToReport(bus: SimBusTrip, cursor: number): Report {
  const startMs = busStartMsCache.get(bus)!;
  const iso = (second: number) => new Date(startMs + second * 1000).toISOString();
  const detected: Detected[] = bus.math.deviations
    .filter((event) => event.available_s <= cursor && event.track.length > 0)
    .map((event) => ({
      kind: "deviation",
      from: iso(event.start_s), to: iso(event.end_s), distance: event.max_distance_m,
      position: event.peak?.position ?? event.track[Math.floor(event.track.length / 2)], track: event.track,
      routePartId: event.route_part_id, durationS: event.duration_s,
    }));

  let delay: Detected | undefined;
  for (let i = 0; i < upperBound(bus.rx, cursor); i++) {
    const packet = bus.packets[i];
    const { position, measured_at } = packet.observation;
    const flags = bus.flg[i];
    if (flags & SIM_FLAG_REPEAT) {
      detected.push({ kind: "delivery_repeat", from: packet.received_at, to: packet.received_at, position, distance: 0, track: [] });
      continue;
    }
    if (flags & SIM_FLAG_OUTLIER) {
      detected.push({ kind: "outlier", from: measured_at, to: measured_at, position, distance: 0, track: [position] });
    }
    if (flags & SIM_FLAG_DELAYED) {
      if (delay) delay.to = packet.received_at;
      else {
        delay = { kind: "delivery_delay", from: measured_at, to: packet.received_at, position, distance: 0, track: [] };
        detected.push(delay);
      }
    } else {
      delay = undefined;
    }
  }
  const received = simTripRows(bus).filter((row) => row.receivedSecond! <= cursor);
  for (let i = 1; i < received.length; i++) {
    const a = received[i - 1];
    const b = received[i];
    if (b.second - a.second > MAX_INTERP_GAP_S) {
      detected.push({ kind: "gps", from: a.timestamp, to: b.timestamp, position: [a.longitude, a.latitude], distance: 0, track: [] });
    }
  }
  const last = received.at(-1);
  if (last && cursor < bus.end_s && cursor - last.second > MAX_INTERP_GAP_S) {
    detected.push({ kind: "gps", from: last.timestamp, to: iso(cursor), position: [last.longitude, last.latitude], distance: 0, track: [] });
  }
  const stops = bus.math.stops.map((stop) => {
    const actual = stop.available_s <= cursor ? stop.actual_at : null;
    return {
      name: stop.name, position: stop.position, planned: stop.planned_at, actual,
      delta: actual ? Math.round((Date.parse(actual) - Date.parse(stop.planned_at)) / 1000) : null,
    };
  });
  const complete = cursor >= bus.end_s;
  return {
    stops, detected: detected.sort((a, b) => Date.parse(a.from) - Date.parse(b.from)),
    passed: complete && bus.math.verdict === "pass",
    reasons: complete ? bus.math.reasons : [`Подтверждены ${stops.filter((s) => s.actual).length} из ${stops.length} посещений.`],
    rulesRevision: bus.math.rules_revision,
    dataQuality: complete ? bus.math.data_quality : undefined,
  };
}

export function currentDeparture(bus: SimBusTrip, cursor: number, availableAt = cursor) {
  const samples = simTripRows(bus);
  let last: PlaybackPoint | undefined;
  const outside: PlaybackPoint[] = [];
  let lo = 0, hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid].second <= cursor) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo - 1; i >= 0; i--) {
    const point = samples[i];
    if (point.receivedSecond! > availableAt) continue;
    if ((last?.second ?? cursor) - point.second > MAX_INTERP_GAP_S ||
        !point.observationId || !(bus.math.outside[point.observationId] > 0)) break;
    outside.push(point);
    last = point;
  }
  const latest = outside[0];
  return latest && outside.length >= 2 && latest.second - last!.second >= 10
    ? outside.reverse() : [];
}

export function currentRouteDistance(bus: SimBusTrip, cursor: number, availableAt = cursor) {
  const rows = currentDeparture(bus, cursor, availableAt);
  const fix = rows.at(-1);
  if (!fix?.observationId) return null;
  return {
    start: rows[0],
    fix,
    meters: bus.math.outside[fix.observationId],
    plan: bus.math.outside_plan?.[fix.observationId],
  };
}

export function tripPosition(bus: SimBusTrip | undefined, cursor: number): Coordinate | undefined {
  const index = bus ? upperBound(bus.rx, cursor) - 1 : -1;
  return bus && index >= 0 ? bus.packets[index].observation.position : undefined;
}
