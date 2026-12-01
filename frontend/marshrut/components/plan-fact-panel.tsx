"use client";

import { ArrowUpRight, Clock3, MapPin, Route } from "lucide-react";
import { useMemo, useState } from "react";
import { planFactSnapshot, type PlanFactReading } from "@/lib/plan-fact";
import { PRESENTATION_BUFFER_S } from "@/lib/sim-adapter";
import { displayTime } from "@/lib/telemetry";
import { MapPanel, usePanels } from "./panels";
import { useSession } from "./session";
import styles from "./plan-fact-panel.module.css";

const views = [
  { id: "detour", label: "Сходы с маршрута", icon: Route },
  { id: "delay", label: "Отставания", icon: Clock3 },
] as const;

const plural = new Intl.PluralRules("ru-RU");
const buses = { one: "автобус", few: "автобуса", many: "автобусов", other: "автобуса", two: "автобуса", zero: "автобусов" };

function timeDelta(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return "+" + (minutes ? `${minutes} мин${rest ? ` ${rest} с` : ""}` : `${rest} с`);
}

function readingValue(reading: PlanFactReading) {
  return reading.kind === "detour" ? `${Math.round(reading.value)} м` : timeDelta(reading.value);
}

function routeGroups(readings: PlanFactReading[]) {
  const groups = new Map<string, PlanFactReading[]>();
  for (const reading of readings) {
    const id = reading.bus.route_id;
    const rows = groups.get(id) ?? [];
    rows.push(reading);
    groups.set(id, rows);
  }
  return groups;
}

