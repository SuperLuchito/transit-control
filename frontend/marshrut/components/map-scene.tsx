"use client";

import { demoBase } from "@/lib/demo";

import {
  LngLatBounds,
  Map as MapLibreMap,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type {
  Feature,
  FeatureCollection,
  LineString,
  Point as GeoPoint,
} from "geojson";
import { useEffect, useMemo, useRef, useState } from "react";
import { coordinate, meters, nearestPointOnRoute, trackSegments, observedEvent, type Coordinate } from "@/lib/telemetry";
import { activeSimTrips, currentRouteDistance, PRESENTATION_BUFFER_S, simTripRows } from "@/lib/sim-adapter";
import type { AtmospherePreset, SimBusTrip } from "@/lib/sim-types";
import { useSession } from "./session";
import { usePanels } from "./panels";
import {
  applyAtmosphereToMap,
  ATMOSPHERE_PALETTES,
  createMapStyle,
  maskDetailedBuildings,
} from "./map-style";
import {
  addGpsLayers, altitudeToZoom, classifySimBusTone, compileRoutePath, createDroneChaseState,
  diagnostics, extractForwardPath, followCamera, resolveBusHeadwaySpacing,
  roadTraceLines, roadTraceSpans, sampleSmoothSimBusPose, turnSignal, zoomToAltitude,
  type BusMotionCache, type CompiledRoutePath, type HeadwayAdjustableBus, type RoadTraceSpan,
} from "./map-motion";
import type { MapStop } from "./stops";
import {
  SURGUT_ORIGIN,
  ThreeSurgutLayer,
  type RenderBusState,
} from "./three-surgut-layer";

const PREFERRED_PITCH = 52;
const CLICK_HIT_RADIUS_PX = 26;

function connectLegacyChoices(plan: Coordinate[], choices: Coordinate[][]) {
  return choices.flatMap((shape) => {
    if (shape.length < 2) return [];
    const fork = plan.findIndex((point) => meters(point, shape[0]) < 0.3);
    const rejoin = plan.findIndex((point, i) => i > fork && meters(point, shape.at(-1)!) < 0.3);
    if (fork < 0 || rejoin < 0) return [];
    return [[...plan.slice(0, fork), ...shape, ...plan.slice(rejoin + 1)]];
  });
}

const widthFor = (base: number): ExpressionSpecification => [
  "interpolate",
  ["linear"],
  ["zoom"],
  11,
  base * 0.35,
  14,
  base * 0.65,
  17,
  base,
  20,
  base * 1.45,
];

const emptyCollection: FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};

const lineFeature = (
  coordinates: Coordinate[],
  kind: string,
): Feature<LineString> => ({
  type: "Feature",
  properties: { kind },
  geometry: { type: "LineString", coordinates },
});

const pointFeature = (
  coordinates: Coordinate,
  properties: Record<string, string | number>,
): Feature<GeoPoint> => ({
  type: "Feature",
  properties,
  geometry: { type: "Point", coordinates },
});

function hasWebGL2(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2"));
  } catch {
    return false;
  }
}

function addStopLayers(map: MapLibreMap) {
  map.addSource("bus-stops", { type: "geojson", data: emptyCollection });
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 56;
  const ctx = canvas.getContext("2d")!;
  ctx.beginPath();
  ctx.roundRect(3, 3, 50, 50, 14);
  ctx.fillStyle = "#245477";
  ctx.fill();
  ctx.strokeStyle = "#f2f8ff";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(15, 12, 26, 27, 6);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.fillRect(18, 37, 5, 7);
  ctx.fillRect(33, 37, 5, 7);
  ctx.fillStyle = "#245477";
  ctx.fillRect(19, 17, 18, 10);
  ctx.fillRect(19, 32, 4, 3);
  ctx.fillRect(33, 32, 4, 3);
  map.addImage("surgut-stop", ctx.getImageData(0, 0, 56, 56), { pixelRatio: 2 });
  map.addLayer({
    id: "selected-stop-ring", type: "circle", source: "bus-stops",
    filter: ["==", ["get", "selected"], 1],
    paint: { "circle-radius": 18, "circle-color": "#e2f0fd", "circle-opacity": 0.86,
      "circle-stroke-width": 1.8, "circle-stroke-color": "#3380bb" },
  });
  map.addLayer({
    id: "stop-symbols", type: "symbol", source: "bus-stops", minzoom: 13.8,
    layout: {
      "icon-image": "surgut-stop",
      "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.65, 19, 1.05],
      "icon-padding": 3,
      "symbol-sort-key": ["get", "priority"],
      "text-field": ["step", ["zoom"], ["case", ["==", ["get", "selected"], 1], ["get", "label"], ""], 15.25, ["get", "label"]],
      "text-font": ["Noto Sans Bold"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 14, 10, 19, 13],
      "text-variable-anchor": ["top", "bottom", "left", "right"],
      "text-radial-offset": 1.1,
      "text-max-width": 14,
      "text-optional": true,
    },
    paint: { "text-color": "#163450", "text-halo-color": "#f9fbff", "text-halo-width": 1.8 },
  });
}

