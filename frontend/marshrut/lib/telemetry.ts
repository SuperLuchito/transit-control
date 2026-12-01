import routesJson from "../data/routes.json" with { type: "json" };

export type Coordinate = [number, number];
export type Point = {
  vehicle_id: string;
  timestamp: string;
  latitude: number;
  longitude: number;
  speed_kmh: number;
  course: number;
};
export type EventKind =
  | "gps"
  | "deviation"
  | "traffic"
  | "outlier"
  | "late"
  | "early"
  | "stop"
  | "shortcut"
  | "breakdown"
  | "departure_offset"
  | "gps_noise"
  | "gps_bias"
  | "gps_spoof"
  | "delivery_delay"
  | "delivery_repeat"
  | "delivery_loss"
  | "gps_drift"
  | "gps_outlier"
  | "gps_loss"
  | "delivery_outage"
  | "route_deviation"
  | "stop_pass_through";
export type EventParameter = number | string | boolean | null | number[] | string[] | {
  move_s: number; stop_s: number;
};
export type ScenarioKind =
  | "traffic" | "breakdown" | "route_deviation" | "shortcut" | "stop_pass_through"
  | "departure_offset" | "gps_noise" | "gps_drift" | "gps_bias" | "gps_outlier"
  | "gps_spoof" | "gps_loss" | "delivery_delay" | "delivery_outage"
  | "delivery_repeat" | "delivery_loss";
export type ScenarioEvent = {
  id: string;
  kind: ScenarioKind;
  vehicle: number;
  second: number;
  duration: number;
  parameters: Record<string, EventParameter>;
};
export type Scenario = {
  vehicles: number;
  trips: number;
  headway_s: number;
  sample_interval_s: number;
  route: string;
  routes?: string[];
  date: string;
  start: string;
  seed: number;
  threshold: number;
  motion_profile: {
    acceleration_m_s2: number;
    deceleration_m_s2: number;
    max_speed_m_s: number;
  };
  telemetry_profile: {
    moving_interval_s?: number;
    stopped_interval_s?: number;
    default_accuracy_m: number | null;
  };
  events: ScenarioEvent[];
};
type Route = {
  id: string;
  name: string;
  shape: Coordinate[];
  alternatives: { from: number; to: number; shape: Coordinate[] }[];
};
export type Detected = {
  kind: EventKind;
  from: string;
  to: string;
  distance: number;
  position: Coordinate;
  track: Coordinate[];
  routePartId?: string;
  durationS?: number;
};
export type StopRow = {
  name: string;
  position: Coordinate;
  planned: string;
  actual: string | null;
  delta: number | null;
};
export type Report = {
  stops: StopRow[];
  detected: Detected[];
  passed: boolean;
  reasons: string[];
  rulesRevision?: string;
  dataQuality?: string;
};
export type Fleet = Record<string, PlaybackPoint[]>;
export type PlaybackPoint = Point & {
  second: number;
  receivedSecond?: number;
  repeatSecond?: number;
  observationId?: string;
  accuracyM?: number | null;
};
export const labels: Record<EventKind, string> = {
  gps: "Разрыв наблюдений",
  deviation: "Сход с маршрута",
  traffic: "Пробка",
  outlier: "Выброс координат",
  late: "Опоздание",
  early: "Опережение",
  stop: "Остановка",
  shortcut: "Сокращение маршрута",
  breakdown: "Поломка",
  departure_offset: "Сдвиг отправления",
  gps_noise: "Шум GPS",
  gps_bias: "Смещение GPS",
  gps_spoof: "Подмена GPS",
  delivery_delay: "Задержка доставки",
  delivery_repeat: "Повтор сообщения",
  delivery_loss: "Потеря сообщения",
  gps_drift: "Дрейф GPS",
  gps_outlier: "Выброс координат",
  gps_loss: "Потеря GPS",
  delivery_outage: "Обрыв связи с буфером",
  route_deviation: "Сход с маршрута",
  stop_pass_through: "Проезд остановки без стоянки",
};
export const routes = routesJson as Route[];
export const defaultScenario: Scenario = {
  vehicles: 4,
  trips: 4,
  headway_s: 20,
  sample_interval_s: 10,
  route: "mixed",
  date: "2026-11-28",
  start: "07:58",
  seed: 42,
  threshold: 150,
  motion_profile: { acceleration_m_s2: 1, deceleration_m_s2: 1, max_speed_m_s: 12 },
  telemetry_profile: { default_accuracy_m: 5 },
  events: [],
};
const fields = [
  "vehicle_id",
  "timestamp",
  "latitude",
  "longitude",
  "speed_kmh",
  "course",
] as const;
export const getRoute = (id: string) =>
  routes.find((route) => route.id === id) ?? routes[0];
