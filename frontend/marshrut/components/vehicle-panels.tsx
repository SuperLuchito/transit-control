"use client";

import { demoPage } from "@/lib/demo";

import Link from "next/link";
import { useRef, useState, type ChangeEvent } from "react";
import {
  Box,
  BusFront,
  Clock3,
  MapPin,
  RotateCcw,
  Satellite,
  TriangleAlert,
  Upload,
  Wrench,
} from "lucide-react";
import { usePathname } from "next/navigation";
import { DEFAULT_BUS_MODELS, validateBusFile, type BusFrontAxis, type BusModelPreset } from "@/lib/bus-models";
import { SIM_FLAG_REPEAT, upperBound } from "@/lib/sim-adapter";
import { classifySimBusTone } from "./map-motion";
import {
  coordinate,
  displayTime,
  eventVehicle,
  isActive,
  labels,
  lastPoint,
  meters,
  observedEvent,
  simulationTime,
  tripId,
} from "@/lib/telemetry";
import { useSession } from "./session";
import { MapPanel, usePanels } from "./panels";

function shortModelLabel(preset: BusModelPreset): string {
  if (preset.id === "procedural-liaz") return "Детальный 3D";
  if (preset.id === "surgut-glb") return "Сургут GLB";
  return preset.name;
}

export function VehiclePanel() {
  const {
    run,
    selected,
    fleetIds,
    status,
    setCameraMode,
    cameraMode,
    cursor,
    simBundle,
    selectedSimBus,
    defaultBusModelId,
    setDefaultBusModelId,
    busModelOverrides,
    setBusModelForVehicle,
    customBusModels,
    registerCustomBusModel,
  } = useSession();
  const { open, close } = usePanels();
  const page = demoPage(usePathname());
  const [modelScope, setModelScope] = useState<"vehicle" | "fleet">("vehicle");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [axis, setAxis] = useState<BusFrontAxis>("auto");
  const [modelError, setModelError] = useState("");

  const simBus = selectedSimBus;
  const deviations = simBus?.math.deviations.filter((event) => event.available_s <= cursor) ?? [];
  const maxDistance = deviations.reduce((maximum, event) => Math.max(maximum, event.max_distance_m), 0);
  const tone = status.departure !== null ? "deviation"
    : simBus && !status.quality ? classifySimBusTone(simBus, { outside: false }, cursor, cursor, run.start!) : "on_time";
  const pill = status.quality
    ? { tone: "neutral", label: status.quality, detail: "" }
    : tone === "deviation"
      ? { tone: "critical", label: "Сход с маршрута", detail: status.value + " от плана" }
      : tone === "late"
        ? { tone: "warning", label: "Опаздывает", detail: status.value }
        : { tone: "blue", label: "Вовремя", detail: "" };

  const allModels = [...DEFAULT_BUS_MODELS, ...customBusModels];
  const hasOverride = Boolean(selected && busModelOverrides[selected]);
  const activeModelId =
    (selected ? busModelOverrides[selected] : undefined) ?? defaultBusModelId;
  const activeModel =
    allModels.find((m) => m.id === activeModelId) ?? allModels[0];

  const id = simBus?.trip_id
    ? simBus.trip_id
    : /^V\d+$/.test(selected)
      ? tripId(Number(selected.slice(1)))
      : tripId(Math.max(0, fleetIds.indexOf(selected)) + 1);
  const routeTitle = simBus?.route_label
    ? /^маршрут/i.test(simBus.route_label)
      ? simBus.route_label
      : "Маршрут " + simBus.route_label
    : "Маршрут " + run.scenario.route.split("-")[0];
  const breakdown =
    page === "/simulator" &&
    run.scenario.events.some(
      (event) =>
        event.kind === "breakdown" &&
        eventVehicle(event) === selected &&
        isActive(event, cursor),
    );

  function handleSelectModel(modelId: string) {
    if (!selected) return;
    if (modelScope === "fleet") {
      setDefaultBusModelId(modelId);
      setBusModelForVehicle(selected, null);
    } else {
      setBusModelForVehicle(selected, modelId);
    }
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setModelError("");
    try {
      await validateBusFile(file);
      registerCustomBusModel(file, modelScope === "vehicle" ? selected : undefined, axis);
    } catch (error) {
      setModelError(error instanceof Error ? error.message : "Не удалось прочитать модель.");
    }
  }

  return (
    <MapPanel id="vehicle">
      {selected ? (
        <div className="vehicle">
          <div className="vehicle-heading">
            <span>
              <BusFront size={25} />
            </span>
            <div>
              <h2>{selected}</h2>
              <p className="muted">
                {routeTitle} · Рейс {id}
              </p>
            </div>
          </div>
          <p className={"bus-status-pill " + pill.tone}>
            <i className="dot" aria-hidden="true" />
            <span>
              {pill.label}
              {pill.detail ? " · " + pill.detail : ""}
            </span>
          </p>
          {deviations.length > 0 && (
            <p className="muted confirmed-arrival">
              Сходов за рейс {deviations.length} · максимум {Math.round(maxDistance)} м
            </p>
          )}
          {simBus && (run.source === "import" || cursor >= simBus.end_s) && (
            <p className="muted confirmed-arrival">
              Оценка рейса:{" "}
              {simBus.math.verdict === "pass"
                ? "Зачёт"
                : "Незачёт"}{" "}
              · пройдено {Math.round(simBus.math.stop_coverage * 100)}%
              остановок
            </p>
          )}
          {breakdown && (
            <p className="vehicle-detail">
              <Wrench size={17} /> Поломка по сценарию
            </p>
          )}
          <div className="vehicle-detail">
            <MapPin size={20} />
            <span>
              Следующая остановка<strong>{status.next?.name ?? "—"}</strong>
            </span>
          </div>
          <div className="arrival-grid">
            <div>
              <small>По графику</small>
              <b>{status.next ? displayTime(status.next.planned) : "—"}</b>
            </div>
            <div>
              <small>Прогноз</small>
              <b>
                {status.eta !== null ? displayTime(status.eta) : "Нет прогноза"}
              </b>
            </div>
          </div>
          <div className="vehicle-detail">
            <Clock3 size={20} />
            <span>
              Последняя отметка
              <strong>
                {status.last ? displayTime(status.last.timestamp) : "—"}
              </strong>
            </span>
          </div>
          {status.confirmed?.actual && (
            <p className="muted confirmed-arrival">
              Факт · {status.confirmed.name} ·{" "}
              {status.confirmed.delta! > 0 ? "+" : ""}
              {status.confirmed.delta} с в{" "}
              {displayTime(status.confirmed.actual)}
            </p>
          )}

          <div className="bus-model-section">
            <div className="bus-model-header">
              <span className="bus-model-title">
                <Box size={15} aria-hidden="true" />
                <b>3D-модель автобуса</b>
              </span>
              {hasOverride && (
                <button
                  type="button"
                  className="model-reset-btn"
                  title="Вернуть модель по умолчанию для парка"
                  onClick={() => setBusModelForVehicle(selected, null)}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>Сбросить</span>
                </button>
              )}
            </div>
            <div
              className="segmented model-scope"
              role="group"
              aria-label="Применить 3D-модель"
            >
              <button
                type="button"
                aria-pressed={modelScope === "vehicle"}
                onClick={() => setModelScope("vehicle")}
              >
                Этот автобус
              </button>
              <button
                type="button"
                aria-pressed={modelScope === "fleet"}
                onClick={() => setModelScope("fleet")}
              >
                Весь парк
              </button>
            </div>
            <div
              className="model-pills"
              role="group"
              aria-label="Выбор 3D-модели автобуса"
            >
              {allModels.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="model-pill"
                  title={preset.name}
                  aria-pressed={activeModelId === preset.id}
                  onClick={() => handleSelectModel(preset.id)}
                >
                  {shortModelLabel(preset)}
                </button>
              ))}
            </div>
            <label className="dialog-field model-axis">
              <span>Ось носа в модели</span>
              <select value={axis} onChange={(e) => setAxis(e.target.value as BusFrontAxis)}>
                <option value="auto">Автоматически</option>
                {["+X", "-X", "+Z", "-Z"].map((face) => <option key={face}>{face}</option>)}
              </select>
            </label>
            {modelError && <p className="error" role="alert">{modelError}</p>}
            <input
              ref={fileInputRef}
              type="file"
              accept=".glb"
              className="sr-only"
              aria-label="Загрузить .glb модель из Blender"
              onChange={handleFileChange}
            />
            <button
              type="button"
              className="secondary full model-upload-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} aria-hidden="true" />
              <span>Загрузить .glb из Blender</span>
            </button>
            {activeModel && (
              <small className="muted bus-model-caption">
                {activeModel.description}
                {hasOverride ? " · выбрано для этого автобуса" : ""}
              </small>
            )}
          </div>

          <div className="vehicle-actions">
            <Link
              className="primary full"
              href="/trips"
              onNavigate={() => open("report", "/trips")}
            >
              Открыть рейс
            </Link>
            {cameraMode !== "3F" && (
              <button
                type="button"
                className="secondary full"
                disabled={!status.last}
                onClick={() => {
                  setCameraMode("3F");
                  close();
                }}
              >
                За автобусом
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="empty">Выберите автобус на карте или в списке.</p>
      )}
    </MapPanel>
  );
}