function addOverlayLayers(map: MapLibreMap, preset: AtmospherePreset, threeLayer: ThreeSurgutLayer) {
  const palette = ATMOSPHERE_PALETTES[preset];
  map.addSource("routes", { type: "geojson", data: emptyCollection });
  map.addSource("telemetry", { type: "geojson", data: emptyCollection });
  map.addLayer(threeLayer);
  map.addLayer({
    id: "route-casing",
    type: "line",
    source: "routes",
    filter: ["in", ["get", "kind"], ["literal", ["plan", "deviation"]]],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": palette.routeCasing, "line-opacity": 0.95, "line-width": widthFor(9.2) },
  });

  const routeSpecs = [
    { kind: "traffic", color: palette.routeTraffic, width: 6.2, opacity: 0.35 },
    { kind: "plan", color: palette.routePlan, width: 5.6, opacity: 1 },
    { kind: "actual", color: palette.routeActual, width: 3.1, opacity: 1, dash: [2, 1.5] },
    { kind: "deviation", color: palette.routeDeviation, width: 6.3, opacity: 1 },
    { kind: "qa-truth", color: palette.routeQaTruth, width: 3.2, opacity: 0.9, dash: [3, 2] },
  ];
  for (const { kind, color, width, opacity, dash } of routeSpecs) {
    map.addLayer({
      id: `route-${kind}`,
      type: "line",
      source: "routes",
      filter: ["==", ["get", "kind"], kind],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": color, "line-opacity": opacity, "line-width": widthFor(width),
        ...(dash ? { "line-dasharray": dash } : {}) },
    });
  }
  for (const outline of [true, false]) {
    map.addLayer({
      id: outline ? "distance-to-plan-outline" : "distance-to-plan",
      type: "line",
      source: "routes",
      filter: ["==", ["get", "kind"], "route-distance"],
      paint: outline
        ? { "line-color": "#172033", "line-width": 7 }
        : { "line-color": "#ffe05a", "line-width": 4, "line-dasharray": [1.8, 1.25] },
    });
  }
  map.addLayer({
    id: "route-events",
    type: "circle",
    source: "telemetry",
    filter: ["==", ["get", "kind"], "event"],
    paint: { "circle-radius": 5.5, "circle-color": ["get", "color"],
      "circle-stroke-width": 2, "circle-stroke-color": "#ffffff" },
  });
  map.addLayer({
    id: "event-labels",
    type: "symbol",
    source: "telemetry",
    filter: ["!=", ["get", "label"], ""],
    layout: {
      "text-field": ["get", "label"],
      "text-font": ["Noto Sans Bold"],
      "text-size": ["case", ["==", ["get", "kind"], "route-distance"], 15, 12],
      "text-offset": [0, -0.9],
      "text-anchor": "bottom",
      "text-allow-overlap": true,
    },
    paint: { "text-color": "#ffffff", "text-halo-color": "#192439", "text-halo-width": 2.5 },
  });
  addStopLayers(map);
  addGpsLayers(map);
  map.addLayer(threeLayer.hudLayer);
}

type FrameBusEntry = RenderBusState & HeadwayAdjustableBus & { routeId: string };