export const vehicleId = (n: number) => n === 0 ? "*" : "bus-" + String(n).padStart(2, "0");
export const tripId = (n: number) => "R-" + String(11 + n).padStart(3, "0");
export const coordinate = (p: Point): Coordinate => [p.longitude, p.latitude];
const clamp = (n: number, max = 1) => Math.min(max, Math.max(0, n));
const initialTime = (s: Scenario) =>
  Date.parse(s.date + "T" + s.start + ":00+05:00");
const dateTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Yekaterinburg",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const metersEast = 111_195 * Math.cos((61.25 * Math.PI) / 180);
const metersNorth = 111_195;
export const meters = (a: Coordinate, b: Coordinate) =>
  Math.hypot((b[0] - a[0]) * metersEast, (b[1] - a[1]) * metersNorth);
export const displayTime = (value: string | number) =>
  dateTime.format(new Date(value));
export const simulationTime = (s: Scenario, second: number) =>
  displayTime(initialTime(s) + second * 1000);
export const eventVehicle = (event: ScenarioEvent) => vehicleId(event.vehicle);
const local = ([x, y]: Coordinate): Coordinate => [
  (x - 73.4) * metersEast,
  (y - 61.25) * metersNorth,
];

export function nearestPointOnRoute(point: Coordinate, shape: Coordinate[]) {
  const p = local(point);
  let nearest: { position: Coordinate; distance: number } | undefined;
  for (let i = 1; i < shape.length; i++) {
    const a = local(shape[i - 1]),
      b = local(shape[i]);
    const x = b[0] - a[0],
      y = b[1] - a[1];
    const t = clamp(
      ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1),
    );
    const distance = Math.hypot(p[0] - a[0] - x * t, p[1] - a[1] - y * t);
    if (!nearest || distance < nearest.distance) {
      const [lon, lat] = shape[i - 1];
      nearest = {
        position: [lon + (shape[i][0] - lon) * t, lat + (shape[i][1] - lat) * t],
        distance,
      };
    }
  }
  return nearest;
}
export function distanceToRoute(point: Coordinate, shape: Coordinate[]) {
  return nearestPointOnRoute(point, shape)?.distance ?? Infinity;
}
export const isActive = (event: ScenarioEvent, second: number) =>
  event.second <= second && second < event.second + event.duration;

export function observedEvent(rows: PlaybackPoint[], cursor: number, availableAt = cursor) {
  const end = rows.findIndex((p) => p.second > cursor);
  return (end === -1 ? rows : rows.slice(0, end)).filter(
    (point) => (point.receivedSecond ?? point.second) <= availableAt,
  );
}

// Изолированный скачок GPS отделяется от последовательности точек схода.
export function lastPoint(rows: PlaybackPoint[], cursor: number) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].second <= cursor) lo = mid + 1;
    else hi = mid;
  }
  while (lo > 0) {
    const row = rows[--lo];
    if ((row.receivedSecond ?? row.second) <= cursor) return row;
  }
}

export function trackSegments(
  rows: Point[],
  outliers: Set<string> = new Set(),
) {
  const result: Coordinate[][] = [];
  let current: Coordinate[] = [];
  let previous: Point | undefined;
  for (const point of rows) {
    if (outliers.has(point.timestamp)) {
      if (current.length >= 2) result.push(current);
      current = [];
      previous = undefined;
      continue;
    }
    if (
      previous &&
      Date.parse(point.timestamp) - Date.parse(previous.timestamp) > 15_000
    ) {
      if (current.length >= 2) result.push(current);
      current = [];
    }
    current.push(coordinate(point));
    previous = point;
  }
  if (current.length >= 2) result.push(current);
  return result;
}

function splitCsv(line: string) {
  const items: string[] = [];
  let cell = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else cell += c;
    } else if (c === ",") {
      items.push(cell);
      cell = "";
      closed = false;
    } else if (c === '"' && cell === "" && !closed) quoted = true;
    else if (c === '"' || (closed && c.trim()))
      throw new Error("некорректные кавычки");
    else cell += c;
  }
  if (quoted) throw new Error("незакрытая кавычка");
  return [...items, cell];
}