export function GpsDetails() {
  const { selected, cursor, status, report, selectedSimBus, truth, run } = useSession();
  const bus = selectedSimBus;
  const received = bus ? upperBound(bus.rx, cursor) : 0;
  const packet = received ? bus!.packets[received - 1] : undefined;
  const obs = packet?.observation;
  const repeated = bus?.flg.slice(0, received).filter((flag) => flag & SIM_FLAG_REPEAT).length ?? 0;
  const delay = packet ? (Date.parse(packet.received_at) - Date.parse(packet.observation.measured_at)) / 1000 : null;
  const outlier = report.detected.findLast((event) => event.kind === "outlier");
  const gap = report.detected.findLast((event) => event.kind === "gps");
  return (
    <div className="gps-details">
      <p><BusFront size={18} /><b>{selected ? "Автобус " + selected : "Автобус не выбран"}</b></p>
      <p><Satellite size={18} />Точность GPS <b>{obs?.accuracy_m == null ? "Не указана" : `±${Number(obs.accuracy_m.toFixed(1))} м`}</b></p>
      <p><Clock3 size={18} />Измерение <b>{obs ? displayTime(obs.measured_at) : "—"}</b></p>
      <p>Получение <b>{packet && run.source !== "import" ? displayTime(packet.received_at) : "—"}</b></p>
      <p>Задержка доставки <b>{delay === null || run.source === "import" ? "—" : `${delay} с`}</b></p>
      {repeated > 0 && <p>Повторы получены <b>{repeated}</b></p>}
      {outlier && <p><TriangleAlert size={18} />Выброс GPS <b>{displayTime(outlier.from)}</b></p>}
      {gap && <p>Разрыв наблюдений <b>{displayTime(gap.from)}–{displayTime(gap.to)}</b></p>}
      {status.quality && selected && <p className="muted">{status.quality}</p>}
      <div className="gps-key">{truth && <span><i />Эталонная траектория</span>}<span><i />Получено по GPS</span></div>
    </div>
  );
}

