import type { Coordinate, Scenario } from "./telemetry.ts";

export type AtmospherePreset = "day" | "dusk" | "night";
export type SimDatasetId = "surgut-showcase" | "surgut-100" | "local";

export type Observation = {
  observation_id: string;
  vehicle_id: string;
  trip_id: string;
  measured_at: string;
  position: Coordinate;
  speed_kmh: number | null;
  heading_deg: number | null;
  accuracy_m: number | null;
};

export type Delivery = { received_at: string; observation: Observation };

export type SimStop = {
  stop_id: string;
  name: string;
  position: Coordinate;
};

export type SimCatalog = {
  engine: string;
  max_vehicles: number;
  max_trips: number;
  default_routes: string[];
  routes: {
    route_id: string;
    number: string;
    label: string;
    next_route_id: string;
    stops: Pick<SimStop, "stop_id" | "name">[];
  }[];
  alternatives: { id: string; label: string; route_id: string }[];
  roads: string[];
};

export type SimRouteGeometry = {
  route_id: string;
  label: string;
  color: string;
  coordinates: Coordinate[];
  stops: SimStop[];
};

export type SimMathDeviation = {
  event_id?: string;
  start_s: number;
  end_s: number;
  available_s: number;
  duration_s?: number;
  max_distance_m: number;
  route_part_id?: string;
  start_position?: Coordinate | null;
  end_position?: Coordinate | null;
  peak?: { position: Coordinate; plan_position: Coordinate; at_s: number };
  track: Coordinate[];
};

export type SimMathStop = SimStop & {
  planned_at: string;
  actual_at: string | null;
  available_s: number;
  schedule_status: string;
  status: "visited" | "missed" | "unknown";
};

type SimMath = {
  mode: "computed";
  verdict: "pass" | "fail";
  stop_coverage: number;
  rules_revision: string;
  data_quality: string;
  reasons: string[];
  deviations: SimMathDeviation[];
  stops: SimMathStop[];
  outlier_ids: string[];
  outside: Record<string, number>;
  outside_plan?: Record<string, Coordinate>;
  gaps: { start_at: string; end_at: string; quality: string; reason: string }[];
};

type SimTrip = {
  vehicle_id: string;
  trip_id: string;
  route_id: string;
  route_label: string;
  start_s: number;
  end_s: number;
  math: SimMath;
  route_choices?: Coordinate[][];
};

export type SimBusTrip = SimTrip & {
  rx: number[];
  mx: number[];
  lon: number[];
  lat: number[];
  spd: number[];
  hdg: (number | null)[];
  acc: (number | null)[];
  flg: number[];
  outside: number[];
  packets: Delivery[];
};

export type SimRun = {
  schema: "marshrut-sim-v2";
  mode: "computed";
  id: SimDatasetId | "import";
  run_id: string;
  meta: {
    vehicles: number;
    trips: number;
    deliveries: number;
    start_at: string;
    duration_s: number;
    peak_at_s: number;
    first_event_s: number;
    sample_interval_s: number;
    seed: number;
    threshold_m: number;
    inputs: Record<string, string>;
  };
  center: Coordinate;
  routes: SimRouteGeometry[];
  traffic: { coordinates: Coordinate[][]; vehicle_id: string; start_s: number; end_s: number }[];
  trips: SimTrip[];
  deliveries: Delivery[];
  settings: Scenario | null;
};

export type SimBundle = SimRun & { buses: SimBusTrip[] };

export type SimTruth = {
  run_id: string;
  ground_truth: {
    trip_id: string;
    positions: { model_at: string; position: Coordinate }[];
    executed_events: { kind: string; start_at: string; end_at: string }[];
  }[];
};

export type SimCartography = {
  revision: string;
  center: Coordinate;
  roads: Coordinate[][];
  street_roads?: Coordinate[][];
  alternatives?: Coordinate[][];
  paths?: Coordinate[][];
  detail_bounds?: [number, number, number, number][];
  trees?: Coordinate[];
  signals?: Coordinate[];
  crossings?: Coordinate[];
  buildings: { height_m: number; outline: Coordinate[] }[];
};