export function parseTelemetry(
  text: string,
  name: string,
): { fleet: Fleet; start: number; end: number; count: number } {
  const raw = text.replace(/^\uFEFF/, "").trim();
  if (!raw) throw new Error("Файл пуст.");
  let input: unknown;
  let rowOffset = 1;
  if (name.toLowerCase().endsWith(".csv")) {
    const [header, ...lines] = raw.split(/\r?\n/);
    if (
      header
        .split(",")
        .map((value) => value.trim())
        .join(",") !== fields.join(",")
    )
      throw new Error("CSV: проверьте заголовок и порядок шести столбцов.");
    rowOffset = 2;
    input = lines.flatMap((line, i) => {
      if (!line.trim()) return [];
      try {
        const values = splitCsv(line).map((value) => value.trim());
        if (values.length !== fields.length || values.some((v) => v === ""))
          throw new Error("ожидалось шесть заполненных полей");
        return [
          {
            row: i + 2,
            value: Object.fromEntries(
              fields.map((field, j) => [
                field,
                j < 2 ? values[j] : Number(values[j]),
              ]),
            ),
          },
        ];
      } catch (error) {
        throw new Error("Строка " + (i + 2) + ": " + (error as Error).message);
      }
    });
  } else {
    try {
      const parsed: unknown = JSON.parse(raw);
      input = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      throw new Error("Не удалось прочитать JSON.");
    }
  }
  if (!Array.isArray(input) || input.length === 0)
    throw new Error("В файле нет точек.");
  const numeric = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n);
  const timestamp =
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i;
  const rows = input.map((item, index) => {
    const row = rowOffset === 2 ? item.row : index + 1;
    const data: unknown = rowOffset === 2 ? item.value : item;
    const point = data as Point | null;
    function error(field: string): never {
      throw new Error("Строка " + row + ": проверьте " + field + ".");
    }
    if (!point || typeof point !== "object") return error("формат точки");
    if (
      typeof point.vehicle_id !== "string" ||
      !point.vehicle_id.trim() ||
      /[\r\n]/.test(point.vehicle_id)
    )
      return error("vehicle_id");
    if (
      typeof point.timestamp !== "string" ||
      !timestamp.test(point.timestamp) ||
      !Number.isFinite(Date.parse(point.timestamp))
    )
      return error("timestamp с часовым поясом");
    if (!numeric(point.latitude) || Math.abs(point.latitude) > 90)
      return error("latitude");
    if (!numeric(point.longitude) || Math.abs(point.longitude) > 180)
      return error("longitude");
    if (!numeric(point.speed_kmh) || point.speed_kmh < 0)
      return error("speed_kmh");
    if (
      !numeric(point.course) ||
      !Number.isInteger(point.course) ||
      point.course < 0 ||
      point.course >= 360
    )
      return error("course");
    return { point, row, time: Date.parse(point.timestamp) };
  });
  let start = Infinity,
    end = -Infinity;
  for (const { time } of rows) {
    start = Math.min(start, time);
    end = Math.max(end, time);
  }
  const fleet: Fleet = Object.create(null);
  for (const { point, row, time } of rows) {
    const id = point.vehicle_id.trim();
    const list = (fleet[id] ??= []);
    const second = (time - start) / 1000;
    if (list.length && list.at(-1)!.second >= second)
      throw new Error(
        "Строка " +
          row +
          ": точки " +
          id +
          " должны идти в порядке возрастания времени.",
      );
    list.push({
      vehicle_id: id,
      timestamp: point.timestamp,
      latitude: point.latitude,
      longitude: point.longitude,
      speed_kmh: point.speed_kmh,
      course: point.course,
      second,
    });
  }
  return { fleet, start, end, count: rows.length };
}

export function exportTelemetry(fleet: Fleet, format: "csv" | "json") {
  const points = Object.values(fleet)
    .flat()
    .sort((a, b) => a.second - b.second);
  if (format === "json")
    return JSON.stringify(
      points.map(
        ({
          vehicle_id,
          timestamp,
          latitude,
          longitude,
          speed_kmh,
          course,
        }) => ({
          vehicle_id,
          timestamp,
          latitude,
          longitude,
          speed_kmh,
          course,
        }),
      ),
      null,
      2,
    );
  const escape = (value: string) =>
    /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  return [
    fields.join(","),
    ...points.map((p) =>
      [
        escape(p.vehicle_id),
        p.timestamp,
        p.latitude,
        p.longitude,
        p.speed_kmh,
        p.course,
      ].join(","),
    ),
  ].join("\n");
}
