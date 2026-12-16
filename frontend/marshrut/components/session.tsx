"use client";

import { demoBase, isDemo, savedDemo } from "@/lib/demo";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  coordinate,
  defaultScenario,
  observedEvent,
  type Coordinate,
  type Fleet,
  type PlaybackPoint,
  type Report,
  type Scenario,
} from "@/lib/telemetry";
import {
  classifyStatus,
  freshness,
  reliableSamples,
  routeMeasure,
} from "@/lib/vehicle-status";
import {
  activeSimTrips, currentRouteDistance, hydrateRun, PRESENTATION_BUFFER_S, simBundleToSessionData, simBusToReport, simTripRows, tripPosition, truthRows,
} from "@/lib/sim-adapter";
import { replaySecond, resumeSecond, type ReplayClock } from "@/lib/replay-clock";
import { DEFAULT_BUS_MODEL_ID, type BusFrontAxis, type BusModelPreset } from "@/lib/bus-models";
import type {
  AtmospherePreset,
  SimBundle,
  SimBusTrip,
  SimCartography,
  SimDatasetId,
  SimRun,
  SimTruth,
} from "@/lib/sim-types";

type Run = {
  scenario: Scenario;
  fleet: Fleet;
  start?: number;
  source: "loading" | "simulation" | "import";
};
export type CameraMode = "2D" | "3D" | "3F";
type Transport = { seconds: number; playing: boolean };
type Focus = { position: Coordinate; extent?: Coordinate[] };
type Snapshot = { key: string; second: number; playing: boolean; rate: number; at: number; selected?: string; tripId?: string };
const sessionKey = "marshrut.replay.v2";
const mapViewKey = "marshrut.map-view.v1";
const pendingJobKey = "marshrut.pending-job.v2";
type PendingJob = { id: string; body?: string };

function readPendingJob(): PendingJob | null {
  try { return JSON.parse(sessionStorage.getItem(pendingJobKey) ?? "null"); } catch { return null; }
}

function savePendingJob(job: PendingJob | null) {
  try {
    if (job) sessionStorage.setItem(pendingJobKey, JSON.stringify(job));
    else sessionStorage.removeItem(pendingJobKey);
  } catch {}
}

async function startJob(job: PendingJob, signal: AbortSignal): Promise<SimRun> {
  if (job.body !== undefined) {
    const response = await fetch("/api/sim/run", {
      method: "POST", headers: { "X-Marshrut-Job": job.id, Prefer: "respond-async" },
      body: job.body, signal,
    });
    if (response.status !== 202) {
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "Расчёт не выполнен.");
      return value as SimRun;
    }
    await response.json();
  }
  return resumeJob(job.id, signal);
}

async function resumeJob(job: string, signal: AbortSignal): Promise<SimRun> {
  const url = "/api/sim/run?job=" + encodeURIComponent(job);
  for (let retries = 0;; retries++) {
    const response = await fetch(url, { signal });
    if (response.status !== 202 && !(response.status === 404 && retries < 4)) {
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "Не удалось восстановить расчёт.");
      return value as SimRun;
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
    signal.throwIfAborted();
  }
}

const emptyReport: Report = { stops: [], detected: [], passed: false, reasons: [] };

function readSnapshot(): Snapshot | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) ?? "null");
    if (!value || !/^[a-f0-9]{64}$/.test(value.key) ||
        ![value.second, value.at, value.rate].every(Number.isFinite)) return null;
    return value;
  } catch {
    return null;
  }
}

async function getJson<T>(url: string, options: RequestInit) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    throw new Error(info.error ?? `Ошибка сервера (HTTP ${response.status}).`);
  }
  return response.json() as Promise<T>;
}

