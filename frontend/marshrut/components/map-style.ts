import type { FilterSpecification } from "maplibre-gl";
import type {
  Map as MapLibreMap,
  SkySpecification,
  StyleSpecification,
} from "maplibre-gl";
import type { AtmospherePreset } from "@/lib/sim-types";

export const OPENFREEMAP_SOURCE_URL = "https://tiles.openfreemap.org/planet";
export const OPENFREEMAP_GLYPHS_URL =
  "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

export type AtmospherePalette = {
  background: string;
  landcoverGrass: string;
  landcoverWood: string;
  landuseResidential: string;
  landuseCommercial: string;
  park: string;
  water: string;
  waterway: string;
  aeroway: string;
  roadCasingMinor: string;
  roadCasingMajor: string;
  roadCasingTrunk: string;
  roadMinor: string;
  roadSecondary: string;
  roadPrimary: string;
  roadTrunk: string;
  roadCenterline: string;
  roadCenterlineOpacity: number;
  rail: string;
  buildingFill: string;
  buildingExtrusionBase: string;
  buildingExtrusionTop: string;
  buildingExtrusionOpacity: number;
  labelRoad: string;
  labelRoadHalo: string;
  labelPlace: string;
  labelPlaceHalo: string;
  labelWater: string;
  labelWaterHalo: string;
  routeCasing: string;
  routePlan: string;
  routeActual: string;
  routeDeviation: string;
  routeTraffic: string;
  routeQaTruth: string;
  stopFill: string;
  stopStroke: string;
  sky: SkySpecification;
};

