"use client";

import { demoPage } from "@/lib/demo";

import {
  Activity,
  BusFront,
  ChartNoAxesCombined,
  FileText,
  IdCard,
  Layers3,
  List,
  MapPin,
  Play,
  Route,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

const panels = {
  fleet: { label: "Автобусы", icon: BusFront, size: "standard" },
  vehicle: { label: "Выбранный автобус", icon: IdCard, size: "standard" },
  telemetry: { label: "Телеметрия", icon: Activity, size: "medium" },
  diagnostics: { label: "Диагностика GPS", icon: Activity, size: "standard" },
  "scenario-events": { label: "События", icon: List, size: "standard" },
  events: { label: "События потока", icon: List, size: "wide" },
  legend: { label: "Легенда", icon: Layers3, size: "compact" },
  simulator: { label: "Симулятор", icon: SlidersHorizontal, size: "settings" },
  playback: { label: "Воспроизведение", icon: Play, size: "wide" },
  stops: { label: "Остановки", icon: MapPin, size: "standard" },
  "plan-fact": { label: "План-факт", icon: Route, size: "analytics" },
  report: { label: "Отчёт о рейсе", icon: FileText, size: "report" },
  summary: {
    label: "Сводка рейса",
    icon: ChartNoAxesCombined,
    size: "summary",
  },
} as const;

export type PanelId = keyof typeof panels;
export function defaultPanel(page: string): PanelId | null {
  if (page === "/simulator") return "simulator";
  if (page === "/trips") return "report";
  return null;
}

type PanelState = {
  page: string;
  active: PanelId | null;
  pending?: { page: string; id: PanelId };
};
type PanelPreferences = {
  query: string;
  fleetFilter: "all" | "events" | "offline";
  reportTab: "events" | "stops";
  departureIndex: number;
};
type PanelControls = {
  active: PanelId | null;
  open: (id: PanelId, destination?: string) => void;
  close: () => void;
  preferences: PanelPreferences;
  updatePreferences: (change: Partial<PanelPreferences>) => void;
};
const PanelContext = createContext<PanelControls | null>(null);

export function PanelProvider({ children }: { children: ReactNode }) {
  const page = demoPage(usePathname());
  const [state, setState] = useState<PanelState>({ page, active: defaultPanel(page) });
  const [preferences, setPreferences] = useState<PanelPreferences>({
    query: "",
    fleetFilter: "all",
    reportTab: "events",
    departureIndex: 0,
  });
  function updatePreferences(change: Partial<PanelPreferences>) {
    setPreferences((previous) => ({ ...previous, ...change }));
  }
  let active = state.active;
  if (state.page !== page) {
    // Явный переход из карточки автобуса может открыть отчёт на новой странице.
    active = state.pending?.page === page ? state.pending.id : defaultPanel(page);
    setState({ page, active });
  }

  const open = useCallback(
    (id: PanelId, destination = page) => {
      setState((previous) =>
        destination === page
          ? { page, active: id }
          : { ...previous, pending: { page: destination, id } },
      );
    },
    [page],
  );

  const close = useCallback(() => {
    if (!active) return;
    setState({ page, active: null });
    (
      document.getElementById("panel-trigger-" + active) ??
      document.querySelector<HTMLButtonElement>(".bus-callout")
    )?.focus({ preventScroll: true });
  }, [active, page]);

  useEffect(() => {
    if (!active) return;
    function handleEscape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      close();
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [active, close]);

  return (
    <PanelContext.Provider
      value={{ active, open, close, preferences, updatePreferences }}
    >
      {children}
    </PanelContext.Provider>
  );
}

export function usePanels() {
  const context = useContext(PanelContext);
  if (!context) throw new Error("Панели должны быть внутри PanelProvider.");
  return context;
}

export function PanelRail({
  ids,
  alert,
  playing,
}: {
  ids: readonly PanelId[];
  alert?: boolean;
  playing?: boolean;
}) {
  const { active, open, close } = usePanels();
  return (
    <aside className="panel-rail" aria-label="Панели карты">
      {ids.map((id) => {
        const { icon: Icon, label } = panels[id];
        const status =
          id === "events" && alert
            ? "Есть тревожные события"
            : id === "playback" && playing
              ? "Идёт прогон"
              : "";
        return (
          <div className="panel-trigger-wrap" key={id}>
            <button
              type="button"
              id={"panel-trigger-" + id}
              className="glass panel-trigger"
              aria-label={label}
              aria-expanded={active === id}
              aria-controls={"map-panel-" + id}
              aria-describedby={status ? "panel-status-" + id : undefined}
              onClick={() => (active === id ? close() : open(id))}
            >
              <Icon size={20} aria-hidden="true" />
              {status && (
                <i className={"panel-signal " + id} aria-hidden="true" />
              )}
            </button>
            {status && (
              <span id={"panel-status-" + id} className="sr-only">
                {status}
              </span>
            )}
            <span className="panel-tooltip" aria-hidden="true">
              {label}
            </span>
          </div>
        );
      })}
    </aside>
  );
}

export function MapPanel({
  id,
  children,
  footer,
}: {
  id: PanelId;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { active, close } = usePanels();
  const heading = useRef<HTMLHeadingElement>(null);
  const isOpen = active === id;
  const { label, size } = panels[id];

  useLayoutEffect(() => {
    if (isOpen) heading.current?.focus({ preventScroll: true });
  }, [isOpen]);

  // Inert применяется сразу, пока CSS завершает исчезновение панели.
  return (
    <section
      className={"glass map-panel map-panel-" + size}
      id={"map-panel-" + id}
      aria-labelledby={"map-panel-title-" + id}
      aria-hidden={!isOpen}
      inert={!isOpen}
      data-open={isOpen}
    >
      <header className="map-panel-header">
        <h2 id={"map-panel-title-" + id} tabIndex={-1} ref={heading}>
          {label}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Закрыть"
          onClick={close}
        >
          <X size={18} />
        </button>
      </header>
      <div className="map-panel-content">{children}</div>
      {footer && <div className="map-panel-footer">{footer}</div>}
    </section>
  );
}
