"use client";

import { isDemo } from "@/lib/demo";

import Link from "next/link";
import { FileDown, Pencil, Pause, Play, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  displayTime, eventVehicle, exportTelemetry, labels, simulationTime,
  type Scenario, type ScenarioEvent, type ScenarioKind,
} from "@/lib/telemetry";
import { download } from "@/lib/download";
import { PRESENTATION_BUFFER_S } from "@/lib/sim-adapter";
import type { SimCatalog } from "@/lib/sim-types";
import { Dialog } from "./dialogs";
import { useSession } from "./session";
import { MapPanel, PanelRail, usePanels } from "./panels";
import { GpsDetails, ScenarioEventsPanel, VehiclePanel } from "./vehicle-panels";

const rates = [1, 2, 4, 10, 30, 60];
type Field = [name: string, label: string, initial?: number, min?: number, max?: number];
const eventFields: Record<ScenarioKind, Field[]> = {
  traffic: [["speed_factor", "Доля исходной скорости", 0.35, 0.01, 0.99]],
  breakdown: [],
  route_deviation: [],
  shortcut: [],
  stop_pass_through: [],
  departure_offset: [["seconds", "Сдвиг отправления, с", 120]],
  gps_noise: [["sigma_m", "Разброс σ, м", 12, 0], ["reported_accuracy_m", "Точность в сообщении, м", undefined, 0]],
  gps_drift: [["sigma_m", "Разброс σ, м", 6, 0], ["tau_s", "Время корреляции, с", 30, 0.01], ["reported_accuracy_m", "Точность в сообщении, м", undefined, 0]],
  gps_bias: [["east_m", "Смещение на восток, м", 18], ["north_m", "Смещение на север, м", 0]],
  gps_outlier: [["east_m", "Смещение на восток, м", 120], ["north_m", "Смещение на север, м", 90],
    ["speed_kmh", "Подмена скорости, км/ч", undefined, 0], ["heading_deg", "Подмена курса, °", undefined, 0, 359.99]],
  gps_spoof: [["speed_kmh", "Подмена скорости, км/ч", undefined, 0], ["heading_deg", "Подмена курса, °", undefined, 0, 359.99]],
  gps_loss: [],
  delivery_delay: [["seconds", "Задержка, с", 30, 0]],
  delivery_outage: [["flush_step_s", "Интервал выгрузки буфера, с", 1, 0]],
  delivery_repeat: [["seconds", "Задержка повтора, с", 12, 0]],
  delivery_loss: [],
};

function defaultEventParams(kind: ScenarioKind): ScenarioEvent["parameters"] {
  const params: ScenarioEvent["parameters"] = {};
  for (const [name, , initial] of eventFields[kind]) {
    if (initial !== undefined) params[name] = initial;
  }
  if (kind === "route_deviation") params.alternative = "museum";
  if (kind === "shortcut") params.alternative = "gazprom";
  if (kind === "gps_spoof") params.position = [73.44, 61.25];
  if (kind === "stop_pass_through") params.stop_index = 1;
  return params;
}

function selectedStarts(draft: Scenario, catalog: SimCatalog) {
  if (draft.routes) return draft.routes;
  if (draft.route === "route-10") return ["surgut-10-forward"];
  if (draft.route === "route-2") return ["surgut-demo-loop"];
  return catalog.default_routes.slice(0, Math.max(1, draft.vehicles));
}

function vehicleTurns(catalog: SimCatalog, scenario: Scenario, vehicle: number) {
  const starts = selectedStarts(scenario, catalog);
  const first = catalog.routes.find((route) => route.route_id === starts[(vehicle - 1) % starts.length]);
  if (!first || vehicle < 1 || scenario.vehicles < 1 || vehicle > scenario.vehicles) return [];
  const next = catalog.routes.find((route) => route.route_id === first.next_route_id) ?? first;
  const turns = Math.floor((scenario.trips - vehicle) / scenario.vehicles) + 1;
  return Array.from({ length: Math.min(catalog.max_trips, turns) }, (_, i) => ({ route: i % 2 ? next : first, index: i + 1 }));
}

