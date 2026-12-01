import { activeSimTrips, currentRouteDistance, MAX_INTERP_GAP_S, sampleBracket } from "./sim-adapter.ts";
import type { SimBundle, SimBusTrip, SimMathStop } from "./sim-types.ts";
import { coordinate, type Coordinate } from "./telemetry.ts";

type BaseReading = { bus: SimBusTrip; position: Coordinate; value: number };
type DetourReading = BaseReading & {
  kind: "detour";
  plan?: Coordinate;
  since: number;
  measuredAt: string;
};
type DelayReading = BaseReading & { kind: "delay"; stop: SimMathStop; actualAt: string };
export type PlanFactReading = DetourReading | DelayReading;

export function planFactSnapshot(bundle: SimBundle, second: number, availableAt: number) {
  const start = Date.parse(bundle.meta.start_at);
  const now = start + second * 1000;
  const detours: DetourReading[] = [];
  const delays: DelayReading[] = [];
  let inService = 0;
  let withoutGps = 0;
  let withoutStop = 0;

  for (const bus of activeSimTrips(bundle, second).values()) {
    if (second < bus.start_s || second >= bus.end_s) continue;
    inService++;
    const index = sampleBracket(bus, second, availableAt, true)?.left;
    if (index === undefined || second - bus.mx[index] > MAX_INTERP_GAP_S) withoutGps++;
    else {
      const departure = currentRouteDistance(bus, second, availableAt);
      if (departure) detours.push({
        bus, kind: "detour", position: coordinate(departure.fix), plan: departure.plan,
        measuredAt: departure.fix.timestamp, since: start + departure.start.second * 1000, value: departure.meters,
      });
    }

    // Compare the newest measured visit that has reached the analysis at this point in the replay.
    let latest: SimMathStop | undefined;
    let visitedAt = -Infinity;
    for (const stop of bus.math.stops) {
      if (stop.status !== "visited" || !stop.actual_at || stop.available_s > availableAt) continue;
      const actual = Date.parse(stop.actual_at);
      if (actual <= now && actual >= visitedAt) {
        latest = stop;
        visitedAt = actual;
      }
    }
    if (!latest) withoutStop++;
    else {
      const value = Math.round((visitedAt - Date.parse(latest.planned_at)) / 1000);
      if (value > 0) delays.push({
        bus, kind: "delay", position: latest.position, value, stop: latest, actualAt: latest.actual_at!,
      });
    }
  }

  detours.sort((a, b) => b.value - a.value || a.bus.vehicle_id.localeCompare(b.bus.vehicle_id));
  delays.sort((a, b) => b.value - a.value || a.bus.vehicle_id.localeCompare(b.bus.vehicle_id));
  return { detours, delays, now, inService, withoutGps, withoutStop };
}