function computeSimBusStatus(
  bus: SimBusTrip | undefined,
  points: PlaybackPoint[],
  cursor: number,
  report: Report,
  routeCoords: Coordinate[],
  displayAt: number,
) {
  const observed = observedEvent(points, cursor);
  const accepted = reliableSamples(points, cursor, report.detected);
  const last = accepted.at(-1);
  const raw = observed.at(-1);
  const age = last ? Math.max(0, cursor - last.second) : null;
  const quality = !last
    ? "Нет GPS"
    : age! > freshness
      ? "Данные устарели"
      : raw && raw.timestamp !== last.timestamp
        ? "Позиция не подтверждена"
        : null;
  const hasShape = routeCoords.length >= 2;
  const departure = bus ? currentRouteDistance(bus, displayAt, cursor)?.meters ?? null : null;
  const now = last
    ? Date.parse(last.timestamp) + (cursor - last.second) * 1000
    : null;
  const progress =
    last && hasShape ? routeMeasure(coordinate(last), routeCoords) : 0;
  const confirmed = report.stops
    .filter(
      (stop) => stop.actual && now !== null && Date.parse(stop.actual) <= now,
    )
    .at(-1);
  const next = report.stops.find(
    (stop) =>
      (!hasShape || routeMeasure(stop.position, routeCoords) > progress + 8) &&
      (!stop.actual || now === null || Date.parse(stop.actual) > now),
  );
  const eta =
    !quality &&
    last &&
    now !== null &&
    next &&
    hasShape &&
    departure === null &&
    last.speed_kmh >= 1
      ? now +
        ((routeMeasure(next.position, routeCoords) - progress) /
          (last.speed_kmh / 3.6)) *
          1000
      : null;
  const delta =
    eta !== null && next
      ? Math.round((eta - Date.parse(next.planned)) / 1000)
      : null;
  return {
    last,
    raw,
    age,
    next,
    eta,
    confirmed,
    departure,
    quality,
    ...classifyStatus(quality, departure, delta),
  };
}