export const ATMOSPHERE_PALETTES: Record<AtmospherePreset, AtmospherePalette> =
  {
    day: {
      background: "#e7ebe2",
      landcoverGrass: "#b9dba8",
      landcoverWood: "#a2ce90",
      landuseResidential: "#e2e6dc",
      landuseCommercial: "#e5e2d8",
      park: "#b3d8a0",
      water: "#9ccfe0",
      waterway: "#88c2d6",
      aeroway: "#dbe0d8",
      roadCasingMinor: "#c3cad1",
      roadCasingMajor: "#d0d6dd",
      roadCasingTrunk: "#d6dce3",
      roadMinor: "#747470",
      roadSecondary: "#656663",
      roadPrimary: "#60615e",
      roadTrunk: "#565958",
      roadCenterline: "#f1f5f9",
      roadCenterlineOpacity: 0.82,
      rail: "#9aa3ad",
      buildingFill: "#d6d1c8",
      buildingExtrusionBase: "#d4cfc5",
      buildingExtrusionTop: "#ece8df",
      buildingExtrusionOpacity: 1,
      labelRoad: "#23303d",
      labelRoadHalo: "rgba(255, 255, 255, 0.94)",
      labelPlace: "#1f2e3a",
      labelPlaceHalo: "rgba(255, 255, 255, 0.95)",
      labelWater: "#316a7d",
      labelWaterHalo: "rgba(236, 248, 252, 0.9)",
      routeCasing: "#ffffff",
      routePlan: "#1454d4",
      routeActual: "#007966",
      routeDeviation: "#d01b32",
      routeTraffic: "#ea580c",
      routeQaTruth: "#15803d",
      stopFill: "#ffffff",
      stopStroke: "#386caa",
      sky: {
        "sky-color": "#8ec0e0",
        "horizon-color": "#e6f2fb",
        "fog-color": "#e6eef2",
        "sky-horizon-blend": 0.72,
        "horizon-fog-blend": 0.85,
        "fog-ground-blend": 0.44,
      },
    },
    dusk: {
      background: "#1c232d",
      landcoverGrass: "#263d30",
      landcoverWood: "#1e3428",
      landuseResidential: "#222a35",
      landuseCommercial: "#262d38",
      park: "#243b2e",
      water: "#162b3d",
      waterway: "#1c364c",
      aeroway: "#242c37",
      roadCasingMinor: "#4e5866",
      roadCasingMajor: "#5a6676",
      roadCasingTrunk: "#657284",
      roadMinor: "#38404c",
      roadSecondary: "#303742",
      roadPrimary: "#2b323d",
      roadTrunk: "#262d37",
      roadCenterline: "#cfd8e3",
      roadCenterlineOpacity: 0.64,
      rail: "#485466",
      buildingFill: "#28313f",
      buildingExtrusionBase: "#293240",
      buildingExtrusionTop: "#3c485b",
      buildingExtrusionOpacity: 1,
      labelRoad: "#c3cfde",
      labelRoadHalo: "rgba(18, 24, 34, 0.92)",
      labelPlace: "#e2eaf3",
      labelPlaceHalo: "rgba(15, 20, 29, 0.94)",
      labelWater: "#6a96ba",
      labelWaterHalo: "rgba(14, 24, 38, 0.9)",
      routeCasing: "#141b24",
      routePlan: "#68a5ff",
      routeActual: "#42d8ba",
      routeDeviation: "#ff6673",
      routeTraffic: "#ea580c",
      routeQaTruth: "#16a34a",
      stopFill: "#1f2733",
      stopStroke: "#3b82f6",
      sky: {
        "sky-color": "#1c2744",
        "horizon-color": "#c9855c",
        "fog-color": "#2f3448",
        "sky-horizon-blend": 0.65,
        "horizon-fog-blend": 0.82,
        "fog-ground-blend": 0.5,
      },
    },
    night: {
      background: "#11161e",
      landcoverGrass: "#172920",
      landcoverWood: "#13221a",
      landuseResidential: "#161c26",
      landuseCommercial: "#19202b",
      park: "#16281f",
      water: "#0d1b2a",
      waterway: "#122438",
      aeroway: "#171e29",
      roadCasingMinor: "#394250",
      roadCasingMajor: "#434e5e",
      roadCasingTrunk: "#4d596b",
      roadMinor: "#282f3a",
      roadSecondary: "#232933",
      roadPrimary: "#1f252f",
      roadTrunk: "#1b212a",
      roadCenterline: "#9aa8ba",
      roadCenterlineOpacity: 0.52,
      rail: "#333d4d",
      buildingFill: "#1a222e",
      buildingExtrusionBase: "#19202b",
      buildingExtrusionTop: "#283344",
      buildingExtrusionOpacity: 1,
      labelRoad: "#9db0c7",
      labelRoadHalo: "rgba(10, 14, 20, 0.95)",
      labelPlace: "#d2dfee",
      labelPlaceHalo: "rgba(9, 13, 19, 0.95)",
      labelWater: "#5680a6",
      labelWaterHalo: "rgba(8, 15, 25, 0.92)",
      routeCasing: "#0c1118",
      routePlan: "#68a5ff",
      routeActual: "#42d8ba",
      routeDeviation: "#ff6673",
      routeTraffic: "#ea580c",
      routeQaTruth: "#16a34a",
      stopFill: "#171f2b",
      stopStroke: "#3b82f6",
      sky: {
        "sky-color": "#09101f",
        "horizon-color": "#1a2940",
        "fog-color": "#121a28",
        "sky-horizon-blend": 0.56,
        "horizon-fog-blend": 0.84,
        "fog-ground-blend": 0.56,
      },
    },
  };

export function getSkyForPreset(preset: AtmospherePreset): SkySpecification {
  return ATMOSPHERE_PALETTES[preset].sky;
}