export function PlanFactPanel() {
  const { active, close } = usePanels();
  const {
    cursor, run, simBundle, simLoading, selected, setSelected, setFocus, setRouteFilter,
    setShowPlan, setShowGps, cameraMode, setCameraMode,
  } = useSession();
  const [view, setView] = useState<PlanFactReading["kind"]>("detour");
  const [route, setRoute] = useState("");
  const open = active === "plan-fact";
  const availableAt = Math.floor(cursor);
  const second = run.source === "simulation" ? availableAt - PRESENTATION_BUFFER_S : availableAt;
  const snapshot = useMemo(() => open && simBundle ? planFactSnapshot(simBundle, second, availableAt) : null,
    [open, simBundle, second, availableAt]);
  const groups = useMemo(() => routeGroups(snapshot ? (view === "detour" ? snapshot.detours : snapshot.delays) : []),
    [snapshot, view]);
  const directions = useMemo(() => new Map(simBundle?.routes.map((route) => [route.route_id, route.label])), [simBundle]);
  const activeRoute = groups.has(route) ? route : groups.keys().next().value;
  const rows = activeRoute !== undefined ? groups.get(activeRoute) : undefined;

  function locate(reading: PlanFactReading) {
    setSelected(reading.bus.vehicle_id);
    setRouteFilter("");
    if (cameraMode === "3F") setCameraMode("3D");
    if (reading.kind === "detour") {
      setShowPlan(true);
      setShowGps(true);
    }
    const extent = reading.kind === "detour" && reading.plan ? [reading.position, reading.plan] : undefined;
    setFocus({ position: reading.position, extent });
    if (window.matchMedia("(max-width: 850px), (max-height: 520px)").matches) close();
  }

  return <MapPanel id="plan-fact">
    {open && <div className={styles.dashboard}>
      {snapshot && simBundle ? <>
        <div className={styles.context}>
          <span>Время на карте <time>{displayTime(Math.max(snapshot.now, Date.parse(simBundle.meta.start_at)))}</time></span>
          <span><b>{snapshot.inService}</b> в рейсе</span>
        </div>
        <div className={styles.metrics} role="group" aria-label="Выбрать показатель">
          {views.map(({ id, label, icon: Icon }) => <button
            type="button" key={id} data-kind={id} aria-pressed={view === id} onClick={() => { setView(id); setRoute(""); }}
          >
            <span className={styles.metricLabel}><Icon size={17} aria-hidden="true" />{label}</span>
            <strong>{id === "detour" ? snapshot.detours.length : snapshot.delays.length}</strong>
          </button>)}
        </div>
        <section className={styles.readings} aria-label={view === "detour" ? "Активные сходы" : "Отставания на остановках"}>
          <div className={styles.readingsHeader}>
            <h3>{view === "detour" ? "Сейчас вне трассы" : "Позже расписания"}</h3>
            <span>{view === "detour" ? `Порог ${simBundle.meta.threshold_m} м`
              : `${snapshot.delays.filter(({ stop }) => stop.schedule_status === "late").length} сверх допуска`}</span>
          </div>
          {view === "delay" && <p className={styles.hint}>По последней подтверждённой остановке каждого автобуса.</p>}
          {rows ? <>
            <div className={styles.directions} role="group" aria-label="Направления маршрутов">
              {[...groups].map(([id, entries]) => {
                const worst = entries[0];
                return <button key={id} type="button" data-kind={view} aria-pressed={id === activeRoute} onClick={() => setRoute(id)}>
                  <span className={styles.routeName}>
                    <span className={styles.routeNumber}>{worst.bus.route_label}</span>
                    <span>{directions.get(id)}</span>
                  </span>
                  <span className={styles.routeMetric}>
                    <strong>{readingValue(worst)}</strong>
                    <span>{entries.length} {buses[plural.select(entries.length)]}</span>
                  </span>
                </button>;
              })}
            </div>
            <div className={styles.route}>
            <ul>
              {rows.map((reading) => <li key={reading.bus.trip_id}>
                <button type="button" className={styles.row} data-kind={reading.kind}
                  data-selected={selected === reading.bus.vehicle_id} onClick={() => locate(reading)}
                  title={reading.kind === "detour" ? "Показать объезд на карте" : "Показать остановку на карте"}>
                  <span className={styles.rowLine}>
                    <span className={styles.vehicle}>Автобус {reading.bus.vehicle_id.replace(/^bus-/, "№ ")}</span>
                    <strong>{readingValue(reading)}</strong>
                    <ArrowUpRight size={16} className={styles.locate} aria-hidden="true" />
                  </span>
                  {reading.kind === "detour" ? <span className={styles.detail}>С {displayTime(reading.since)} · GPS {displayTime(reading.measuredAt)}</span>
                    : <>
                      <span className={styles.detail}><MapPin size={13} aria-hidden="true" />{reading.stop.name}</span>
                      <span className={styles.detail}>План {displayTime(reading.stop.planned_at)} · Факт {displayTime(reading.actualAt)}</span>
                      <span className={styles.detail} data-late={reading.stop.schedule_status === "late"}>
                        {reading.stop.schedule_status === "late" ? "Сверх допуска" : "В пределах допуска"}
                      </span>
                    </>}
                </button>
              </li>)}
            </ul>
            </div>
          </> : <p className={styles.empty}>
            {!snapshot.inService ? "В это время нет активных рейсов." : view === "detour"
              ? snapshot.withoutGps === snapshot.inService ? "Нет свежих GPS-точек для сравнения." : "Активных сходов сейчас нет."
              : snapshot.withoutStop === snapshot.inService ? "Ожидаем подтверждения остановок." : "На подтверждённых остановках отставаний нет."}
          </p>}
        </section>
        {view === "detour" && snapshot.withoutGps > 0 && <p className={styles.hint}>Без свежего GPS: {snapshot.withoutGps}</p>}
        {view === "delay" && snapshot.withoutStop > 0 && <p className={styles.hint}>Остановка ещё не подтверждена: {snapshot.withoutStop}</p>}
      </> : <p className={styles.empty}>{simLoading ? "Загружаем данные прогона…" : "Запусти прогон или загрузи телеметрию."}</p>}
    </div>}
  </MapPanel>;
}
