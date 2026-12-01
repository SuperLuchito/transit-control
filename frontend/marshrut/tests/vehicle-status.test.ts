import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { normalizeBusModelRoot } from "../lib/bus-models.ts";
import {
  compileRoutePath, distanceAtTime, extractForwardPath, resolveBusHeadwaySpacing, sampleRouteAtArcLength,
  roadTraceLines, roadTraceSpans, sampleSmoothSimBusPose, smoothDamp, turnSignal, type BusMotionCache, type HeadwayAdjustableBus,
} from "../components/map-motion.ts";
import type { SimBusTrip } from "../lib/sim-types.ts";
import { SIM_FLAG_OUTLIER } from "../lib/sim-adapter.ts";
import { meters, nearestPointOnRoute, type Coordinate } from "../lib/telemetry.ts";
import { classifyStatus } from "../lib/vehicle-status.ts";

const path = compileRoutePath([[73.400, 61.25], [73.402, 61.25], [73.402, 61.251]])!;

test("поворот сохраняет плавность курса кадр за кадром", () => {
  let last = sampleRouteAtArcLength(path, 0, 4.35);
  for (let s = 0.1; s <= path.totalLength; s += 0.1) {
    const next = sampleRouteAtArcLength(path, s, 4.35);
    assert.ok(Math.abs((next.headingDeg - last.headingDeg + 540) % 360 - 180) < 3);
    assert.ok(Math.hypot(next.x - last.x, next.z - last.z) < 0.3);
    last = next;
  }
});

test("лента на внутренней стороне поворота сохраняет 45 метров по полосе", () => {
  const points = extractForwardPath(path, 84, 45, 2.25, 4.35);
  const length = points.slice(1).reduce((sum, next, i) => sum + meters(points[i], next), 0);
  assert.ok(Math.abs(length - 45) < 0.02);
});

test("автобус не перескакивает при переходе с плана на объезд", () => {
  const main = compileRoutePath([[73.40, 61.25], [73.41, 61.25]])!;
  const alternate = compileRoutePath([[73.401, 61.25], [73.401, 61.252]])!;
  const bus = {
    mx: [0, 7, 14], rx: [0, 7, 14], lon: [73.4005, 73.401, 73.401],
    lat: [61.25, 61.25, 61.2505], spd: [25, 25, 25], hdg: [90, 90, 0],
    outside: [], flg: [0, 0, 0], end_s: 40,
  } as unknown as SimBusTrip;
  const sample = (time: number) => sampleSmoothSimBusPose(bus, time, 20, main, 4.35, [alternate])!;
  const before = sample(6.999), after = sample(7.001);
  assert.ok(meters([before.lon, before.lat], [after.lon, after.lat]) < 0.05);
});

test("после разрыва GPS модель остаётся на последней пригодной доставленной точке", () => {
  const bus = {
    mx: [0, 5, 55], rx: [0, 5, 62], lon: [73.4001, 73.415, 73.4014],
    lat: [61.25, 61.26, 61.25], spd: [25, 25, 25], hdg: [90, 90, 90],
    outside: [], flg: [0, SIM_FLAG_OUTLIER, 0], end_s: 85,
  } as unknown as SimBusTrip;
  const first = sampleSmoothSimBusPose(bus, 0, 0, path)!;
  const held = sampleSmoothSimBusPose(bus, 55, 60, path)!;
  assert.equal(held.quality, "stale");
  assert.equal(held.speedKmh, 0);
  assert.deepEqual([held.lon, held.lat], [first.lon, first.lat]);
  const recovered = sampleSmoothSimBusPose(bus, 55, 62, path)!;
  assert.equal(recovered.quality, "estimated");
  assert.ok(meters([held.lon, held.lat], [recovered.lon, recovered.lat]) > 20);
});

test("два рейса в начале общей полосы сохраняют свои позиции при невозможном интервале", () => {
  const make = (id: string, departure: number): HeadwayAdjustableBus => ({
    id, ...sampleRouteAtArcLength(path, 0, 4.35), speedKmh: 0,
    routePath: path, routeS: 0, laneOffset: 4.35, tripId: id, departure,
  });
  const buses = [make("first", 0), make("second", 1)];
  const position = { lon: buses[1].lon, lat: buses[1].lat };
  resolveBusHeadwaySpacing(buses, 0, new Map());
  assert.equal(buses[1].routeS, 0);
  assert.deepEqual({ lon: buses[1].lon, lat: buses[1].lat }, position);
  assert.equal("hidden" in buses[1], false);
});

