"use client";

import { demoPage, isDemo } from "@/lib/demo";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Clock3,
  Layers3,
  LocateFixed,
  Minus,
  Moon,
  Pause,
  Play,
  Plus,
  SlidersHorizontal,
  Sun,
  Sunset,
  Upload,
  Video,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  coordinate,
  displayTime,
  lastPoint,
  simulationTime,
  type Coordinate,
} from "@/lib/telemetry";
import { PRESENTATION_BUFFER_S, SIM_FLAG_DELAYED } from "@/lib/sim-adapter";
import type { AtmospherePreset, SimBundle, SimDatasetId } from "@/lib/sim-types";
import { SessionProvider, useSession, type CameraMode } from "./session";
import { CameraPicker } from "./camera-picker";
import { ImportDialog, ScenarioLibrary } from "./dialogs";
import { defaultPanel, MapPanel, PanelProvider, usePanels } from "./panels";
import { collectStops, StopPanel, type MapStop } from "./stops";

const MapScene = dynamic(() => import("./map-scene"), { ssr: false });
const navigation = [
  ["/monitoring", "Мониторинг"],
  ["/simulator", "Симулятор"],
  ["/trips", "Рейсы"],
] as const;

const datasetOptions: readonly [SimDatasetId, string][] = [
  ["surgut-showcase", "Сургут · Обзор"],
  ["surgut-100", "100 автобусов"],
  ["local", isDemo ? "Сценарии" : "Конструктор"],
];

const atmosphereOptions: readonly [AtmospherePreset, string, typeof Sun][] = [
  ["day", "День", Sun],
  ["dusk", "Вечер", Sunset],
  ["night", "Ночь", Moon],
];

const speedPresets = [1, 2, 5, 10] as const;

type ShowcaseJump = {
  id: string;
  label: string;
  second: number;
  vehicleId?: string;
  focus?: Coordinate;
  extent?: Coordinate[];
};

function showcaseJumps(bundle: SimBundle): ShowcaseJump[] {
  const jumps: ShowcaseJump[] = [];
  if (bundle.meta.vehicles >= 100) {
    jumps.push({ id: "fleet-peak", label: "Пик выпуска",
      second: Math.min(bundle.meta.duration_s, bundle.meta.peak_at_s + PRESENTATION_BUFFER_S),
      focus: bundle.center });
  }
  const jam = bundle.traffic[0];
  if (jam) {
    const line = jam.coordinates[0];
    jumps.push({ id: "jam", label: "Затор", second: jam.start_s + 15,
      vehicleId: bundle.buses[0]?.vehicle_id, focus: line?.[Math.floor(line.length / 2)] });
  }
  const gps = bundle.buses.find((bus) => bus.flg.some((flag) => flag & SIM_FLAG_DELAYED));
  if (gps) {
    const index = gps.flg.findIndex((flag) => flag & SIM_FLAG_DELAYED);
    jumps.push({ id: "gps", label: "Сбой GPS", second: Math.max(0, gps.mx[index] - 8),
      vehicleId: gps.vehicle_id, focus: gps.packets[index].observation.position });
  }
  const detours = bundle.buses.flatMap((bus) => bus.math.deviations.map((event) => ({ bus, event })));
  const detour = detours.find(({ bus }) => bus.vehicle_id === "bus-49") ??
    detours.sort((a, b) => b.event.max_distance_m - a.event.max_distance_m)[0];
  if (detour) {
    const { bus, event } = detour;
    const second = Math.min((event.peak?.at_s ?? (event.start_s + event.end_s) / 2), event.end_s - 0.01);
    jumps.push({ id: "detour", label: "Объезд маршрута", second: second + PRESENTATION_BUFFER_S,
      vehicleId: bus.vehicle_id,
      focus: event.peak?.position ?? bus.packets.find((_, i) => bus.mx[i] >= second)?.observation.position,
      extent: event.peak && [event.peak.position, event.peak.plan_position] });
  }
  return jumps;
}