function NumberField({
  label, value, min, max, step = "any", onChange, optional = false,
}: {
  label: string; value: number | undefined | null; min?: number; max?: number;
  step?: number | "any"; optional?: boolean; onChange: (value: number | undefined) => void;
}) {
  return (
    <label className="dialog-field">
      <span>{label}</span>
      <input
        type="number" min={min} max={max} step={step} value={value ?? ""}
        required={!optional}
        onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.valueAsNumber)}
      />
    </label>
  );
}

export function Simulator() {
  const {
    draft, setDraft, run, simBundle, setDatasetId, start, transport, setTransport, togglePlayback, duration,
    cameraMode, selected, eventId, setEventId, playbackRate, setPlaybackRate, simLoading, simError, setSelected, setFocus, cancelRun,
  } = useSession();
  const { active: panel, open, close } = usePanels();
  const [editing, setEditing] = useState<ScenarioEvent | null>(null);
  const [runningSince, setRunningSince] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (runningSince === null) return;
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - runningSince) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [runningSince]);
  const [catalog, setCatalog] = useState<SimCatalog | null>(null);
  const [catalogError, setCatalogError] = useState("");
  useEffect(() => {
    if (isDemo) return;
    const request = new AbortController();
    fetch("/api/sim/catalog", { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Каталог маршрутов SIM недоступен.");
        setCatalog(await response.json());
      })
      .catch((error) => { if (!request.signal.aborted) setCatalogError(error.message); });
    return () => request.abort();
  }, []);
  const starts = catalog ? selectedStarts(draft, catalog) : [];
  const active = run.source === "simulation" && Boolean(simBundle);
  const scenario = active ? run.scenario : draft;
  const time = active ? transport.seconds : 0;
  const timing = (second: number) => active && run.start !== undefined
    ? displayTime(run.start + second * 1000) : simulationTime(scenario, second);
  function update<K extends keyof Scenario>(key: K, value: Scenario[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }
  async function launch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setElapsed(0);
    setRunningSince(Date.now());
    const ok = await start();
    setRunningSince(null);
    if (!ok) return;
    if (cameraMode === "3F") close();
    else open("playback");
  }
  function numeric(
    key: "vehicles" | "trips" | "headway_s" | "sample_interval_s" | "seed" | "threshold",
    label: string, min: number, max: number, step?: number,
  ) {
    return <NumberField label={label} value={draft[key]} min={min} max={max} step={step}
      onChange={(value) => update(key, value ?? 0)} />;
  }
  function changeRoute(id: string, checked: boolean) {
    const enabled = new Set(starts);
    if (checked) enabled.add(id);
    else enabled.delete(id);
    const routes = catalog!.routes.map((route) => route.route_id).filter((route) => enabled.has(route));
    const vehicles = Math.max(routes.length, draft.vehicles);
    setDraft((previous) => ({ ...previous, routes, vehicles, trips: Math.max(vehicles, previous.trips) }));
  }
  function selectEvent(event: ScenarioEvent) {
    setEventId(event.id);
    if (event.vehicle > 0) setSelected(eventVehicle(event));
    const observation = simBundle?.buses.find((trip) =>
      trip.vehicle_id === eventVehicle(event) && trip.start_s <= event.second && trip.end_s >= event.second);
    const packet = observation?.packets.find((_, i) => observation.rx[i] >= event.second);
    if (packet) setFocus({ position: packet.observation.position });
    open("scenario-events");
  }
  const playback = (
    <div className="transport">
      <button className="primary transport-play" disabled={!active}
        aria-label={transport.playing ? "Пауза" : "Воспроизвести"} onClick={togglePlayback}>
        {transport.playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
      </button>
      <div className="transport-time">
        <b>{timing(Math.floor(time))}</b>
        <small>{transport.playing ? "Воспроизведение" : active ? "Пауза" : "Готов к запуску"}</small>
      </div>
      <div className="timeline">
        <input aria-label="Положение на шкале времени" type="range" disabled={!active}
          min={0} max={duration} value={Math.floor(time)}
          onChange={(event) => setTransport({ seconds: event.target.valueAsNumber, playing: false })} />
        <div className="timeline-marks">
          {active && scenario.events.filter((e) => (e.vehicle === 0 || eventVehicle(e) === selected) && e.second <= duration)
            .map((event) => (
              <button type="button" key={event.id} className={eventId === event.id ? "active" : undefined}
                style={{ left: (event.second / Math.max(1, duration)) * 100 + "%" }}
                aria-label={labels[event.kind] + " " + timing(event.second)}
                onClick={() => selectEvent(event)} />
            ))}
        </div>
        <div className="range-labels"><span>{timing(0).slice(0, 5)}</span><span>{timing(duration).slice(0, 5)}</span></div>
      </div>
      <select aria-label="Скорость воспроизведения" value={playbackRate}
        onChange={(event) => setPlaybackRate(Number(event.target.value))}>
        {[...new Set([...rates, playbackRate])].sort((a, b) => a - b).map((rate) => <option key={rate} value={rate}>×{rate}</option>)}
      </select>
      <button className="secondary" disabled={!active} onClick={() => setTransport({ seconds: 0, playing: false })}>Сброс</button>
    </div>
  );
  return (
    <>
      <PanelRail ids={cameraMode === "3F"
        ? ["simulator", "scenario-events", "stops", "diagnostics", "legend"]
        : ["simulator", "playback", "stops", "diagnostics", "legend"]} playing={transport.playing} />
      <MapPanel id="simulator" footer={isDemo ? null : <>
        {simError && <p className="error" role="alert">{simError}</p>}
        <button className="primary full" form="sim-run-form" type="submit" disabled={simLoading || !catalog || starts.length === 0}>
          {simLoading ? "Выполняется расчёт SIM…" : simBundle?.id === "local" ? "Пересчитать симуляцию" : "Запустить симуляцию"}
        </button>
        {runningSince !== null && simLoading && <div className="sim-run-status">
          <small role="status">Прошло {elapsed} с</small>
          <button type="button" className="text-button" onClick={cancelRun}>Отменить расчёт</button>
        </div>}
      </>}>
        <form className="sim-panel" id="sim-run-form" onSubmit={launch}>
          {isDemo ? <>
            <p className="panel-intro">Два готовых прогона SIM v2. Выбери сценарий, меняй скорость и сравнивай движение с планом.</p>
            <button type="button" className="primary full" disabled={simLoading}
              onClick={() => setDatasetId("surgut-showcase")}>Сургут · 4 автобуса</button>
            <p className="muted">Затор, сбой GPS и объезд. В мониторинге выбери событие под шкалой времени.</p>
            <button type="button" className="secondary full" disabled={simLoading}
              onClick={() => setDatasetId("surgut-100")}>100 автобусов · 200 рейсов</button>
            <p className="muted">Посмотри, как меняется обстановка на карте в час пик. Для новых расчётов и импорта треков нужна локальная версия.</p>
            {simLoading && <p role="status">Загрузка прогона…</p>}
            {simError && <p className="error" role="alert">{simError}</p>}
          </> : <>
          <p className="panel-intro">Настрой выпуск и сбои. После расчёта автобусы появятся на карте.</p>
          {catalogError && <p className="error" role="alert">{catalogError}</p>}
          {catalog ? <fieldset className="route-choices">
            <legend>Направления первого выезда <span>{starts.length} из {catalog.routes.length}</span></legend>
            {catalog.routes.map((route) => {
              const index = starts.indexOf(route.route_id);
              const count = index < 0 ? 0 : Math.max(0, Math.ceil((draft.vehicles - index) / starts.length));
              return <label key={route.route_id} className="route-choice">
                <input type="checkbox" checked={index !== -1} disabled={index !== -1 && starts.length === 1}
                  onChange={(event) => changeRoute(route.route_id, event.target.checked)} />
                <span><b>{route.number}</b><small>{route.label}</small></span>
                {count > 0 && <small>{count} авт.</small>}
              </label>;
            })}
            {starts.some((id) => id !== "surgut-demo-loop") && draft.trips > draft.vehicles &&
              <small className="muted">Следующий рейс № 10 начинается с конечной предыдущего.</small>}
          </fieldset> : !catalogError && <p className="muted" role="status">Загружаем маршруты…</p>}
          {catalog && <div className="fleet-presets" aria-label="Размеры парка">
            {[4, 100, catalog.max_vehicles].map((size) => <button type="button" key={size}
              className="secondary" onClick={() => setDraft((previous) => ({
                ...previous, vehicles: size, trips: size === 4 ? 4 : size * 2,
                headway_s: size === 4 ? 20 : size === 100 ? 5 : 8,
              }))}>{size} авт.</button>)}
          </div>}
          <div className="config">
            {numeric("vehicles", "Автобусы", Math.max(1, starts.length), catalog?.max_vehicles ?? 200, 1)}
            {numeric("trips", "Рейсы", draft.vehicles, catalog?.max_trips ?? 400, 1)}
            {numeric("headway_s", "Интервал выпуска, с", 1, 1800)}
            {numeric("sample_interval_s", "Шаг телеметрии, с", 1, 600)}
            <label className="dialog-field"><span>Дата</span>
              <input type="date" required value={draft.date} onChange={(e) => update("date", e.target.value)} />
            </label>
            <label className="dialog-field"><span>Начало шкалы</span>
              <input type="time" required value={draft.start} onChange={(e) => update("start", e.target.value)} />
            </label>
          </div>
          <details className="sim-details">
            <summary>Движение и телеметрия</summary>
            <div className="config">
              {([
                ["acceleration_m_s2", "Разгон, м/с²"],
                ["deceleration_m_s2", "Торможение, м/с²"],
                ["max_speed_m_s", "Макс. скорость, м/с"],
              ] as const).map(([key, label]) => (
                <NumberField key={key} label={label} value={draft.motion_profile[key]} min={0.01}
                  onChange={(value) => update("motion_profile", { ...draft.motion_profile, [key]: value ?? 0 })} />
              ))}
              {([
                ["moving_interval_s", "Шаг в движении, с"],
                ["stopped_interval_s", "Шаг на стоянке, с"],
                ["default_accuracy_m", "Точность приёмника, м"],
              ] as const).map(([key, label]) => (
                <NumberField key={key} label={label} value={draft.telemetry_profile[key]} optional
                  min={key === "default_accuracy_m" ? 0 : 1} max={key === "default_accuracy_m" ? undefined : 600}
                  onChange={(value) => update("telemetry_profile", {
                    ...draft.telemetry_profile, [key]: value ?? (key === "default_accuracy_m" ? null : undefined),
                  })} />
              ))}
              {numeric("seed", "Seed", 0, 2147483647, 1)}
              {numeric("threshold", "Порог схода, м", 1, 2000)}
            </div>
          </details>
          <div className="section-heading scenario-heading"><h2>События сценария</h2></div>
          {draft.events.length > 0 && <div className="scenario-list">
            {draft.events.map((event) => (
              <article className="scenario-row" key={event.id}>
                <button type="button" className="scenario-summary" onClick={() => selectEvent(event)}>
                  <span><b>{labels[event.kind]}</b>
                    <small>{simulationTime(draft, event.second).slice(0, 5)} · {event.vehicle === 0 ? "Все автобусы" : eventVehicle(event)} · {event.duration} с</small>
                  </span>
                </button>
                <button type="button" className="icon-button" aria-label={"Изменить: " + labels[event.kind]}
                  onClick={() => setEditing(event)}><Pencil size={16} /></button>
                <button type="button" className="icon-button" aria-label={"Удалить: " + labels[event.kind]}
                  onClick={() => update("events", draft.events.filter((item) => item.id !== event.id))}><Trash2 size={16} /></button>
              </article>
            ))}
          </div>}
          <button type="button" className="secondary full" onClick={() =>
            setEditing({
              id: crypto.randomUUID(), kind: "gps_noise", vehicle: 1, second: 180, duration: 60,
              parameters: defaultEventParams("gps_noise"),
            })}>
            <Plus size={16} /> Добавить событие
          </button>
          </>}
          {active && (
            <div className="exports">
              <Link href="/monitoring" className="secondary full">Открыть мониторинг</Link>
              <button type="button" className="secondary"
                onClick={() => download("telemetry.csv", exportTelemetry(run.fleet, "csv"), "text/csv")}>
                <FileDown size={15} /> CSV
              </button>
              <button type="button" className="secondary" onClick={() => download("telemetry.json", exportTelemetry(run.fleet, "json"))}>
                <FileDown size={15} /> JSON
              </button>
              <button type="button" className="secondary" onClick={() => download("deliveries.ndjson", simBundle!.deliveries.map((packet) => JSON.stringify(packet)).join("\n") + "\n", "application/x-ndjson")}>
                Журнал доставок
              </button>
              <button type="button" className="secondary" onClick={() => download("scenario-events.json", JSON.stringify(run.scenario.events, null, 2))}>
                Разметка
              </button>
            </div>
          )}
        </form>
      </MapPanel>
      {cameraMode === "3F" && panel !== "simulator"
        ? <div className="glass chase-playback" aria-label="Воспроизведение">{playback}</div>
        : <MapPanel id="playback">
          {playback}
          {simBundle && <div className="sim-run-result">
            <span>{simBundle.meta.vehicles} автобусов · {simBundle.meta.trips} рейсов · {simBundle.meta.deliveries.toLocaleString("ru-RU")} доставок</span>
            {simBundle.meta.vehicles >= 100 && <button className="secondary" type="button" onClick={() => {
              setTransport({ seconds: simBundle.meta.peak_at_s + PRESENTATION_BUFFER_S, playing: true });
              setFocus({ position: simBundle.center });
            }}>К пику выпуска</button>}
            <Link href="/monitoring" className="secondary">Открыть мониторинг</Link>
            <Link href="/trips" className="secondary">Проверить рейс</Link>
          </div>}
        </MapPanel>}
      <MapPanel id="diagnostics"><GpsDetails /></MapPanel>
      <VehiclePanel />
      <ScenarioEventsPanel />
      {editing && catalog && <EventEditor event={editing} scenario={draft} catalog={catalog}
        onCancel={() => setEditing(null)}
        onSave={(event) => {
          update("events", draft.events.some((item) => item.id === event.id)
            ? draft.events.map((item) => item.id === event.id ? event : item)
            : [...draft.events, event]);
          setEditing(null);
        }} />}
    </>
  );
}