test("кузов сохраняет положение при дрожании GPS на стоянке", () => {
  const bus = {
    mx: [0, 7, 14], rx: [0, 7, 14], lon: [73.4005, 73.40058, 73.40046], lat: [61.25, 61.25, 61.25],
    spd: [0, 0, 0], hdg: [null, null, null], outside: [], flg: [0, 0, 0], end_s: 40,
  } as unknown as SimBusTrip;
  const first = sampleSmoothSimBusPose(bus, 0, 20, path, undefined, [], true)!;
  for (const second of [3, 7, 10, 14]) {
    const current = sampleSmoothSimBusPose(bus, second, 20, path, undefined, [], true)!;
    assert.equal(current.routeS, first.routeS);
    assert.equal(current.headingDeg, first.headingDeg);
  }
});

test("короткий разворот проходит по дороге, если скорость подтверждает длину участка", () => {
  const curved = compileRoutePath([[73.400, 61.25], [73.40126, 61.25], [73.40126, 61.25012], [73.400, 61.25012]], undefined, true)!;
  const bus = {
    mx: [0, 10], rx: [0, 10], lon: [73.40042, 73.40042], lat: [61.25, 61.25012],
    spd: [36, 36], hdg: [90, 270], outside: [], flg: [0, 0], end_s: 30,
  } as unknown as SimBusTrip;
  const middle = sampleSmoothSimBusPose(bus, 5, 15, curved, undefined, [], true)!;
  assert.equal(middle.quality, "estimated");
  assert.ok(middle.lon > 73.4011);
  assert.ok(roadTraceSpans(bus, [curved])[0].coordinates.length > 4);
});

test("поправка полосы непрерывна на почти встречных участках", () => {
  const fold = compileRoutePath([[73.400, 61.25], [73.402, 61.25], [73.400, 61.25]], undefined, true)!;
  const bend = fold.totalLength / 2;
  const before = sampleRouteAtArcLength(fold, bend - 0.02, 2.15);
  const after = sampleRouteAtArcLength(fold, bend + 0.02, 2.15);
  assert.ok(meters([before.lon, before.lat], [after.lon, after.lat]) < 0.08);
});

test("плотная очередь сохраняет непрерывную отрисовку при независимых GPS-треках", () => {
  const memory: BusMotionCache = new Map();
  const previous = new Map<string, number>();
  for (let frame = 0; frame <= 7 * 60; frame++) {
    const t = frame / 60;
    const queue: HeadwayAdjustableBus[] = Array.from({ length: 9 }, (_, i) => {
      const s = i === 0 ? 30 + Math.max(0, t - 3) * 8 : 30 - i * 3 + t * 10;
      return { ...sampleRouteAtArcLength(path, s, 2.15), id: `bus-${i}`, routeS: s, routePath: path,
        laneOffset: 2.15, speedKmh: 36, tripId: `trip-${i}`, departure: i };
    });
    resolveBusHeadwaySpacing(queue, 1 / 60, memory);
    for (const bus of queue) {
      const last = previous.get(bus.id) ?? bus.routeS!;
      assert.ok(bus.routeS! >= last && bus.routeS! - last <= 0.25);
      previous.set(bus.id, bus.routeS!);
    }
  }
});

test("смена траектории на общей полосе сохраняет позицию в очереди", () => {
  const alternative = compileRoutePath([[73.3995, 61.25], [73.402, 61.25], [73.402, 61.251]])!;
  const memory: BusMotionCache = new Map();
  const make = (id: string, routePath: typeof path, s: number): HeadwayAdjustableBus => ({
    ...sampleRouteAtArcLength(routePath, s, 2.15), id, routePath, routeS: s, laneOffset: 2.15,
    speedKmh: 20, tripId: id, departure: 0,
  });
  const rear = make("rear", path, 59);
  resolveBusHeadwaySpacing([make("lead", path, 63), rear], 0, memory);
  const next = make("rear", alternative, 59.1 + meters([73.3995, 61.25], [73.400, 61.25]));
  resolveBusHeadwaySpacing([next], 1 / 60, memory);
  assert.ok(meters([rear.lon, rear.lat], [next.lon, next.lat]) < 0.2);
});