function useSessionState() {
  const [draft, setDraft] = useState(defaultScenario);
  const [run, setRun] = useState<Run>({ scenario: defaultScenario, fleet: {}, source: "loading" });
  const [selected, selectVehicle] = useState("");
  const [chosenTripId, setTripIdState] = useState("");
  const [transport, setTransportState] = useState<Transport>({ seconds: 0, playing: false });
  const clock = useRef<ReplayClock>({ second: 0, at: 0, rate: 2, playing: false, limit: 0 });
  const getReplaySecond = useCallback((now = performance.now()) => replaySecond(clock.current, now), []);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>("3D");
  const [eventId, setEventId] = useState("");
  const [altitude, setAltitude] = useState(90);
  const [overlay, setOverlay] = useState<"import" | "library" | null>(null);

  const [datasetId, setDatasetIdState] =
    useState<SimDatasetId>("surgut-showcase");
  const [simBundle, setSimBundle] = useState<SimBundle | null>(null);
  const [cartography, setCartography] = useState<SimCartography | null>(null);
  const [atmosphere, setAtmosphere] = useState<AtmospherePreset>("day");
  const [showPlan, setShowPlan] = useState(true);
  const [showGps, setShowGps] = useState(true);
  const [routeFilter, setRouteFilter] = useState("");
  const [showQaTruth, setShowQaTruth] = useState(false);
  const [qaResult, setQaResult] = useState<SimTruth | null>(null);
  const [qaError, setQaError] = useState("");
  const [showDevTools, setShowDevTools] = useState(false);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState("");
  const [playbackRate, setRateState] = useState(2);
  const [fps, setFps] = useState(0);
  const [mapViewReady, setMapViewReady] = useState(false);

  useEffect(() => {
    try {
      const view = JSON.parse(sessionStorage.getItem(mapViewKey) ?? "null");
      if (view) {
        if (view.cameraMode === "2D" || view.cameraMode === "3D" || view.cameraMode === "3F") {
          setCameraMode(view.cameraMode);
        }
        if (view.atmosphere === "day" || view.atmosphere === "dusk" || view.atmosphere === "night") {
          setAtmosphere(view.atmosphere);
        }
        if (Number.isFinite(view.altitude)) setAltitude(view.altitude);
        if (typeof view.routeFilter === "string") setRouteFilter(view.routeFilter);
        if (typeof view.showPlan === "boolean") setShowPlan(view.showPlan);
        if (typeof view.showGps === "boolean") setShowGps(view.showGps);
      }
    } catch {}
    setMapViewReady(true);
  }, []);

  useEffect(() => {
    if (!mapViewReady) return;
    try {
      sessionStorage.setItem(mapViewKey, JSON.stringify({ cameraMode, atmosphere, altitude, routeFilter, showPlan, showGps }));
    } catch {}
  }, [mapViewReady, cameraMode, atmosphere, altitude, routeFilter, showPlan, showGps]);

  const [defaultBusModelId, setDefaultBusModelId] =
    useState(DEFAULT_BUS_MODEL_ID);
  const [busModelOverrides, setBusModelOverrides] = useState<
    Record<string, string>
  >({});
  const [customBusModels, setCustomBusModels] = useState<BusModelPreset[]>([]);
  const customModelUrls = useRef<string[]>([]);

  useEffect(() => {
    const urls = customModelUrls.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, []);

  const setBusModelForVehicle = useCallback(
    (vehicleId: string, modelId: string | null) => {
      setBusModelOverrides((prev) => {
        if (modelId === null) {
          if (!(vehicleId in prev)) return prev;
          const next = { ...prev };
          delete next[vehicleId];
          return next;
        }
        return { ...prev, [vehicleId]: modelId };
      });
    },
    [],
  );

  const registerCustomBusModel = useCallback(
    (file: File, targetVehicleId: string | undefined, front: BusFrontAxis) => {
      const url = URL.createObjectURL(file);
      customModelUrls.current.push(url);
      const cleanName =
        file.name.replace(/\.(glb|gltf)$/i, "").trim() || "Своя 3D-модель";
      const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const preset: BusModelPreset = {
        id,
        name: cleanName,
        url,
        description: `Загружено из Blender (${file.name})`,
        isCustom: true,
        front,
      };
      setCustomBusModels((prev) => [...prev, preset]);
      if (targetVehicleId) {
        setBusModelForVehicle(targetVehicleId, id);
      } else {
        setDefaultBusModelId(id);
        setBusModelOverrides({});
      }
      return id;
    },
    [setBusModelForVehicle],
  );

  const runningRequest = useRef<AbortController | null>(null);
  const runKey = useRef<string | null>(null);
  const selectedRef = useRef("");
  const chosenTripRef = useRef("");
  const pendingJob = useRef<string | null>(null);
  const saveSnapshot = useCallback(() => {
    if (!runKey.current) return;
    const state = clock.current;
    const at = Date.now();
    const snapshot: Snapshot = {
      key: runKey.current, second: getReplaySecond(), playing: state.playing,
      rate: state.rate, at, selected: selectedRef.current, tripId: chosenTripRef.current,
    };
    try { sessionStorage.setItem(sessionKey, JSON.stringify(snapshot)); } catch {}
  }, [getReplaySecond]);

  const setSelected = useCallback((id: string) => {
    selectedRef.current = id;
    selectVehicle(id);
    chosenTripRef.current = "";
    setTripIdState("");
    saveSnapshot();
  }, [saveSnapshot]);

  const setChosenTripId = useCallback((id: string) => {
    chosenTripRef.current = id;
    setTripIdState(id);
    saveSnapshot();
  }, [saveSnapshot]);

  const setTransport = useCallback(({ seconds, playing }: Transport) => {
    const state = clock.current;
    state.second = Math.max(0, Math.min(state.limit, seconds));
    state.at = performance.now();
    state.playing = playing && state.second < state.limit;
    setTransportState({ seconds: state.second, playing: state.playing });
    saveSnapshot();
  }, [saveSnapshot]);

  const togglePlayback = useCallback(() => {
    const second = getReplaySecond();
    const state = clock.current;
    setTransport({ seconds: second >= state.limit ? 0 : second, playing: !state.playing });
  }, [getReplaySecond, setTransport]);

  const setPlaybackRate = useCallback((rate: number) => {
    clock.current.second = getReplaySecond();
    clock.current.at = performance.now();
    clock.current.rate = rate;
    setRateState(rate);
    saveSnapshot();
  }, [getReplaySecond, saveSnapshot]);

  useEffect(() => {
    if (!transport.playing) return;
    const timer = window.setInterval(() => {
      const seconds = getReplaySecond();
      if (seconds >= clock.current.limit) setTransport({ seconds, playing: false });
      else setTransportState({ seconds, playing: true });
    }, 250);
    return () => window.clearInterval(timer);
  }, [getReplaySecond, setTransport, transport.playing]);

  // Sync atmosphere dataset attribute & color-scheme on <html>
  useEffect(() => {
    document.documentElement.dataset.atmosphere = atmosphere;
    document.documentElement.style.colorScheme =
      atmosphere === "day" ? "light" : "dark";
  }, [atmosphere]);

  // Fetch Surgut 3D cartography once on mount
  useEffect(() => {
    const controller = new AbortController();
    fetch(demoBase + "/sim-data/surgut-cartography.json", { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<SimCartography>;
      })
      .then((data) => {
        if (!controller.signal.aborted) setCartography(data);
      })
      .catch(() => {
        // Cartography is optional enhancement; ignore abort or offline fallback
      });
    return () => controller.abort();
  }, []);

  const applySimBundle = useCallback((bundle: SimBundle, saved: Snapshot | null) => {
    const data = simBundleToSessionData(bundle);
    const source = bundle.id === "import" ? "import" : "simulation";
    const limit = bundle.meta.duration_s;
    const rate = saved?.rate ?? clock.current.rate;
    const seconds = source === "import" ? limit : saved
      ? resumeSecond(saved.second, saved.playing, rate, saved.at, Date.now(), limit)
      : data.initialCursor;
    const selectedId = saved?.selected === "" ? "" :
      saved?.selected && data.fleet[saved.selected] ? saved.selected : data.initialSelected;

    setSimBundle(bundle);
    setRouteFilter((filter) => saved && bundle.routes.some((route) => route.route_id === filter) ? filter : "");
    setRun({ scenario: data.scenario, fleet: data.fleet, start: data.start, source });
    if (bundle.settings) setDraft(bundle.settings);
    setDatasetIdState(bundle.id === "import" ? "local" : bundle.id);

    runKey.current = bundle.run_id;
    clock.current.limit = limit;
    clock.current.rate = rate;
    setRateState(rate);
    setSelected(selectedId);
    const savedTrip = saved?.tripId;
    if (savedTrip && bundle.buses.some((trip) => trip.trip_id === savedTrip && trip.vehicle_id === selectedId)) {
      setChosenTripId(savedTrip);
    }
    setTransport({ seconds, playing: source === "simulation" && (saved?.playing ?? true) });
    const focusTime = source === "simulation" ? Math.max(0, seconds - PRESENTATION_BUFFER_S) : seconds;
    const trip = activeSimTrips(bundle, focusTime).get(selectedId);
    setFocus({ position: tripPosition(trip, focusTime) ?? bundle.center });
    setEventId("");
    setQaResult(null);
  }, [setChosenTripId, setSelected, setTransport]);

  const requestRun = useCallback(async (
    input: object | null,
    saved: Snapshot | null = null,
    resume: PendingJob | null = null,
  ) => {
    runningRequest.current?.abort();
    const previousJob = pendingJob.current;
    if (previousJob && previousJob !== resume?.id) {
      void fetch("/api/sim/run?job=" + previousJob, { method: "DELETE" }).catch(() => {});
    }
    const controller = new AbortController();
    runningRequest.current = controller;
    const job = isDemo ? null : resume ?? (saved ? null : { id: crypto.randomUUID(), body: JSON.stringify(input) });
    pendingJob.current = job?.id ?? null;
    if (job) savePendingJob(job.body && job.body.length > 128_000 ? { id: job.id } : job);
    setSimLoading(true);
    setSimError("");
    try {
      if (isDemo) {
        const preset = input && "preset" in input ? String(input.preset) : undefined;
        const result = await savedDemo(preset, saved?.key, controller.signal);
        if (controller.signal.aborted) return false;
        applySimBundle(hydrateRun(result), saved?.key === result.run_id ? saved : null);
        return true;
      }
      const result = job
        ? await startJob(job, controller.signal)
        : await getJson<SimRun>("/api/sim/run?key=" + saved!.key, { signal: controller.signal });
      if (controller.signal.aborted) return false;
      applySimBundle(hydrateRun(result), saved);
      return true;
    } catch (error) {
      if (!controller.signal.aborted) setSimError(error instanceof Error ? error.message : "Расчёт не выполнен.");
      return false;
    } finally {
      if (runningRequest.current === controller && !controller.signal.aborted) {
        pendingJob.current = null;
        savePendingJob(null);
        setSimLoading(false);
      }
    }
  }, [applySimBundle]);

  useEffect(() => {
    const startTimer = window.setTimeout(() => {
      const pending = !isDemo && readPendingJob();
      if (pending) void requestRun(null, null, pending);
      else void requestRun({ preset: "surgut-showcase" }, readSnapshot());
    }, 0);
    window.addEventListener("pagehide", saveSnapshot);
    return () => {
      window.clearTimeout(startTimer);
      runningRequest.current?.abort();
      window.removeEventListener("pagehide", saveSnapshot);
    };
  }, [requestRun, saveSnapshot]);

  const qaKey = showQaTruth && simBundle && simBundle.id !== "import" ? simBundle.run_id : null;
  useEffect(() => {
    if (!qaKey) return;
    const controller = new AbortController();
    setQaError("");
    getJson<SimTruth>(isDemo ? `${demoBase}/runs/${qaKey}/qa-ground-truth.json` : `/api/sim/qa?key=${qaKey}`, { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setQaResult(value); })
      .catch((error) => { if (!controller.signal.aborted) setQaError(error.message); });
    return () => controller.abort();
  }, [qaKey]);

  const duration = simBundle?.meta.duration_s ?? 0;
  const cursor = transport.seconds;
  const fleetIds = useMemo(() => Object.keys(run.fleet), [run.fleet]);
  const wholeSecond = Math.floor(cursor);
  const fleetTrips = useMemo(() => simBundle ? activeSimTrips(simBundle, wholeSecond) : new Map<string, SimBusTrip>(), [simBundle, wholeSecond]);
  const vehicleTrips = useMemo(() => simBundle?.buses.filter((trip) => trip.vehicle_id === selected) ?? [], [simBundle, selected]);
  const selectedSimBus = vehicleTrips.find((trip) => trip.trip_id === chosenTripId) ?? fleetTrips.get(selected || fleetIds[0]);
  const selectedRows = selectedSimBus ? simTripRows(selectedSimBus) : undefined;
  const selectedRoute = simBundle?.routes.find((route) => route.route_id === selectedSimBus?.route_id);
  const truth = useMemo(() => qaKey && qaResult?.run_id === qaKey
    ? truthRows(qaResult, selectedSimBus, run.start!) : undefined, [qaKey, qaResult, selectedSimBus, run.start]);

  const reportCursor = run.source === "import" ? Infinity : cursor;
  const qaEvents = qaKey && qaResult?.run_id === qaKey
    ? qaResult.ground_truth.find((trip) => trip.trip_id === selectedSimBus?.trip_id)?.executed_events
    : undefined;
  const report = useMemo(() => selectedSimBus
    ? simBusToReport(selectedSimBus, reportCursor) : emptyReport, [selectedSimBus, reportCursor]);
  const displayAt = run.source === "simulation" ? cursor - PRESENTATION_BUFFER_S : cursor;
  const status = useMemo(() => computeSimBusStatus(
    selectedSimBus, selectedRows ?? [], cursor, report, selectedRoute?.coordinates ?? [], displayAt,
  ), [selectedSimBus, selectedRows, cursor, report, selectedRoute, displayAt]);

  const start = useCallback(() => requestRun({ settings: draft }), [draft, requestRun]);
  const cancelRun = useCallback(() => {
    runningRequest.current?.abort();
    const job = pendingJob.current;
    pendingJob.current = null;
    savePendingJob(null);
    if (job) void fetch("/api/sim/run?job=" + job, { method: "DELETE" }).catch(() => {});
    setSimLoading(false);
  }, []);
  const setDatasetId = useCallback((id: SimDatasetId) => {
    if (id !== "local") void requestRun({ preset: id });
  }, [requestRun]);

  async function importRun(data: { fleet: Fleet }, route: string) {
    const points = Object.values(data.fleet).flat().map(({ vehicle_id, timestamp, latitude, longitude, speed_kmh, course }) => ({
      vehicle_id, timestamp, latitude, longitude, speed_kmh, course,
    }));
    const ok = await requestRun({ import: { points, route } });
    if (ok) setOverlay(null);
    return ok;
  }

  return {
    draft,
    setDraft,
    run,
    selected,
    setSelected,
    report,
    focus,
    setFocus,
    cameraMode,
    setCameraMode,
    eventId,
    setEventId,
    status,
    altitude,
    setAltitude,
    overlay,
    setOverlay,
    duration,
    cursor,
    fleetIds,
    transport,
    setTransport,
    togglePlayback,
    getReplaySecond,
    selectedSimBus,
    selectedRoute,
    selectedRows,
    vehicleTrips,
    fleetTrips,
    chosenTripId,
    setChosenTripId,
    truth,
    qaEvents,
    qaError,
    start,
    cancelRun,
    importRun,
    datasetId,
    setDatasetId,
    simBundle,
    cartography,
    atmosphere,
    setAtmosphere,
    showPlan,
    setShowPlan,
    showGps,
    setShowGps,
    routeFilter,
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
    setFps,
    defaultBusModelId,
    setDefaultBusModelId: (id: string) => {
      setDefaultBusModelId(id);
      setBusModelOverrides({});
    },
    busModelOverrides,
    setBusModelForVehicle,
    customBusModels,
    registerCustomBusModel,
  };
}

const Session = createContext<ReturnType<typeof useSessionState> | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  const state = useSessionState();
  return <Session.Provider value={state}>{children}</Session.Provider>;
}
export function useSession() {
  const value = useContext(Session);
  if (!value) throw new Error("Компонент должен быть внутри SessionProvider.");
  return value;
}