export function ScenarioEventsPanel() {
  const { run, draft, selected, cursor, eventId, setEventId, setTransport } =
    useSession();
  const { open } = usePanels();
  const scenario = demoPage(usePathname()) === "/simulator" && run.scenario.events.length === 0 ? draft : run.scenario;
  const events = scenario.events.filter(
    (event) => event.vehicle === 0 || eventVehicle(event) === selected || event.id === eventId,
  );
  return (
    <MapPanel id="scenario-events">
      {events.length === 0 ? (
        <p className="empty">У выбранного автобуса нет событий сценария.</p>
      ) : (
        events.map((event) => (
          <div
            key={event.id}
            className={
              "scenario-event-detail" +
              (isActive(event, cursor) ? " event-active" : "")
            }
          >
            <button
              className="secondary full"
              type="button"
              aria-expanded={eventId === event.id}
              onClick={() => setEventId(eventId === event.id ? "" : event.id)}
            >
              {labels[event.kind]} ·{" "}
              {simulationTime(scenario, event.second).slice(0, 5)}
            </button>
            {eventId === event.id && (
              <div className="event-description">
                <p>
                  {simulationTime(scenario, event.second)} · {event.duration} с
                  · {selected} · Маршрут {scenario.route}
                </p>
                {typeof event.parameters.speed_factor === "number" && <p>Скорость · {event.parameters.speed_factor * 100}%</p>}
                {typeof event.parameters.sigma_m === "number" && <p>Разброс GPS · {event.parameters.sigma_m} м</p>}
                {run.source === "simulation" && (
                  <button
                    className="primary full"
                    onClick={() => {
                      setTransport({ seconds: event.second, playing: false });
                      if (
                        [
                          "gps_loss",
                          "gps_noise",
                          "gps_outlier",
                          "gps_drift",
                          "delivery_outage",
                          "gps_bias",
                          "gps_spoof",
                          "delivery_delay",
                          "delivery_repeat",
                          "delivery_loss",
                          "traffic",
                        ].includes(event.kind)
                      )
                        open("diagnostics");
                    }}
                  >
                    Перейти к событию
                  </button>
                )}
              </div>
            )}
          </div>
        ))
      )}
    </MapPanel>
  );
}
