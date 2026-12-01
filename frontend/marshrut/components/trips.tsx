"use client";

import { useMemo } from "react";
import {
  coordinate,
  displayTime,
  labels,
  lastPoint,
  tripId,
  type Detected,
  type EventKind,
} from "@/lib/telemetry";
import { download } from "@/lib/download";
import { simTripRows } from "@/lib/sim-adapter";
import { useSession } from "./session";
import { MapPanel, PanelRail, usePanels } from "./panels";

function compare(expected: { kind: EventKind; from: string; to: string }[], actual: Detected[]) {
  const matches = new Set<Detected>();
  const rows = expected.map((event) => {
    const matched = actual.find((item) => item.kind === event.kind && !matches.has(item) &&
      Date.parse(item.from) <= Date.parse(event.to) + 30_000 &&
      Date.parse(item.to) >= Date.parse(event.from) - 30_000);
    if (matched) matches.add(matched);
    return { name: labels[event.kind], plan: 1, actual: matched ? 1 : 0, position: matched?.position };
  });
  return [...rows, ...actual.filter((event) => !matches.has(event)).map((event) => ({
    name: labels[event.kind], plan: 0, actual: 1, position: event.position,
  }))];
}
const comparable: Record<string, EventKind> = {
  route_deviation: "deviation", shortcut: "deviation", delivery_repeat: "delivery_repeat",
};
export function Trips() {
  const {
    run,
    report,
    selected: selectedId,
    setSelected,
    fleetIds,
    cursor,
    duration,
    setFocus,
    simBundle,
    showDevTools,
    selectedSimBus,
    selectedRows,
    fleetTrips,
    vehicleTrips,
    chosenTripId,
    setChosenTripId,
    qaEvents,
    simLoading,
  } = useSession();
  const selected = selectedId || fleetIds[0];
  const { close, preferences, updatePreferences } = usePanels();
  const { reportTab: tab, departureIndex: entry } = preferences;
  const simBus = selectedSimBus;
  const tripEnd = simBus?.end_s ?? duration;
  const unfinished = run.source === "loading" || (run.source === "simulation" && cursor < tripEnd);
  const rows = selectedRows ?? [];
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
  const departures = report.detected.filter(
    (event) => event.kind === "deviation",
  );
  const peak = departures.reduce<Detected | undefined>(
    (best, event) => (event.distance > (best?.distance ?? 0) ? event : best),
    undefined,
  );
  const chosen = departures[entry] ?? peak;
  const passedStops = report.stops.filter((stop) => stop.actual).length;
  const base = run.start ?? Date.parse(rows[0]?.timestamp ?? "");
  const referenceLimit = unfinished ? base + cursor * 1000 : Infinity;
  const comparison = useMemo(() => compare((qaEvents ?? []).flatMap((event) => {
    const kind = comparable[event.kind];
    return kind && Date.parse(event.end_at) <= referenceLimit
      ? [{ kind, from: event.start_at, to: event.end_at }] : [];
  }), report.detected), [qaEvents, referenceLimit, report.detected]);
  const first = rows[0] && (!unfinished || (rows[0].receivedSecond ?? rows[0].second) <= cursor) ? rows[0] : undefined;
  const last = unfinished ? lastPoint(rows, cursor) : rows.at(-1);
  const name = unfinished ? "Проверяется" : report.passed ? "Зачёт" : "Незачёт";
  const timing =
    first && last
      ? displayTime(first.timestamp).slice(0, 5) +
        "–" +
        displayTime(last.timestamp).slice(0, 5)
      : "—";
  function locate() {
    close();
    const target =
      chosen?.position ??
      (first ? coordinate(first) : report.stops[0]?.position) ??
      simBundle?.center;
    if (target) setFocus({ position: target });
  }
  function save() {
    download(
      id + ".json",
      JSON.stringify(
        {
          trip_id: id,
          vehicle_id: selected,
          route_id: simBus?.route_id ?? run.scenario.route,
          route_label: simBus?.route_label,
          seed:
            simBundle?.meta.seed ??
            (run.source === "import" ? null : run.scenario.seed),
          verdict: unfinished ? null : report.passed,
          reasons: report.reasons,
          threshold_m: run.scenario.threshold,
          plan_to_actual: comparison,
          stops: report.stops,
          detected: report.detected,
        },
        null,
        2,
      ),
    );
  }
  if (!simBus) return <>
    <PanelRail ids={["report", "stops", "legend"]} />
    <MapPanel id="report"><p className="panel-intro">
      {simLoading ? "Загружаем рассчитанные рейсы…" : "Открой прогон в симуляторе, чтобы проверить рейсы."}
    </p></MapPanel>
  </>;
  return (
    <>
      <PanelRail ids={["report", "summary", "stops", "legend"]} />
      <MapPanel id="report">
        <div className="trip-panel">
          <div className="section-heading">
            <select
              className="trip-select"
              aria-label="Автобус для отчёта"
              value={selected}
              onChange={(event) => {
                setSelected(event.target.value);
                updatePreferences({ departureIndex: 0 });
                const points = run.fleet[event.target.value] ?? [],
                  lastPt = lastPoint(points, cursor);
                if (lastPt) setFocus({ position: coordinate(lastPt) });
              }}
            >
              {fleetIds.map((vehicle, i) => {
                const bus = fleetTrips.get(vehicle);
                const labelTrip =
                  bus?.trip_id ??
                  tripId(
                    /^V\d+$/.test(vehicle) ? Number(vehicle.slice(1)) : i + 1,
                  );
                return (
                  <option key={vehicle} value={vehicle}>
                    {vehicle} · {bus?.route_label ?? labelTrip}
                  </option>
                );
              })}
            </select>
            <span
              className={
                "pill " +
                (unfinished
                  ? "accent"
                  : report.passed
                    ? "positive"
                    : "critical")
              }
            >
              {name}
            </span>
          </div>
          {vehicleTrips.length > 1 && <label className="dialog-field">
            <span>Рейс автобуса</span>
            <select value={chosenTripId} onChange={(event) => {
              const trip = vehicleTrips.find((item) => item.trip_id === event.target.value);
              setChosenTripId(event.target.value);
              updatePreferences({ departureIndex: 0 });
              const point = trip && lastPoint(simTripRows(trip), cursor);
              if (point) setFocus({ position: coordinate(point) });
            }}>
              <option value="">Рейс на шкале времени</option>
              {vehicleTrips.map((trip) => (
                <option key={trip.trip_id} value={trip.trip_id}>
                  {trip.route_label} · {trip.trip_id} · {cursor < trip.end_s ? "Проверяется" : trip.math.verdict === "pass" ? "Зачёт" : "Незачёт"}
                </option>
              ))}
            </select>
          </label>}
          <h1>Рейс {id}</h1>
          <p className="muted">
            Автобус {selected} &nbsp; / &nbsp; {routeTitle}
          </p>
          <small className="muted">
            {timing} · {run.source === "import" ? "Загруженный трек" : "Сургут"} · Порог {run.scenario.threshold} м
            {showDevTools && report.rulesRevision && <> · {report.rulesRevision}</>}
          </small>
          <p className="muted trip-tolerance">Допуск расписания · −5 / +15 мин</p>
          {report.dataQuality && <p className="muted trip-tolerance">Качество данных · {
            { sufficient: "достаточно", partial: "частично", insufficient: "недостаточно" }[report.dataQuality] ?? report.dataQuality
          }</p>}
          <div className="trip-metrics">
            <div>
              <strong>
                {passedStops} из {report.stops.length}
              </strong>
              <small>Остановки пройдены</small>
            </div>
            <div>
              <strong className={peak ? "danger" : ""}>
                {Math.round(peak?.distance ?? 0)} м
              </strong>
              <small>Максимальное отклонение при сходе</small>
            </div>
          </div>
          <p className="trip-reason">
            {unfinished
              ? "Идёт прогон. Отчёт обновляется по поступившим точкам."
              : report.reasons.join(" ") || "Маршрут и расписание соблюдены."}
          </p>
          <div className="segmented trip-tabs" aria-label="Детали рейса">
            <button
              aria-pressed={tab === "events"}
              onClick={() => updatePreferences({ reportTab: "events" })}
            >
              События
            </button>
            <button
              aria-pressed={tab === "stops"}
              onClick={() => updatePreferences({ reportTab: "stops" })}
            >
              Остановки
            </button>
          </div>
          <div className="table-frame">
            {tab === "events" ? (
              <>
                <h2>
                  {qaEvents ? "Сверка с эталоном" : "Обнаруженные события"}
                </h2>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Событие</th>
                        <th>План</th>
                        <th>Факт</th>
                        <th>Результат</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Начало рейса</td>
                        <td>1</td>
                        <td>{first ? 1 : 0}</td>
                        <td>
                          <span
                            className={
                              "pill " + (first ? "positive" : "warning")
                            }
                          >
                            {first ? "Совпало" : "Ожидается"}
                          </span>
                        </td>
                      </tr>
                      <tr>
                        <td>Завершение рейса</td>
                        <td>1</td>
                        <td>
                          {!unfinished && report.stops.at(-1)?.actual ? 1 : 0}
                        </td>
                        <td>
                          <span
                            className={
                              "pill " +
                              (!unfinished && report.stops.at(-1)?.actual
                                ? "positive"
                                : "warning")
                            }
                          >
                            {unfinished
                              ? "В процессе"
                              : report.stops.at(-1)?.actual
                                ? "Совпало"
                                : "Пропущено"}
                          </span>
                        </td>
                      </tr>
                      {comparison.map((row, i) => (
                        <tr key={row.name + i}>
                          <td>
                            {row.position ? (
                              <button className="text-button" onClick={() => setFocus({ position: row.position! })}>
                                {row.name}
                              </button>
                            ) : row.name}
                          </td>
                          <td>{qaEvents ? row.plan : "—"}</td>
                          <td>{row.actual}</td>
                          <td>
                            <span className={"pill " + (row.plan ? row.actual ? "positive" : "warning" : "accent")}>
                              {row.plan ? row.actual ? "Сопоставлено" : "Не подтверждено" : "Обнаружено"}
                            </span>
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td>Остановки</td>
                        <td>{report.stops.length}</td>
                        <td>{passedStops}</td>
                        <td>
                          <span
                            className={
                              "pill " +
                              (report.stops.length > 0 &&
                              passedStops === report.stops.length
                                ? "positive"
                                : "warning")
                            }
                          >
                            {unfinished
                              ? "В процессе"
                              : report.stops.length === 0
                                ? "Нет данных"
                                : passedStops === report.stops.length
                                  ? "Совпало"
                                  : report.stops.length -
                                    passedStops +
                                    " пропущено"}
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <>
                <h2>Остановки</h2>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Остановка</th>
                        <th>План</th>
                        <th>Факт</th>
                        <th>Разница</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.stops.map((stop, index) => (
                        <tr key={`${stop.name}-${index}`}>
                          <td>
                            <button
                              className="text-button"
                              onClick={() =>
                                setFocus({ position: stop.position })
                              }
                            >
                              {stop.name}
                            </button>
                          </td>
                          <td>{displayTime(stop.planned)}</td>
                          <td>
                            {stop.actual ? displayTime(stop.actual) : "—"}
                          </td>
                          <td
                            className={
                              stop.delta === null
                                ? "muted"
                                : Math.abs(stop.delta) > 180
                                  ? "danger"
                                  : ""
                            }
                          >
                            {stop.delta === null
                              ? "—"
                              : (stop.delta > 0 ? "+" : "") + stop.delta + " с"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
          {departures.length > 1 && (
            <select
              aria-label="Выбрать сход"
              value={entry}
              onChange={(e) =>
                updatePreferences({ departureIndex: Number(e.target.value) })
              }
            >
              {departures.map((departure, i) => (
                <option key={departure.from + i} value={i}>
                  {displayTime(departure.from)} · {departure.distance} м
                </option>
              ))}
            </select>
          )}
          {chosen && (
            <div className="deviation-card">
              <span>
                <b>Сход с маршрута</b>
                <small>
                  {displayTime(chosen.from)}–{displayTime(chosen.to)} ·{" "}
                  {(
                    chosen.durationS ?? (Date.parse(chosen.to) - Date.parse(chosen.from)) / 1000
                  ).toFixed(0)}{" "}
                  с
                </small>
                {chosen.routePartId && (
                  <small>
                    Участок плана {chosen.routePartId.startsWith("shape-segment:")
                      ? "№ " + (Number(chosen.routePartId.split(":")[1]) + 1)
                      : chosen.routePartId}
                  </small>
                )}
              </span>
              <b>Максимум {Math.round(chosen.distance)} м</b>
            </div>
          )}
          <div className="trip-actions">
            <button className="primary" onClick={locate}>
              Показать на карте
            </button>
            <button className="secondary" onClick={save}>
              Экспорт отчёта
            </button>
          </div>
        </div>
      </MapPanel>
      <MapPanel id="summary">
        <div className="trip-summary">
          <span>
            <b>{id}</b>
            <small>
              {selected} · {routeTitle}
            </small>
          </span>
          <span>
            <b>
              {passedStops} / {report.stops.length}
            </b>
            <small>остановок</small>
          </span>
          <span>
            <b>
              {qaEvents ? comparison.length : report.detected.length}
            </b>
            <small>
              {qaEvents ? "строк сверки" : "обнаружено событий"}
            </small>
          </span>
        </div>
      </MapPanel>
    </>
  );
}