function EventEditor({ event, scenario, catalog, onCancel, onSave }: {
  event: ScenarioEvent; scenario: Scenario; catalog: SimCatalog;
  onCancel: () => void; onSave: (event: ScenarioEvent) => void;
}) {
  const [draft, setDraft] = useState(event);
  const [roadInput, setRoadInput] = useState(() => (event.parameters.road_ids as string[] | undefined)?.join("\n") ?? "");
  function parameter(name: string, value: ScenarioEvent["parameters"][string] | undefined) {
    setDraft((previous) => {
      const parameters = { ...previous.parameters };
      if (value === undefined) delete parameters[name];
      else parameters[name] = value;
      return { ...previous, parameters };
    });
  }
  const numeric: ReactNode[] = eventFields[draft.kind].map(([name, label, initial, min, max]) => (
    <NumberField key={name} label={label} min={min} max={max}
      optional={initial === undefined} value={draft.parameters[name] as number | undefined}
      onChange={(value) => parameter(name, value)} />
  ));
  const stopGo = draft.parameters.stop_go as { move_s: number; stop_s: number } | undefined;
  const spoof = draft.parameters.position as number[] | undefined;
  const isDetour = draft.kind === "shortcut" || draft.kind === "route_deviation";
  const requiresTrip = isDetour || draft.kind === "stop_pass_through" || draft.kind === "departure_offset";
  const alternative = isDetour && catalog.alternatives.find((item) => item.id === draft.parameters.alternative);
  const turns = vehicleTurns(catalog, scenario, draft.vehicle)
    .filter(({ route }) => !alternative || route.route_id === alternative.route_id);
  const ordinal = Number(draft.parameters.trip_number ?? (requiresTrip ? 1 : 0));
  const selectedTurn = turns[ordinal - 1];
  const stops = selectedTurn?.route.stops.slice(1) ?? [];
  const isCustom = isDetour && !alternative;
  const roads = roadInput.trim().split(/[\s,]+/).filter(Boolean);
  const invalidRoad = roads.find((id) => !catalog.roads.includes(id));
  const canUseRoadInput = isCustom || (draft.kind === "traffic" && !draft.parameters.shared_corridor);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parameters = { ...draft.parameters };
    if (canUseRoadInput && roads.length) parameters.road_ids = roads;
    else delete parameters.road_ids;
    if (isDetour && alternative) {
      delete parameters.leg_index;
      delete parameters.end_leg_index;
    }
    if (isCustom) parameters.leg_index ??= 0;
    onSave({ ...draft, parameters });
  }
  return (
    <Dialog title="Событие сценария" onClose={onCancel}>
      <form className="event-editor" onSubmit={save}>
        <label className="dialog-field"><span>Тип события</span>
          <select aria-label="Тип события" value={draft.kind} onChange={(e) => {
            const kind = e.target.value as ScenarioKind;
            setDraft({ ...draft, kind, vehicle: draft.vehicle || 1, parameters: defaultEventParams(kind) });
            setRoadInput("");
          }}>
            {(Object.keys(eventFields) as ScenarioKind[]).map((kind) => <option key={kind} value={kind}>{labels[kind]}</option>)}
          </select>
        </label>
        <div className="config">
          <label className="dialog-field sim-wide"><span>Автобус события</span>
            <select aria-label="Автобус события" value={draft.vehicle} onChange={(e) => {
              const parameters = { ...draft.parameters };
              delete parameters.trip_number;
              if (draft.kind === "stop_pass_through") parameters.stop_index = 1;
              setDraft({ ...draft, vehicle: Number(e.target.value), parameters });
            }}>
              {draft.kind === "traffic" && <option value={0}>Все автобусы</option>}
              {Array.from({ length: Math.min(catalog.max_vehicles, scenario.vehicles) }, (_, index) => (
                <option key={index + 1} value={index + 1}>{eventVehicle({ ...draft, vehicle: index + 1 })}</option>
              ))}
            </select>
          </label>
          <NumberField label="Начало от нуля, с" value={draft.second} min={0} max={172800}
            onChange={(value) => setDraft({ ...draft, second: value ?? 0 })} />
          <NumberField label="Длительность, с" value={draft.duration} min={0.001} max={86400}
            onChange={(value) => setDraft({ ...draft, duration: value ?? 0 })} />
          {numeric}
          {spoof && draft.kind === "gps_spoof" && (
            <>
              <NumberField label="Долгота, °" value={spoof[0]} min={-180} max={180}
                onChange={(value) => parameter("position", [value ?? 0, spoof[1]])} />
              <NumberField label="Широта, °" value={spoof[1]} min={-90} max={90}
                onChange={(value) => parameter("position", [spoof[0], value ?? 0])} />
            </>
          )}
          {isDetour && (
            <label className="dialog-field sim-wide"><span>Вариант объезда</span>
              <select value={String(draft.parameters.alternative ?? "")} onChange={(e) => {
                const parameters = { ...draft.parameters };
                delete parameters.trip_number;
                if (e.target.value) parameters.alternative = e.target.value;
                else parameters.leg_index ??= 0;
                if (!e.target.value) delete parameters.alternative;
                setDraft({ ...draft, parameters });
              }}>
                {catalog.alternatives.filter((item) => draft.kind !== "shortcut" || item.id === "gazprom").map((item) =>
                  <option value={item.id} key={item.id}>{item.label}</option>)}
                <option value="">Своя последовательность участков</option>
              </select>
            </label>
          )}
          {draft.vehicle > 0 && <>
            <label className="dialog-field sim-wide"><span>Рейс автобуса</span>
              <select required={requiresTrip} value={selectedTurn ? ordinal : ""} onChange={(event) => {
                const parameters = { ...draft.parameters };
                if (event.target.value) parameters.trip_number = Number(event.target.value);
                else delete parameters.trip_number;
                if (draft.kind === "stop_pass_through") parameters.stop_index = 1;
                setDraft({ ...draft, parameters });
              }}>
                <option value="" disabled={requiresTrip}>
                  {requiresTrip ? turns.length ? "Выбери рейс" : "У автобуса нет такого рейса" : "Все рейсы автобуса"}
                </option>
                {turns.map((turn, i) => <option key={turn.index} value={i + 1}>
                  {turn.index} · {turn.route.number} · {turn.route.label}
                </option>)}
              </select>
            </label>
            {draft.kind === "stop_pass_through" && stops.length > 0 && <label className="dialog-field sim-wide">
              <span>Остановка, которую пропустит автобус</span>
              <select value={Number(draft.parameters.stop_index ?? 1)} required
                onChange={(event) => parameter("stop_index", Number(event.target.value))}>
                {stops.map((stop, i) => <option key={i} value={i + 1}>{i + 1}. {stop.name}</option>)}
              </select>
            </label>}
          </>}
          {isCustom && <>
            <NumberField label="Первый отрезок плана (с 0)" value={Number(draft.parameters.leg_index ?? 0)} min={0} step={1}
              onChange={(value) => parameter("leg_index", value)} />
            <NumberField label="Последний отрезок плана" value={draft.parameters.end_leg_index as number | undefined}
              min={Number(draft.parameters.leg_index ?? 0)} step={1} optional onChange={(value) => parameter("end_leg_index", value)} />
          </>}
        </div>
        {canUseRoadInput && <label className="dialog-field road-ids-field">
          <span>{isCustom ? "Участки объезда по порядку" : "Участки затора (если нужен один коридор)"}</span>
          <textarea value={roadInput} rows={2} required={isCustom} placeholder="ID из карты SIM, по одному на строку"
            onChange={(event) => setRoadInput(event.target.value)} />
          {invalidRoad && <small className="danger">Участок {invalidRoad} отсутствует в карте SIM.</small>}
        </label>}
        {draft.kind === "traffic" && <>
          <label className="sim-checkbox"><input type="checkbox" checked={Boolean(draft.parameters.shared_corridor)}
            onChange={(e) => parameter("shared_corridor", e.target.checked || undefined)} /> Коридор улицы 30 лет Победы</label>
          <label className="sim-checkbox"><input type="checkbox" checked={Boolean(stopGo)}
            onChange={(e) => parameter("stop_go", e.target.checked ? { move_s: 12, stop_s: 8 } : undefined)} /> Цикл «едем – стоим»</label>
          {stopGo && <div className="config">
            <NumberField label="Движение, с" value={stopGo.move_s} min={0.01}
              onChange={(value) => parameter("stop_go", { ...stopGo, move_s: value ?? 0 })} />
            <NumberField label="Стоянка, с" value={stopGo.stop_s} min={0.01}
              onChange={(value) => parameter("stop_go", { ...stopGo, stop_s: value ?? 0 })} />
          </div>}
        </>}
        <button className="primary full" type="submit"
          disabled={(requiresTrip && !selectedTurn) || (canUseRoadInput && Boolean(invalidRoad))}>Сохранить событие</button>
      </form>
    </Dialog>
  );
}
