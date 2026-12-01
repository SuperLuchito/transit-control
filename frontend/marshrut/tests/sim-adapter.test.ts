import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeSimTrips, hydrateRun, sampleSimBusPose, simBundleToSessionData, simBusToReport,
  SIM_FLAG_REPEAT, simTripRows,
} from "../lib/sim-adapter.ts";
import { replaySecond, resumeSecond } from "../lib/replay-clock.ts";
import { planFactSnapshot } from "../lib/plan-fact.ts";
import type { Delivery, SimRun } from "../lib/sim-types.ts";

const epoch = Date.parse("2026-11-28T02:58:00Z");
const at = (s: number) => new Date(epoch + s * 1000).toISOString();
const trip = {
  vehicle_id: "bus-01", trip_id: "t1", route_id: "r1", route_label: "№ 10",
  start_s: 0, end_s: 70,
  math: {
    mode: "computed" as const, verdict: "pass" as const, stop_coverage: 1,
    reasons: ["MATH"], rules_revision: "baseline-all-stops-1", data_quality: "partial",
    deviations: [{
      start_s: 10, end_s: 40, available_s: 63, max_distance_m: 182,
      track: [[73.401, 61.25], [73.402, 61.25]] as [number, number][],
    }],
    stops: [{
      stop_id: "s", name: "Остановка", position: [73.4, 61.25] as [number, number],
      planned_at: at(10), actual_at: at(10), available_s: 28,
      status: "visited" as const, schedule_status: "on_time",
    }],
    outlier_ids: [], gaps: [], outside: {},
  },
};
function packet(id: string, index: number, mx: number, rx: number): Delivery {
  return {
    received_at: at(rx),
    observation: {
      observation_id: id, vehicle_id: "bus-01", trip_id: "t1", measured_at: at(mx),
      position: [73.4 + index * 0.001, 61.25], accuracy_m: index ? 5 : null,
      heading_deg: index ? 90 : null, speed_kmh: 20,
    },
  };
}
const source: SimRun = {
  schema: "marshrut-sim-v2", mode: "computed", id: "surgut-showcase", run_id: "test",
  meta: {
    vehicles: 1, trips: 2, deliveries: 6, start_at: at(0), duration_s: 140,
    peak_at_s: 50, first_event_s: 15, sample_interval_s: 10, seed: 42,
    threshold_m: 150, inputs: {},
  },
  center: [73.4, 61.25], routes: [], traffic: [], settings: null,
  trips: [trip, { ...trip, trip_id: "t2", route_id: "return", start_s: 80, end_s: 140 }],
  deliveries: [packet("a", 0, 0, 0), packet("b", 1, 10, 10), packet("b", 1, 10, 22),
    packet("c", 2, 20, 28), packet("d", 3, 60, 62),
    { ...packet("e", 4, 80, 80), observation: { ...packet("e", 4, 80, 80).observation, trip_id: "t2" } }],
};
const bundle = hydrateRun(source);
const [bus] = bundle.buses;

test("пакеты сохраняют идентификатор повтора, исходные координаты и времена", () => {
  assert.equal(bus.packets.length, 5);
  assert.equal(simTripRows(bus).length, 4);
  assert.ok(bus.flg[2] & SIM_FLAG_REPEAT);
  assert.equal(bus.packets[2].observation.observation_id, "b");
  assert.equal(bus.packets[2].received_at, at(22));
  assert.equal(simTripRows(bus)[1].repeatSecond, 22);
  assert.deepEqual(bundle.deliveries, source.deliveries);
  assert.ok(!("truth" in simBundleToSessionData(bundle)));
});

test("отрисовка использует только доставленные измерения и ограничивает интерполяцию", () => {
  assert.equal(sampleSimBusPose(bus, 5)?.lon, bus.lon[0]);
  assert.equal(sampleSimBusPose(bus, 5, true, 10)?.quality, "estimated");
  assert.equal(sampleSimBusPose(bus, 16, true, 27)?.lon, bus.lon[1]);
  assert.equal(sampleSimBusPose(bus, 16, true, 28)?.quality, "estimated");
  assert.equal(sampleSimBusPose(bus, 40, true, 62)?.quality, "unknown");
  assert.equal(sampleSimBusPose(bus, 0)?.accuracyM, null);
});

test("остановки и сходы появляются после доставки нужных доказательств", () => {
  assert.equal(simBusToReport(bus, 27).stops[0].actual, null);
  assert.equal(simBusToReport(bus, 28).stops[0].actual, at(10));
  assert.ok(!simBusToReport(bus, 62).detected.some((e) => e.kind === "deviation"));
  assert.ok(simBusToReport(bus, 63).detected.some((e) => e.kind === "deviation"));
  assert.equal(simBusToReport(bus, 70).passed, true);
});

test("маршрут выбирается по рейсу на шкале, повтор пакета не открывает рейс заново", () => {
  assert.equal(activeSimTrips(bundle, 79).get("bus-01")?.trip_id, "t1");
  assert.equal(activeSimTrips(bundle, 80).get("bus-01")?.route_id, "return");
});

test("план-факт сравнивает только активные рейсы и доставленные результаты на время карты", () => {
  const delayed = { ...trip.math.stops[0], actual_at: at(20), available_s: 28 };
  const onTime = { ...trip.math.stops[0], planned_at: at(27), actual_at: at(27), available_s: 37 };
  const run = hydrateRun({ ...source, trips: [{ ...trip, math: {
    ...trip.math, outside: { b: 170, c: 210 }, stops: [delayed, onTime],
  } }] });
  assert.deepEqual(planFactSnapshot(run, 20, 27).detours, []);
  assert.deepEqual(planFactSnapshot(run, 20, 27).delays, []);
  assert.deepEqual(planFactSnapshot(run, 19, 28).delays, []);
  const simultaneous = planFactSnapshot(run, 20, 28);
  assert.equal(simultaneous.detours[0].value, 210);
  assert.equal(simultaneous.delays[0].value, 10);
  assert.equal(simultaneous.delays[0].stop.schedule_status, "on_time");
  assert.deepEqual(planFactSnapshot(run, 27, 37).delays, []);
  assert.equal(planFactSnapshot(run, 45, 55).withoutGps, 1);
  assert.equal(planFactSnapshot(run, 71, 80).inService, 0);
});

test("часы воспроизведения монотонны, F5 сохраняет паузу и продолжает активный снимок", () => {
  const clock = { second: 100, at: 3000, limit: 500, rate: 2, playing: true };
  assert.equal(replaySecond(clock, 3016), 100.032);
  assert.equal(replaySecond(clock, 3250), 100.5);
  assert.equal(resumeSecond(100, false, 2, 3000, 9000, 500), 100);
  assert.equal(resumeSecond(100, true, 2, 3000, 9000, 500), 112);
});
