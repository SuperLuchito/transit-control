import assert from "node:assert/strict";
import { test } from "node:test";
import {
  exportTelemetry,
  nearestPointOnRoute,
  parseTelemetry,
  trackSegments,
} from "../lib/telemetry.ts";

const data = [0, 10, 40, 50].map((second) => ({
  vehicle_id: "V01",
  timestamp: new Date(Date.parse("2026-11-28T00:00:00Z") + second * 1000).toISOString(),
  latitude: 61.25,
  longitude: 73.4 + second * 0.00001,
  speed_kmh: 20,
  course: 90,
}));
const { fleet } = parseTelemetry(JSON.stringify(data), "track.json");
test("отрезок расстояния заканчивается в ближайшей точке планового маршрута", () => {
  const nearest = nearestPointOnRoute([73.401, 61.251], [[73.4, 61.25], [73.402, 61.25]]);
  assert.deepEqual(nearest?.position, [73.401, 61.25]);
  assert.ok(Math.abs(nearest!.distance - 111.195) < 0.001);
  assert.equal(nearestPointOnRoute([73.401, 61.251], []), undefined);
});

test("линия GPS прерывается на разрыве больше 15 секунд", () => {
  assert.equal(trackSegments(fleet.V01).length, 2);
});

test("CSV/JSON round trip сохраняет шесть полей и порядок потока", () => {
  for (const format of ["csv", "json"] as const) {
    const imported = parseTelemetry(
      exportTelemetry(fleet, format),
      "track." + format,
    );
    assert.deepEqual(Object.keys(imported.fleet), Object.keys(fleet));
    assert.deepEqual(imported.fleet.V01, fleet.V01);
  }
});

test("импорт принимает только корректные точки и объясняет ошибку строки", () => {
  const point = {
    vehicle_id: "V01",
    timestamp: "2025-09-19T01:53:08Z",
    latitude: 61.036896,
    longitude: 76.09333,
    speed_kmh: 2,
    course: 112,
  };
  assert.equal(parseTelemetry(JSON.stringify(point), "track.json").count, 1);
  assert.throws(
    () =>
      parseTelemetry(JSON.stringify({ ...point, course: 360 }), "track.json"),
    /Строка 1.*course/,
  );
  assert.throws(
    () => parseTelemetry(JSON.stringify([point, point]), "track.json"),
    /Строка 2.*возрастания/,
  );
});