test("кузов и линия проходят через одну развилку по дороге между разреженными GPS-точками", () => {
  const main = compileRoutePath([[73.4, 61.25], [73.404, 61.25]], undefined, true)!;
  const detour: Coordinate[] = [[73.4, 61.25], [73.40125, 61.25], [73.40125, 61.252]];
  const branch = compileRoutePath(detour, undefined, true)!;
  const bus = {
    mx: [0, 10, 20, 50], rx: [0, 10, 20, 50],
    lon: [73.4003, 73.40124, 73.40125, 73.40125], lat: [61.25, 61.25, 61.2505, 61.251],
    spd: [22, 16, 22, 18], hdg: [90, 90, 0, 0], outside: [], flg: [0, 0, 0, 0], end_s: 50,
  } as unknown as SimBusTrip;
  const pose = (time: number) => sampleSmoothSimBusPose(bus, time, time + 20, main, undefined, [branch], true)!;
  const before = pose(9.999), after = pose(10.001);
  assert.equal(before.routePath, branch);
  assert.equal(after.routePath, branch);
  assert.ok(meters([before.lon, before.lat], [after.lon, after.lat]) < 0.05);
  assert.ok(Math.abs(before.headingDeg - after.headingDeg) < 1);
  const lines = roadTraceLines(roadTraceSpans(bus, [main, branch]), 0, 50, 60);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length > 4);
  assert.ok(lines[0].every((point) => nearestPointOnRoute(point, detour)!.distance < 4));
});

test("интегратор пути сохраняет скорости на концах и строго двигается вперёд", () => {
  const dt = 0.00001;
  const at = (t: number) => distanceAtTime(90, 10, 4, 12, t);
  assert.ok(Math.abs(at(dt) / dt - 4) < 0.001);
  assert.ok(Math.abs((at(10) - at(10 - dt)) / dt - 12) < 0.001);
  for (let t = dt; t <= 10; t += 0.05) assert.ok(at(t) >= at(t - dt));
});

test("расстояние в очереди не требует сдавать назад при сближении и отпускании", () => {
  const memory: BusMotionCache = new Map();
  const make = (id: string, s: number, departure: number): HeadwayAdjustableBus => ({
    id, ...sampleRouteAtArcLength(path, s, 4.35), speedKmh: 30,
    routePath: path, routeS: s, laneOffset: 4.35, tripId: id, departure,
  });
  let former = -1;
  for (let t = 0; t <= 6; t += 1 / 60) {
    const leader = make("first", 40 + Math.max(0, t - 2) * 8, 0);
    const rear = make("rear", 21 + 7 * t, 1);
    resolveBusHeadwaySpacing([leader, rear], 1 / 60, memory);
    assert.ok(rear.routeS! >= former);
    assert.ok(leader.routeS! - rear.routeS! >= 17.4999);
    former = rear.routeS!;
  }
});

test("критическое демпфирование подходит к цели без перерегулирования", () => {
  const state = { value: 0, velocity: 0 };
  let last = 0;
  for (let i = 0; i < 180; i++) {
    const next = smoothDamp(state, 90, 0.4, 1 / 60);
    assert.ok(next >= last && next <= 90);
    last = next;
  }
  assert.ok(last > 89.99);
});

test("пропуск GPS не получает статус опоздания", () => {
  assert.equal(classifyStatus("Нет GPS", null, 123).tone, "neutral");
});

test("GLB: длинная ось, знак носа и посадка нормализуются к +X и y = 0", () => {
  const root = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.55, 3.15, 12), new THREE.MeshBasicMaterial());
  body.position.set(5, 6, 9);
  root.add(body);
  const headlamp = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.12), body.material);
  headlamp.name = "front headlamp";
  headlamp.position.set(5, 5, 3.1);
  root.add(headlamp);
  const box = new THREE.Box3().setFromObject(normalizeBusModelRoot(root).children[0], true);
  assert.ok(Math.abs(box.min.y) < 1e-8);
  assert.ok(Math.abs(box.max.x - box.min.x - 12) < 1e-8);
  assert.ok(headlamp.getWorldPosition(new THREE.Vector3()).x > 5);
});

test("перед поворотом указатель мигает в правильную сторону", () => {
  const s = 96;
  const pose = { ...sampleRouteAtArcLength(path, s, 4.35), speedKmh: 24, routePath: path,
    routeS: s, laneOffset: 4.35, quality: "estimated" as const, outside: false, braking: false };
  assert.equal(turnSignal(pose, 20), -1);
  assert.equal(turnSignal(pose, 20.55), 0);
});