export function createMapStyle(
  preset: AtmospherePreset,
  options?: { show3dBuildings?: boolean },
): StyleSpecification {
  const p = ATMOSPHERE_PALETTES[preset];
  const show3d = options?.show3dBuildings ?? true;

  return {
    version: 8,
    name: `Surgut Marshrut (${preset})`,
    glyphs: OPENFREEMAP_GLYPHS_URL,
    sky: p.sky,
    sources: {
      openmaptiles: {
        type: "vector",
        url: OPENFREEMAP_SOURCE_URL,
      },
    },
    layers: [
      {
        id: "background",
        type: "background",
        paint: {
          "background-color": p.background,
        },
      },
      {
        id: "landuse-residential",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["residential", "neighbourhood", "suburb"]],
        ],
        paint: {
          "fill-color": p.landuseResidential,
          "fill-opacity": 0.82,
        },
      },
      {
        id: "landuse-commercial",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: [
          "in",
          ["get", "class"],
          [
            "literal",
            ["commercial", "industrial", "retail", "hospital", "school"],
          ],
        ],
        paint: {
          "fill-color": p.landuseCommercial,
          "fill-opacity": 0.74,
        },
      },
      {
        id: "landcover-grass",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: ["==", ["get", "class"], "grass"],
        paint: {
          "fill-color": p.landcoverGrass,
          "fill-opacity": 0.88,
        },
      },
      {
        id: "landcover-wood",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: ["==", ["get", "class"], "wood"],
        paint: {
          "fill-color": p.landcoverWood,
          "fill-opacity": 0.9,
        },
      },
      {
        id: "park",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "park",
        paint: {
          "fill-color": p.park,
          "fill-opacity": 0.9,
        },
      },
      {
        id: "water",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "water",
        paint: {
          "fill-color": p.water,
        },
      },
      {
        id: "waterway",
        type: "line",
        source: "openmaptiles",
        "source-layer": "waterway",
        paint: {
          "line-color": p.waterway,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 16, 4.2],
        },
      },
      {
        id: "aeroway-fill",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "aeroway",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: {
          "fill-color": p.aeroway,
          "fill-opacity": 0.85,
        },
      },
      {
        id: "building-footprint",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 12,
        paint: {
          "fill-color": p.buildingFill,
          "fill-opacity": 1,
        },
      },
      // Sidewalk & curb casings
      {
        id: "road-casing-minor",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        minzoom: 12,
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["minor", "service", "track"]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": p.roadCasingMinor,
          "line-width": [
            "interpolate",
            ["exponential", 1.5],
            ["zoom"],
            12,
            2.2,
            15,
            7.2,
            18,
            17.5,
          ],
        },
      },
      {
        id: "road-casing-major",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["secondary", "tertiary", "primary"]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": p.roadCasingMajor,
          "line-width": [
            "interpolate",
            ["exponential", 1.5],
            ["zoom"],
            10,
            2.4,
            14,
            10.2,
            18,
            30,
          ],
        },
      },
      {
        id: "road-casing-trunk",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["trunk", "motorway"]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": p.roadCasingTrunk,
          "line-width": [
            "interpolate",
            ["exponential", 1.5],
            ["zoom"],
            9,
            2.8,
            14,
            12.4,
            18,
            35,
          ],
        },
      },
      // Rail & asphalt carriageways
      {
        id: "road-rail",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["==", ["get", "class"], "rail"],
        paint: {
          "line-color": p.rail,
          "line-width": 1.3,
          "line-dasharray": [4, 4],
        },
      },
      {
        id: "road-minor",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        minzoom: 12,
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["minor", "service", "track"]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": p.roadMinor,
          "line-width": [
            "interpolate",
            ["exponential", 1.5],
            ["zoom"],
            12,
            1.3,
            15,
            5.2,
            18,
            14,
          ],
        },
      },
      {
        id: "road-secondary",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["secondary", "tertiary"]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": p.roadSecondary,
          "line-width": [
            "interpolate",
            ["exponential", 1.5],
            ["zoom"],
            10,
            1.4,
            14,
            7.4,
            18,
            24.5,
          ],
        },
      },
      {
        id: "road-primary",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["==", ["get", "class"], "primary"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": p.roadPrimary,
          "line-width": [
            "interpolate",
            ["exponential", 1.5],
            ["zoom"],
            10,
            1.7,
            14,
            8.4,
            18,
            26.5,
          ],
        },
      },
      {
        id: "road-trunk",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["trunk", "motorway"]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": p.roadTrunk,
          "line-width": [
            "interpolate",
            ["exponential", 1.5],
            ["zoom"],
            9,
            1.8,
            14,
            9.6,
            18,
            30.5,
          ],
        },
      },
      // Realistic dashed white lane centerlines on arterial streets
      {
        id: "road-centerline",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        minzoom: 14,
        filter: [
          "in",
          ["get", "class"],
          [
            "literal",
            ["primary", "secondary", "tertiary", "trunk", "motorway"],
          ],
        ],
        paint: {
          "line-color": p.roadCenterline,
          "line-opacity": p.roadCenterlineOpacity,
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            14,
            0.7,
            16,
            1.15,
            18,
            1.8,
          ],
          "line-dasharray": [5, 4],
        },
      },
      // Citywide volume beyond the detailed OSM neighborhoods.
      {
        id: "citywide-buildings-3d",
        type: "fill-extrusion",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 13.5,
        layout: {
          visibility: show3d ? "visible" : "none",
        },
        paint: {
          "fill-extrusion-color": [
            "interpolate",
            ["linear"],
            ["coalesce", ["get", "render_height"], 12],
            0,
            p.buildingExtrusionBase,
            35,
            p.buildingExtrusionTop,
          ],
          // Scale-in at the same zoom as the volumetric layer.
          "fill-extrusion-height": [
            "interpolate",
            ["linear"],
            ["zoom"],
            13.5,
            0,
            14.3,
            ["coalesce", ["get", "render_height"], 10],
          ],
          "fill-extrusion-base": [
            "coalesce",
            ["get", "render_min_height"],
            0,
          ],
          "fill-extrusion-opacity": p.buildingExtrusionOpacity,
          "fill-extrusion-vertical-gradient": true,
        },
      },
      // Labels (Cyrillic supported via Noto Sans from OpenFreeMap)
      {
        id: "water-label",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "water_name",
        minzoom: 11,
        layout: {
          "text-field": ["coalesce", ["get", "name:ru"], ["get", "name"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": 12,
          "text-letter-spacing": 0.12,
        },
        paint: {
          "text-color": p.labelWater,
          "text-halo-color": p.labelWaterHalo,
          "text-halo-width": 1.6,
        },
      },
      {
        id: "road-label",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "transportation_name",
        minzoom: 13,
        layout: {
          "symbol-placement": "line",
          "text-field": ["coalesce", ["get", "name:ru"], ["get", "name"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 13],
          "text-max-angle": 30,
          "symbol-spacing": 320,
        },
        paint: {
          "text-color": p.labelRoad,
          "text-halo-color": p.labelRoadHalo,
          "text-halo-width": 1.8,
        },
      },
      {
        id: "place-label",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "place",
        minzoom: 10,
        maxzoom: 16,
        filter: [
          "in",
          ["get", "class"],
          ["literal", ["city", "town", "suburb", "neighbourhood", "quarter"]],
        ],
        layout: {
          "text-field": ["coalesce", ["get", "name:ru"], ["get", "name"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": [
            "match",
            ["get", "class"],
            "city",
            17,
            "suburb",
            13,
            11.5,
          ],
          "text-transform": "uppercase",
          "text-letter-spacing": 0.08,
        },
        paint: {
          "text-color": p.labelPlace,
          "text-halo-color": p.labelPlaceHalo,
          "text-halo-width": 2,
          "text-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            14,
            0.9,
            16,
            0.35,
          ],
        },
      },
    ],
  };
}