export function Workspace({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <PanelProvider>
        <Shell>{children}</Shell>
      </PanelProvider>
    </SessionProvider>
  );
}
function Shell({ children }: { children: ReactNode }) {
  const page = demoPage(usePathname());
  const { active: panel, close, open } = usePanels();
  const {
    cameraMode,
    setCameraMode,
    altitude,
    setAltitude,
    setOverlay,
    overlay,
    run,
    cursor,
    duration,
    selected,
    setSelected,
    setFocus,
    transport,
    setTransport,
    togglePlayback,
    qaError,
    selectedRows,
    datasetId,
    setDatasetId,
    simBundle,
    atmosphere,
    setAtmosphere,
    showPlan,
    setShowPlan,
    showGps,
    setShowGps,
    setRouteFilter,
    showQaTruth,
    setShowQaTruth,
    showDevTools,
    setShowDevTools,
    simLoading,
    simError,
    playbackRate,
    setPlaybackRate,
    fps,
  } = useSession();
  const [layersOpen, setLayersOpen] = useState(false);
  const [stopSelection, setStopSelection] = useState<{ runId: string; stopId: string } | null>(null);
  const layersMenuRef = useRef<HTMLDivElement>(null);
  const layersButtonRef = useRef<HTMLButtonElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  const stops = useMemo(() => collectStops(simBundle?.routes ?? []), [simBundle]);
  const selectedStop = stopSelection?.runId === simBundle?.run_id
    ? stops.find((stop) => stop.id === stopSelection?.stopId) : undefined;

  useEffect(() => {
    if (!layersOpen) return;
    function handlePointerDown(event: PointerEvent) {
      if (!layersMenuRef.current?.contains(event.target as Node)) {
        setLayersOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setLayersOpen(false);
      layersButtonRef.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [layersOpen]);
  const selectOnMap = useCallback(
    (id: string) => {
      setSelected(id);
      if (cameraMode !== "3F" && page !== "/trips") open("vehicle");
    },
    [setSelected, open, cameraMode, page],
  );
  const clearSelection = useCallback(() => {
    if (cameraMode !== "3F" && page !== "/trips") setSelected("");
  }, [cameraMode, page, setSelected]);
  const overview = useRef<CameraMode>("3D");
  const previousPage = useRef(page);
  useEffect(() => {
    if (cameraMode !== "3F") overview.current = cameraMode;
    if (cameraMode === "3F" && (page === "/trips" || (page === "/simulator" && page !== previousPage.current)))
      setCameraMode(overview.current);
    previousPage.current = page;
  }, [cameraMode, page, setCameraMode]);
  function switchCamera(mode: CameraMode) {
    if (mode === "3F") {
      if (cameraMode !== "3F") overview.current = cameraMode;
      close();
    }
    setCameraMode(mode);
  }
  function chooseStop(stop: MapStop | undefined, locateStop: boolean) {
    setStopSelection(stop && simBundle ? { runId: simBundle.run_id, stopId: stop.id } : null);
    if (!stop) return;
    open("stops");
    if (locateStop || cameraMode === "3F") {
      if (cameraMode === "3F") setCameraMode("3D");
      setRouteFilter("");
      setFocus({ position: stop.position });
    }
  }
  const current = lastPoint(selectedRows ?? [], cursor);
  const canFollow = Boolean(selected && current) && page !== "/trips";
  function locate() {
    setFocus({ position: current ? coordinate(current) : simBundle?.center ?? [73.4384, 61.2545] });
  }

  const jumps = useMemo(
    () =>
      simBundle && simBundle.id !== "import"
        ? showcaseJumps(simBundle)
        : [],
    [simBundle],
  );

  const currentClock = useMemo(() => {
    const raw =
      run.start !== undefined
        ? displayTime(run.start + cursor * 1000)
        : simulationTime(run.scenario, cursor);
    return raw.slice(0, 5);
  }, [run.start, run.scenario, cursor]);

  const verdicts = useMemo(() => {
    let passed = 0, failed = 0;
    for (const trip of simBundle?.trips ?? []) {
      if (trip.end_s > cursor) continue;
      if (trip.math.verdict === "pass") passed++;
      else failed++;
    }
    return { passed, failed };
  }, [simBundle, cursor]);

  const activeRate = playbackRate;
  const showMonitoringDock =
    page === "/monitoring" &&
    run.source === "simulation";
  useEffect(() => {
    const shell = workspaceRef.current;
    const dock = dockRef.current;
    if (!showMonitoringDock || !shell || !dock) return;
    const update = () => shell.style.setProperty("--sim-dock-clearance",
      `${Math.ceil(window.innerHeight - dock.getBoundingClientRect().top) + 10}px`);
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      shell.style.removeProperty("--sim-dock-clearance");
    };
  }, [showMonitoringDock]);

  const tripDateLabel = useMemo(() => {
    const parsed = Date.parse(simBundle?.meta.start_at ?? "");
    if (!Number.isFinite(parsed)) return "";
    return new Intl.DateTimeFormat("ru-RU", {
      timeZone: "Asia/Yekaterinburg",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(parsed));
  }, [simBundle]);

  return (
    <div className="workspace" ref={workspaceRef}>
      <MapScene
        page={page}
        stops={stops}
        selectedStop={panel === "stops" ? selectedStop : undefined}
        onStopSelect={(id) => chooseStop(stops.find((stop) => stop.id === id), false)}
        onVehicleSelect={selectOnMap}
        onMapClear={clearSelection}
      />
      <header className="topbar">
        <div className="top-controls">
          <div
            className="glass pill-switch"
            role="group"
            aria-label="Источник данных"
          >
            {datasetOptions.map(([id, label]) => id === "local" ? (
              <Link key={id} href="/simulator" aria-current={simBundle?.id === "local" ? "true" : undefined}
                onClick={() => open("simulator", "/simulator")}>{label}</Link>
            ) : (
              <button
                key={id}
                type="button"
                aria-label={label}
                aria-pressed={datasetId === id}
                disabled={simLoading && datasetId === id}
                onClick={() => setDatasetId(id)}
              >
                {id === "surgut-showcase" ? <span><span className="dataset-city">Сургут · </span>Обзор</span>
                  : <span>100 <span className="dataset-vehicles">автобусов</span><span className="dataset-compact">авт.</span></span>}
              </button>
            ))}
          </div>
          <div
            className="glass pill-switch atmosphere-switch"
            role="group"
            aria-label="Атмосфера карты"
          >
            {atmosphereOptions.map(([preset, label, Icon]) => (
              <button
                key={preset}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={atmosphere === preset}
                onClick={() => setAtmosphere(preset)}
              >
                <Icon size={13} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
        <nav
          className="glass navigation"
          aria-label="Разделы"
          style={
            {
              "--active-tab": Math.max(
                0,
                navigation.findIndex(([href]) => href === page),
              ),
            } as CSSProperties
          }
        >
          <span className="navigation-capsule" aria-hidden="true" />
          {navigation.map(([href, title]) => (
            <Link
              key={href}
              href={href}
              aria-current={page === href ? "page" : undefined}
              onClick={() => {
                const target = defaultPanel(href);
                if (target) open(target, href);
                setLayersOpen(false);
              }}
            >
              {title}
            </Link>
          ))}
        </nav>
        <div className="top-actions">
          {canFollow && (
            <button
              type="button"
              className={
                "glass capsule drone-btn" +
                (cameraMode === "3F" ? " active" : "")
              }
              aria-pressed={cameraMode === "3F"}
              aria-label="За автобусом"
              onClick={() =>
                switchCamera(cameraMode === "3F" ? overview.current : "3F")
              }
            >
              <Video size={15} aria-hidden="true" />
              <span>За автобусом</span>
            </button>
          )}
          {isDemo ? (
            <span className="glass capsule" title="Воспроизведение сохранённых прогонов SIM v2">Демо SIM</span>
          ) : page === "/simulator" ? (
            <button
              type="button"
              className="glass capsule"
              aria-label="Сценарии"
              onClick={() => setOverlay("library")}
            >
              <Layers3 size={16} />
              <span>Сценарии</span>
            </button>
          ) : page === "/trips" && tripDateLabel ? (
            <span className="glass capsule">
              <Clock3 size={16} />
              <span className="trip-date-label">{tripDateLabel}</span>
            </span>
          ) : page !== "/trips" ? (
            <button
              type="button"
              className="glass capsule"
              aria-label="Загрузить GPS-трек"
              onClick={() => setOverlay("import")}
            >
              <Upload size={15} />
              <span>Трек</span>
            </button>
          ) : null}
          <div className="layers-menu" ref={layersMenuRef}>
            <button
              type="button"
              ref={layersButtonRef}
              className={
                "glass capsule layers-btn" +
                (layersOpen || showQaTruth || showDevTools ? " active" : "")
              }
              aria-expanded={layersOpen}
              aria-haspopup="dialog"
              aria-controls="map-layer-settings"
              onClick={() => setLayersOpen((open) => !open)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>Слои</span>
            </button>
            {layersOpen && (
              <div
                className="glass layers-popover"
                role="dialog"
                id="map-layer-settings"
                aria-label="Настройки слоёв карты"
              >
                <label className="layers-toggle-row">
                  <span><b>План маршрута</b><small>Линии плана на карте</small></span>
                  <input type="checkbox" className="glass-toggle" checked={showPlan}
                    onChange={(event) => setShowPlan(event.target.checked)} />
                </label>
                <label className="layers-toggle-row">
                  <span><b>GPS-трек</b><small>Доставленные точки выбранного автобуса</small></span>
                  <input type="checkbox" className="glass-toggle" checked={showGps}
                    onChange={(event) => setShowGps(event.target.checked)} />
                </label>
                <label className="layers-toggle-row">
                  <span>
                    <b>Эталон маршрута</b>
                    <small>Траектория SIM для сверки QA</small>
                  </span>
                  <input
                    type="checkbox"
                    className="glass-toggle"
                    disabled={!simBundle || simBundle.id === "import"}
                    checked={showQaTruth && simBundle?.id !== "import"}
                    onChange={(e) => setShowQaTruth(e.target.checked)}
                  />
                </label>
                <label className="layers-toggle-row">
                  <span>
                    <b>Диагностика и FPS</b>
                    <small>Показать частоту кадров и тех. данные</small>
                  </span>
                  <input
                    type="checkbox"
                    className="glass-toggle"
                    checked={showDevTools}
                    onChange={(e) => setShowDevTools(e.target.checked)}
                  />
                </label>
                {!!qaError && showQaTruth && <p role="alert">{qaError}</p>}
                {showDevTools && (
                  <div className="layers-dev-readout">
                    <span>Кадров в секунду</span>
                    <b>{fps > 0 ? `${fps} FPS` : "—"}</b>
                    {simBundle && <>
                      <span>Время прогона</span><b>{displayTime(run.start! + cursor * 1000)}</b>
                      <span>Оценка движения</span><b>Буфер {PRESENTATION_BUFFER_S} с</b>
                      <label className="replay-key"><span>Ключ прогона</span><input readOnly value={simBundle.run_id}
                        onFocus={(event) => event.target.select()} aria-label="Ключ прогона" /></label>
                    </>}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>
      <main
        className={
          "page-content " +
          page.slice(1) +
          (showMonitoringDock ? " has-sim-dock" : "")
        }
      >
        {simLoading && page !== "/simulator" && <p className="glass initial-run-error" role="status">{isDemo ? "Загрузка прогона…" : "SIM рассчитывает прогон…"}</p>}
        {simError && !simBundle && !simLoading && <p className="glass initial-run-error" role="alert">{simError}</p>}
        {children}
        <StopPanel stops={stops} selected={selectedStop} onChoose={(stop) => chooseStop(stop, true)} />
        <MapPanel id="legend">
          <div className="legend" aria-label="Обозначения маршрута">
            <span>
              <i />
              План
            </span>
            <span>
              <i />
              GPS-трек · короткие участки оценены
            </span>
            <span>
              <i />
              Сход
            </span>
            <span>
              <i />
              Расстояние до плана
            </span>
          </div>
        </MapPanel>
      </main>
      {showMonitoringDock && (
        <section
          className="glass sim-dock"
          aria-label="Управление воспроизведением"
          ref={dockRef}
        >
          <div className="sim-dock-main">
            <button
              type="button"
              className="primary sim-dock-play"
              aria-label={transport.playing ? "Пауза" : "Воспроизвести"}
              onClick={togglePlayback}
            >
              {transport.playing ? (
                <Pause size={16} fill="currentColor" />
              ) : (
                <Play size={16} fill="currentColor" />
              )}
            </button>
            <div className="sim-dock-clock">
              <b>{currentClock}</b>
              <small>
                {simBundle
                  ? `${simBundle.meta.vehicles} авт. · ${simBundle.meta.trips} рейсов`
                  : "Городская сеть"}
              </small>
              {simBundle && <small role="status">Зачёт {verdicts.passed} · Незачёт {verdicts.failed}</small>}
            </div>
            <div className="sim-dock-scrubber">
              <input
                type="range"
                aria-label="Время на линии"
                min={0}
                max={duration}
                step={1}
                value={Math.min(duration, Math.round(cursor))}
                onChange={(e) =>
                  setTransport({
                    seconds: Number(e.target.value),
                    playing: false,
                  })
                }
              />
            </div>
            <div
              className="sim-dock-speeds"
              role="group"
              aria-label="Скорость воспроизведения"
            >
              {speedPresets.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  aria-pressed={activeRate === rate}
                  onClick={() => setPlaybackRate(rate)}
                >
                  ×{rate}
                </button>
              ))}
            </div>
          </div>
          {(jumps.length > 0 || simError) && (
            <div className="sim-dock-sub">
              {jumps.length > 0 && (
                <div className="sim-dock-jumps" role="group" aria-label="Ключевые моменты">
                  {jumps.map((jump) => (
                    <button
                      key={jump.id}
                      type="button"
                      className="sim-jump-chip"
                      onClick={() => {
                        if (jump.vehicleId) setSelected(jump.vehicleId);
                        if (jump.focus) setFocus({ position: jump.focus, extent: jump.extent });
                        if (jump.id === "detour") {
                          setRouteFilter("");
                          setShowGps(true);
                          setShowPlan(true);
                          if (cameraMode === "3F") switchCamera("3D");
                        }
                        setTransport({ seconds: jump.second, playing: jump.id !== "detour" });
                      }}
                    >
                      {jump.label}
                    </button>
                  ))}
                </div>
              )}
              {simError && (
                <span className="sim-dock-error" role="alert">
                  {simError}
                </span>
              )}
            </div>
          )}
        </section>
      )}
      <aside className="map-tools" aria-label="Управление картой">
        <CameraPicker
          mode={cameraMode}
          onChange={switchCamera}
          canFollow={canFollow}
        />
        {cameraMode === "3F" && (
          <button
            type="button"
            className="glass back-to-map"
            onClick={() => switchCamera(overview.current)}
          >
            К карте
          </button>
        )}
        <div className="glass tool-pair">
          <button
            className="tool"
            disabled={cameraMode === "3F" || altitude <= 30}
            onClick={() => setAltitude(Math.max(30, altitude - 15))}
            aria-label="Приблизить"
          >
            <Plus size={20} />
          </button>
          <button
            className="tool"
            disabled={cameraMode === "3F" || altitude >= 90}
            onClick={() => setAltitude(Math.min(90, altitude + 15))}
            aria-label="Отдалить"
          >
            <Minus size={20} />
          </button>
        </div>
        <button
          className="glass tool"
          onClick={locate}
          disabled={cameraMode === "3F"}
          aria-label="Показать выбранное на карте"
        >
          <LocateFixed size={20} />
        </button>
        {cameraMode !== "3F" && (
          <output className="altitude" aria-label="Высота камеры">
            {altitude} м
          </output>
        )}
      </aside>
      {overlay === "import" && <ImportDialog />}
      {overlay === "library" && <ScenarioLibrary />}
    </div>
  );
}