export default function MapScene({
  page,
  stops,
  selectedStop,
  onStopSelect,
  onVehicleSelect,
  onMapClear,
}: {
  page: string;
  stops: MapStop[];
  selectedStop: MapStop | undefined;
  onStopSelect: (id: string) => void;
  onVehicleSelect: (id: string) => void;
  onMapClear: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const threeLayerRef = useRef<ThreeSurgutLayer | null>(null);
  const droneStateRef = useRef(createDroneChaseState());
  const busMotionCacheRef = useRef<BusMotionCache>(new Map());
  const activeBusesRef = useRef<RenderBusState[]>([]);
  const lastFocusRef = useRef<object | null>(null);
  const lastPageRef = useRef("");
  const lastAltitudeRef = useRef<number | null>(null);
  const savedCameraRef = useRef<{
    center: [number, number];
    zoom: number;
    pitch: number;
    bearing: number;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [startup, setStartup] = useState("");
  const { active: panel, preferences: { departureIndex } } = usePanels();
  const {
    run, selected, altitude, cameraMode, setCameraMode, focus, report, cursor, status,
    simBundle, cartography, atmosphere, showDevTools, setFps, defaultBusModelId, busModelOverrides,
    customBusModels, getReplaySecond, selectedSimBus, selectedRows, chosenTripId, truth,
    showGps, showPlan, routeFilter,
  } = useSession();

  const mode3d = cameraMode !== "2D";
  const following = cameraMode === "3F" && page !== "/trips";
  const diagnostic = panel === "diagnostics" || panel === "telemetry";

  const plans = useMemo(() => new Map(
    (simBundle?.routes ?? []).map((route) => [route.route_id, route.coordinates]),
  ), [simBundle]);
  const compiledRoutes = useMemo(() => {
    const result = new Map<string, CompiledRoutePath>();
    for (const [id, shape] of plans) {
      const path = compileRoutePath(shape, SURGUT_ORIGIN, true);
      if (path) result.set(id, path);
    }
    return result;
  }, [plans]);

  const alternativesByTrip = useMemo(() => {
    const result = new Map<string, CompiledRoutePath[]>();
    const compiled = new Map<string, CompiledRoutePath[]>();
    if (run.source === "import") return result;
    for (const bus of simBundle?.buses ?? []) {
      const shape = plans.get(bus.route_id);
      if (!shape) continue;
      const choices = bus.route_choices ?? connectLegacyChoices(shape, cartography?.alternatives ?? []);
      if (!choices.length) continue;
      const key = JSON.stringify(choices);
      let paths = compiled.get(key);
      if (!paths) {
        paths = choices.flatMap((line) => {
          const path = compileRoutePath(line, SURGUT_ORIGIN, true);
          return path ? [path] : [];
        });
        compiled.set(key, paths);
      }
      result.set(bus.trip_id, paths);
    }
    return result;
  }, [simBundle, cartography, plans, run.source]);

  const worldRoadContext = useMemo(() => {
    const routes = simBundle?.routes ?? [];
    const stops = new Map(routes.flatMap((route) => route.stops.map((stop) => [stop.stop_id, stop.position] as const)));
    return { routeLines: [...compiledRoutes.values()].map((route) => route.coords), stops: [...stops.values()] };
  }, [compiledRoutes, simBundle]);

  const detailBounds = cartography?.detail_bounds;
  const latest = {
    onVehicleSelect, onStopSelect, onMapClear, setCameraMode, setFps, atmosphere, mode3d, following,
    page, selected, run, simBundle, compiledRoutes, alternativesByTrip, detailBounds, getReplaySecond, showDevTools, routeFilter,
  };
  const latestRef = useRef(latest);
  useEffect(() => { latestRef.current = latest; });

  const traceCache = useMemo(() => new WeakMap<SimBusTrip, RoadTraceSpan[]>(), [compiledRoutes, alternativesByTrip]);
  const reportMap = page === "/trips" && Boolean(chosenTripId);
  const availableAt = reportMap ? Infinity : Math.floor(cursor);
  const mapCursor = run.source === "simulation" ? availableAt - PRESENTATION_BUFFER_S : availableAt;
  const { linesGeoJson, pointsGeoJson } = useMemo(() => {
    const routes: Feature[] = [];
    const points: Feature[] = [];
    const append = (kind: string, lines: Coordinate[][]) => {
      for (const line of lines) if (line.length >= 2) routes.push(lineFeature(line, kind));
    };
    const marker = (position: Coordinate, label = "", color = "#d51c30") => {
      points.push(pointFeature(position, { kind: "event", label, color }));
    };
    const showDistance = (gps: Coordinate, plan: Coordinate, label: string) => {
      if (meters(gps, plan) < 0.1) return;
      append("route-distance", [[gps, plan]]);
      marker(gps, "", "#d51c30");
      marker(plan, "", "#245ee0");
      const midpoint: Coordinate = [(gps[0] + plan[0]) / 2, (gps[1] + plan[1]) / 2];
      points.push(pointFeature(midpoint, { kind: "route-distance", label }));
    };
    const trace = (bus: SimBusTrip, from: number, to: number) => {
      if (run.source === "import") {
        const rows = observedEvent(simTripRows(bus), to, availableAt).filter((row) => row.second >= from);
        const rejected = new Set(bus.math.outlier_ids);
        return trackSegments(rows, new Set(rows.filter((row) => row.observationId && rejected.has(row.observationId))
          .map((row) => row.timestamp)));
      }
      let spans = traceCache.get(bus);
      if (!spans) {
        const primary = compiledRoutes.get(bus.route_id);
        const alternatives = alternativesByTrip.get(bus.trip_id) ?? [];
        spans = roadTraceSpans(bus, primary ? [primary, ...alternatives] : alternatives);
        traceCache.set(bus, spans);
      }
      return roadTraceLines(spans, from, to, availableAt);
    };

    const bus = selectedSimBus && (!routeFilter || routeFilter === selectedSimBus.route_id || reportMap) ? selectedSimBus : undefined;
    const compare = bus && (selected || reportMap) ? bus : undefined;
    for (const [id, shape] of plans) {
      if (showPlan && (compare ? compare.route_id === id : !routeFilter || routeFilter === id)) append("plan", [shape]);
    }
    for (const event of simBundle?.traffic ?? []) {
      if (event.start_s <= mapCursor && mapCursor < event.end_s) append("traffic", event.coordinates);
    }
    if (showGps && compare) append("actual", trace(compare, -Infinity, mapCursor));
    append("qa-truth", trackSegments(observedEvent(truth ?? [], mapCursor, availableAt)));

    const active = compare && !reportMap ? currentRouteDistance(compare, mapCursor, availableAt) : null;
    const visibleTrips = compare ? [compare] : simBundle?.buses ?? [];
    for (const trip of visibleTrips) {
      if (routeFilter && trip.route_id !== routeFilter && !reportMap) continue;
      const completed = trip.math.deviations.filter((event) => event.available_s <= availableAt && event.end_s <= mapCursor);
      for (const event of completed) append("deviation", trace(trip, event.start_s, event.end_s));
      if (trip !== compare) continue;
      const event = reportMap ? completed[departureIndex] ?? completed.at(-1) : completed.at(-1);
      if (event) {
        const start = event.start_position ?? event.track[0];
        const end = event.end_position ?? event.track.at(-1);
        if (start) marker(start, active ? "" : "Начало схода");
        if (end) marker(end, active ? "" : "Возврат", "#087a5b");
        if (!active && showPlan) {
          const shape = plans.get(trip.route_id);
          let peak = event.peak;
          if (!peak && shape) {
            let farthest = -1;
            for (const position of event.track) {
              const anchor = nearestPointOnRoute(position, shape);
              if (anchor && anchor.distance > farthest) {
                farthest = anchor.distance;
                peak = { position, plan_position: anchor.position, at_s: event.start_s };
              }
            }
          }
          if (peak) showDistance(peak.position, peak.plan_position, `Макс. ${Math.round(event.max_distance_m)} м`);
        }
      }
    }
    if (active && compare) {
      append("deviation", trace(compare, active.start.second, mapCursor));
      marker(coordinate(active.start), "Начало схода");
      if (showPlan) {
        const gps = coordinate(active.fix);
        const shape = plans.get(compare.route_id);
        const plan = active.plan ?? (shape ? nearestPointOnRoute(gps, shape)?.position : undefined);
        if (plan) showDistance(gps, plan, `${Math.round(active.meters)} м до плана`);
      }
    }

    return {
      linesGeoJson: { type: "FeatureCollection", features: routes } as FeatureCollection,
      pointsGeoJson: { type: "FeatureCollection", features: points } as FeatureCollection,
    };
  }, [plans, compiledRoutes, alternativesByTrip, traceCache, simBundle, selected, selectedSimBus,
    mapCursor, availableAt, reportMap, departureIndex, run.source, truth, showPlan, showGps, routeFilter]);

  // 1. Mount MapLibre GL JS + Three.js 3D Surgut custom layer (keyless, zero Mapbox token)
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    if (!hasWebGL2()) {
      setStartup("Для 3D-карты нужен браузер с поддержкой WebGL 2.");
      return;
    }

    setWorkerUrl(demoBase + "/maplibre-gl-worker.mjs");
    const initialPreset = latestRef.current.atmosphere;
    const initialMode3d = latestRef.current.mode3d;
    const threeLayer = new ThreeSurgutLayer();
    threeLayer.setAtmosphere(initialPreset);
    threeLayer.setMode3D(initialMode3d);
    threeLayerRef.current = threeLayer;

    const map = new MapLibreMap({
      container: el,
      style: createMapStyle(initialPreset, { show3dBuildings: initialMode3d }),
      center: SURGUT_ORIGIN,
      zoom: 16.4,
      pitch: initialMode3d ? PREFERRED_PITCH : 0,
      bearing: -15,
      minZoom: 11,
      maxZoom: 20.5,
      minPitch: 0,
      maxPitch: 75,
      attributionControl: false,
      canvasContextAttributes: {
        antialias: true,
      },
    });
    mapRef.current = map;

    try {
      map.setVerticalFieldOfView(58);
    } catch {
      /* Safe fallback */
    }

    let hasContextBuildings: boolean | undefined;
    const updateAltitudeAttr = () => {
      const center = map.getCenter();
      const st = latestRef.current;
      if (map.getLayer("citywide-buildings-3d")) {
        const inDetailedArea = st.detailBounds?.some(([w, s, e, n]) =>
          center.lng >= w - 0.0012 && center.lng <= e + 0.0012 &&
          center.lat >= s - 0.00065 && center.lat <= n + 0.00065);
        const visible = st.mode3d && (!inDetailedArea || map.getZoom() < 15.6);
        if (visible !== hasContextBuildings || map.getLayoutProperty("citywide-buildings-3d", "visibility") !== (visible ? "visible" : "none")) {
          hasContextBuildings = visible;
          map.setLayoutProperty("citywide-buildings-3d", "visibility", visible ? "visible" : "none");
        }
      }
      const alt = zoomToAltitude(map, map.getZoom(), map.getPitch(), center.lat);
      map.getContainer().dataset.cameraHeight = alt.toFixed(2);
    };

    const detachDroneOnUserInput = (event: { originalEvent?: Event }) => {
      if (!event.originalEvent) return;
      if (latestRef.current.following) {
        droneStateRef.current.initialized = false;
        latestRef.current.setCameraMode("3D");
      }
    };

    map.on("dragstart", detachDroneOnUserInput);
    map.on("rotatestart", detachDroneOnUserInput);
    map.on("pitchstart", detachDroneOnUserInput);
    map.on("wheel", detachDroneOnUserInput);
    map.on("move", updateAltitudeAttr);
    map.on("resize", updateAltitudeAttr);

    map.on("load", () => {
      addOverlayLayers(map, latestRef.current.atmosphere, threeLayer);
      updateAltitudeAttr();
      setReady(true);
      setStartup("");
    });

    map.on("error", (ev) => {
      if (!map.loaded() && ev.error) {
        console.warn("MapLibre warning:", ev.error.message || ev.error);
      }
    });

    // Screen-projected nearest active bus hit test (within CLICK_HIT_RADIUS_PX)
    const findNearestBus = (px: number, py: number): RenderBusState | null => {
      const buses = activeBusesRef.current;
      let best: RenderBusState | null = null;
      let bestDistSq = CLICK_HIT_RADIUS_PX * CLICK_HIT_RADIUS_PX;
      for (let i = 0; i < buses.length; i++) {
        const b = buses[i];
        const pt = map.project([b.lon, b.lat]);
        const dx = pt.x - px;
        const dy = pt.y - py;
        const dSq = dx * dx + dy * dy;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          best = b;
        }
      }
      return best;
    };

    map.on("click", (event) => {
      const stop = map.getLayer("stop-symbols") && map.queryRenderedFeatures(event.point, { layers: ["stop-symbols"] })[0];
      if (stop) {
        latestRef.current.onStopSelect(String(stop.properties.id));
        return;
      }
      const hit = findNearestBus(event.point.x, event.point.y);
      if (hit) {
        latestRef.current.onVehicleSelect(hit.id);
      } else {
        latestRef.current.onMapClear();
      }
    });

    map.on("mousemove", (event) => {
      const hit = findNearestBus(event.point.x, event.point.y) ||
        (map.getLayer("stop-symbols") && map.queryRenderedFeatures(event.point, { layers: ["stop-symbols"] }).length > 0);
      map.getCanvas().style.cursor = hit ? "pointer" : "";
    });

    return () => {
      setReady(false);
      map.remove();
      mapRef.current = null;
      threeLayerRef.current = null;
    };
  }, []);

  // 2. Instant zero-flicker atmosphere & 2D/3D mode sync
  useEffect(() => {
    const map = mapRef.current;
    const layer = threeLayerRef.current;
    if (!map || !layer || !ready) return;
    applyAtmosphereToMap(map, atmosphere, mode3d);
    layer.setAtmosphere(atmosphere);
    layer.setMode3D(mode3d);
    map.fire("move");
  }, [ready, atmosphere, mode3d]);

  // 3. Feed Surgut buildings, realistic roads & markings, and greenery into Three.js layer
  useEffect(() => {
    const layer = threeLayerRef.current;
    if (!layer || !ready) return;
    if (cartography && mapRef.current) {
      maskDetailedBuildings(mapRef.current, cartography.detail_bounds ?? []);
      mapRef.current.fire("move");
    }
    layer.setWorldContext(
      cartography,
      worldRoadContext.routeLines,
      worldRoadContext.stops,
    );
  }, [ready, cartography, worldRoadContext]);

  // 4. Instant hot-swap of global + per-bus 3D bus models & custom Blender .glb uploads
  useEffect(() => {
    const layer = threeLayerRef.current;
    if (!layer || !ready) return;
    layer.setBusModels({
      defaultModelId: defaultBusModelId,
      overrides: busModelOverrides,
      customModels: customBusModels,
    });
  }, [ready, defaultBusModelId, busModelOverrides, customBusModels]);

  // Use the same layers for plan and observations in both camera modes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const routeSrc = map.getSource("routes") as GeoJSONSource | undefined;
    const telemetrySrc = map.getSource("telemetry") as GeoJSONSource | undefined;
    routeSrc?.setData(linesGeoJson);
    telemetrySrc?.setData(pointsGeoJson);
  }, [ready, linesGeoJson, pointsGeoJson]);

  useEffect(() => {
    if (!ready) return;
    const src = mapRef.current?.getSource("bus-stops") as GeoJSONSource | undefined;
    const route = page === "/trips" ? selectedSimBus?.route_id : routeFilter;
    src?.setData({
      type: "FeatureCollection",
      features: stops.filter((stop) => !route || stop.routes.some(({ routeId }) => routeId === route))
        .map((stop, i) => pointFeature(stop.position, {
          id: stop.id, label: stop.name, selected: stop === selectedStop ? 1 : 0, priority: stop === selectedStop ? 0 : i + 1,
        })),
    });
  }, [ready, stops, selectedStop, routeFilter, page, selectedSimBus?.route_id]);

  useEffect(() => {
    if (!ready) return;
    const src = mapRef.current?.getSource("diagnostics") as GeoJSONSource | undefined;
    src?.setData(showGps && (diagnostic || showDevTools)
      ? diagnostics(selectedRows ?? [], undefined, cursor, status.last,
        new Set(report.detected.filter((event) => event.kind === "outlier").map((event) => event.from)),
        [])
      : emptyCollection);
  }, [ready, showGps, showDevTools, diagnostic, selectedRows, cursor, status.last, report.detected]);

  // 7. Camera mode (2D / 3D / 3F), focus jumps, altitude buttons, and page padding
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const changingPage = page !== lastPageRef.current;
    const newFocus = Boolean(focus && focus !== lastFocusRef.current);
    const altitudeChanged =
      lastAltitudeRef.current !== null && altitude !== lastAltitudeRef.current;

    if (following) {
      if (!savedCameraRef.current) {
        const c = map.getCenter();
        savedCameraRef.current = {
          center: [c.lng, c.lat],
          zoom: map.getZoom(),
          pitch: map.getPitch(),
          bearing: map.getBearing(),
        };
        map.setPadding({ left: 0, right: 0, top: 0, bottom: 0 });
      }
      droneStateRef.current.initialized = false;
      lastPageRef.current = page;
      lastFocusRef.current = focus;
      lastAltitudeRef.current = altitude;
      return;
    }

    // Leaving 3F drone chase mode: restore smooth elevated overview
    if (savedCameraRef.current) {
      const saved = savedCameraRef.current;
      savedCameraRef.current = null;
      droneStateRef.current.initialized = false;
      if (!changingPage && !newFocus) {
        map.easeTo({
          pitch: mode3d ? PREFERRED_PITCH : 0,
          zoom: Math.min(saved.zoom, 17.2),
          duration: 420,
        });
        lastFocusRef.current = focus;
        lastAltitudeRef.current = altitude;
        return;
      }
    }

    if (changingPage) {
      const viewport = map.getContainer().clientWidth;
      const left =
        viewport >= 850
          ? page === "/trips"
            ? Math.min(620, viewport * 0.45)
            : page === "/simulator"
              ? 305
              : 0
          : 0;
      map.setPadding({ left, right: 0, top: 0, bottom: 0 });
    }

    const targetPitch = mode3d ? PREFERRED_PITCH : 0;
    const currentCenter = map.getCenter();
    const targetCenter: Coordinate = newFocus
      ? focus!.position
      : [currentCenter.lng, currentCenter.lat];

    if (newFocus && focus?.extent?.length) {
      const bounds = new LngLatBounds();
      for (const point of focus.extent) bounds.extend(point);
      const { clientWidth, clientHeight } = map.getContainer();
      const side = Math.min(84, clientWidth * 0.12);
      map.fitBounds(bounds, {
        bearing: map.getBearing(), pitch: targetPitch, maxZoom: 17.5, duration: 360,
        padding: { top: Math.min(150, clientHeight * 0.22), bottom: Math.min(228, clientHeight * 0.31), left: side, right: side },
      });
    } else if (newFocus) {
      const targetZoom = Math.max(
        15.6,
        Math.min(
          17.6,
          altitudeToZoom(map, altitude, targetPitch, targetCenter[1]),
        ),
      );
      map.easeTo({
        center: targetCenter,
        zoom: targetZoom,
        pitch: targetPitch,
        duration: 520,
      });
    } else if (altitudeChanged) {
      const targetZoom = altitudeToZoom(
        map,
        altitude,
        targetPitch,
        targetCenter[1],
      );
      map.easeTo({
        zoom: targetZoom,
        pitch: targetPitch,
        duration: 260,
      });
    } else {
      map.easeTo({
        pitch: targetPitch,
        duration: 360,
      });
    }

    lastPageRef.current = page;
    lastFocusRef.current = focus;
    lastAltitudeRef.current = altitude;
  }, [ready, altitude, mode3d, following, focus, page]);

  useEffect(() => {
    if (!ready) return;
    let rafId = 0;
    let lastFrameMs = performance.now();
    let fpsFrames = 0;
    let fpsSince = lastFrameMs;
    let previousTime = -Infinity;
    let previousBundle = latestRef.current.simBundle;
    let previousSelection = "";
    let previousPage = "";
    let previousMode = "";
    let previousFilter = "";
    let previousDiagnostics = false;
    let settleUntil = 0;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const map = mapRef.current;
      const layer = threeLayerRef.current;
      if (!map || !layer) return;
      const st = latestRef.current;
      const dt = Math.min(0.1, Math.max(0.001, (now - lastFrameMs) / 1000));
      lastFrameMs = now;
      const t = st.getReplaySecond(now);
      const delta = t - previousTime;
      const mode = st.following ? "3F" : st.mode3d ? "3D" : "2D";
      const runChanged = previousBundle !== st.simBundle;
      const changed = runChanged || st.page !== previousPage || mode !== previousMode ||
        st.selected !== previousSelection || st.routeFilter !== previousFilter || st.showDevTools !== previousDiagnostics;
      const seek = runChanged || delta < 0 || delta > 8 || !Number.isFinite(delta);
      if (seek) {
        busMotionCacheRef.current.clear();
        droneStateRef.current.initialized = false;
      }
      if (st.following && st.selected !== previousSelection) droneStateRef.current.initialized = false;
      if (changed || delta !== 0) settleUntil = now + 650;
      if (!changed && delta === 0 && !(st.following && now < settleUntil)) return;
      previousTime = t;
      previousBundle = st.simBundle;
      previousSelection = st.selected;
      previousPage = st.page;
      previousMode = mode;
      previousFilter = st.routeFilter;
      previousDiagnostics = st.showDevTools;

      const frameBuses: FrameBusEntry[] = [];
      let selectedEntry: FrameBusEntry | undefined;
      const bundle = st.simBundle;
      if (bundle && st.page !== "/trips") {
        const drawingTime = st.run.source === "import" ? t : t - PRESENTATION_BUFFER_S;
        const startMs = st.run.start!;
        for (const bus of activeSimTrips(bundle, drawingTime).values()) {
          const pose = sampleSmoothSimBusPose(bus, drawingTime, t, st.compiledRoutes.get(bus.route_id),
            st.run.source === "import" ? 0 : undefined, st.alternativesByTrip.get(bus.trip_id), st.run.source === "simulation");
          if (!pose) continue;
          const tone = classifySimBusTone(bus, pose, drawingTime, t, startMs);
          const selected = bus.vehicle_id === st.selected;
          const distance = selected && tone === "deviation" ? currentRouteDistance(bus, drawingTime, t)?.meters : undefined;
          frameBuses.push({ ...pose, id: bus.vehicle_id, routeId: bus.route_id, routeLabel: bus.route_label,
            selected, tone, offRouteMeters: distance === undefined ? undefined : Math.round(distance),
            indicator: turnSignal(pose, drawingTime), tripId: bus.trip_id, departure: bus.start_s });
        }
      }

      resolveBusHeadwaySpacing(frameBuses, seek ? 0 : delta, busMotionCacheRef.current);
      const visible = frameBuses.filter((bus) => !st.routeFilter || st.routeFilter === bus.routeId);
      selectedEntry = visible.find((bus) => bus.selected);
      activeBusesRef.current = visible;
      layer.setBuses(visible);
      const path = selectedEntry?.routePath;
      const ribbon = selectedEntry && path && selectedEntry.routeS !== null
        ? extractForwardPath(path, selectedEntry.routeS + 6.2, 45, 2.25, selectedEntry.laneOffset)
        : [];
      layer.setForwardRibbon(ribbon, selectedEntry?.tone ?? "on_time");

      if (st.following && selectedEntry) followCamera(map, selectedEntry, droneStateRef.current, dt);
      map.redraw();

      if (st.showDevTools && container.current) {
        fpsFrames++;
        if (now - fpsSince >= 700) {
          st.setFps(Math.round(1000 * fpsFrames / (now - fpsSince)));
          fpsFrames = 0;
          fpsSince = now;
        }
        container.current.dataset.frame = JSON.stringify({
          time: t, visible: visible.length, candidates: frameBuses.length, ribbon: ribbon.length, hud: layer.visibleHudCount,
          selected: selectedEntry?.id, tone: selectedEntry?.tone, braking: selectedEntry?.braking, indicator: selectedEntry?.indicator,
          model: selectedEntry && layer.modelIdFor(selectedEntry.id),
          position: selectedEntry && [selectedEntry.lon, selectedEntry.lat, selectedEntry.headingDeg],
          camera: st.following ? [map.getCenter().lng, map.getCenter().lat, map.getBearing()] : null,
        });
      } else if (container.current?.dataset.frame !== undefined) {
        delete container.current.dataset.frame;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [ready]);

  return (
    <>
      <div
        className="map-canvas"
        ref={container}
        data-atmosphere={atmosphere}
        data-engine="maplibre-three"
        aria-label="Интерактивная 3D-карта Сургута"
      />
      {ready && (
        <div className="map-credit">
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OSM</a>
          <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a>
          <a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">OpenMapTiles</a>
        </div>
      )}
      {(startup || !ready) && (
        <div className="glass map-status" role="status">
          {startup || "Загружается 3D-карта Сургута…"}
        </div>
      )}
    </>
  );
}