/**
 * Updates all basemap + telemetry layer colors and sky in-place with zero tile reload
 * or custom-layer teardown when switching between Day / Dusk / Night.
 */
export function applyAtmosphereToMap(
  map: MapLibreMap,
  preset: AtmospherePreset,
  show3dBuildings: boolean,
) {
  const p = ATMOSPHERE_PALETTES[preset];

  const setPaint = (
    layerId: string,
    prop: Parameters<MapLibreMap["setPaintProperty"]>[1],
    value: Parameters<MapLibreMap["setPaintProperty"]>[2],
  ) => {
    if (map.getLayer(layerId)) {
      map.setPaintProperty(layerId, prop, value);
    }
  };

  setPaint("background", "background-color", p.background);
  setPaint("landuse-residential", "fill-color", p.landuseResidential);
  setPaint("landuse-commercial", "fill-color", p.landuseCommercial);
  setPaint("landcover-grass", "fill-color", p.landcoverGrass);
  setPaint("landcover-wood", "fill-color", p.landcoverWood);
  setPaint("park", "fill-color", p.park);
  setPaint("water", "fill-color", p.water);
  setPaint("waterway", "line-color", p.waterway);
  setPaint("aeroway-fill", "fill-color", p.aeroway);
  setPaint("building-footprint", "fill-color", p.buildingFill);
  setPaint("road-casing-minor", "line-color", p.roadCasingMinor);
  setPaint("road-casing-major", "line-color", p.roadCasingMajor);
  setPaint("road-casing-trunk", "line-color", p.roadCasingTrunk);
  setPaint("road-rail", "line-color", p.rail);
  setPaint("road-minor", "line-color", p.roadMinor);
  setPaint("road-secondary", "line-color", p.roadSecondary);
  setPaint("road-primary", "line-color", p.roadPrimary);
  setPaint("road-trunk", "line-color", p.roadTrunk);
  setPaint("road-centerline", "line-color", p.roadCenterline);
  setPaint("road-centerline", "line-opacity", p.roadCenterlineOpacity);

  setPaint("citywide-buildings-3d", "fill-extrusion-color", [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "render_height"], 12],
    0,
    p.buildingExtrusionBase,
    35,
    p.buildingExtrusionTop,
  ]);
  setPaint(
    "citywide-buildings-3d",
    "fill-extrusion-opacity",
    p.buildingExtrusionOpacity,
  );
  if (map.getLayer("citywide-buildings-3d")) {
    map.setLayoutProperty(
      "citywide-buildings-3d",
      "visibility",
      show3dBuildings ? "visible" : "none",
    );
  }

  setPaint("water-label", "text-color", p.labelWater);
  setPaint("water-label", "text-halo-color", p.labelWaterHalo);
  setPaint("road-label", "text-color", p.labelRoad);
  setPaint("road-label", "text-halo-color", p.labelRoadHalo);
  setPaint("place-label", "text-color", p.labelPlace);
  setPaint("place-label", "text-halo-color", p.labelPlaceHalo);

  // Sync overlay route layers if already attached
  setPaint("route-casing", "line-color", p.routeCasing);
  setPaint("route-plan", "line-color", p.routePlan);
  setPaint("route-actual", "line-color", p.routeActual);
  setPaint("route-deviation", "line-color", p.routeDeviation);
  setPaint("route-traffic", "line-color", p.routeTraffic);
  setPaint("route-qa-truth", "line-color", p.routeQaTruth);
  setPaint("route-stops", "circle-color", p.stopFill);
  setPaint("route-stops", "circle-stroke-color", p.stopStroke);

  try {
    map.setSky(p.sky);
  } catch {
    /* Older contexts without sky support fail safely */
  }
}

export function maskDetailedBuildings(map: MapLibreMap, bounds: [number, number, number, number][]) {
  if (!bounds.length || !map.getLayer("citywide-buildings-3d")) return;
  const inside = bounds.map(([w, s, e, n]) => ["within", {
    type: "Polygon",
    coordinates: [[[w - 0.0003, s - 0.00015], [e + 0.0003, s - 0.00015],
      [e + 0.0003, n + 0.00015], [w - 0.0003, n + 0.00015], [w - 0.0003, s - 0.00015]]],
  }]);
  map.setFilter("citywide-buildings-3d", ["!", ["any", ...inside]] as FilterSpecification);
}
