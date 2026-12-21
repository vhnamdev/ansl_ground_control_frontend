"use client";

import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Activity,
  Gamepad2,
  ArrowLeftRight,
  HeartPulse,
  Radar,
  Route,
  UsersRound,
  Video,
  ChevronDown,
  ChevronUp,
  GripVertical,
  RotateCcw,
  X,
} from "lucide-react";
import { useBackend, useFleet } from "@/lib/backend/store";
import { useGcs } from "@/lib/store";
import { useViewMode } from "@/lib/view-mode";
import { useI18n } from "@/lib/i18n";
import { currentTeleop } from "@/lib/backend/teleop";
import { notify } from "@/lib/toast";
import { OverlayModalContext } from "./ui";
import { BackendControl } from "./backend/control";
import { BackendCamera } from "./backend/camera";
import { BackendEvents } from "./backend/panels";
import { FleetMissions } from "./backend/fleet-missions";
import { MapRobotCards } from "./backend/map-robot-cards";
import { FlyDriveDashboard } from "./fly-drive-dashboard";
import { MissionProgress } from "./mission-progress";
import { EventsPanel } from "./events-panel";
import { TelemetryPanel } from "./telemetry-panel";
import { LidarPanel } from "./lidar-panel";
import { useDraggableOverlay, type PanelKind } from "./use-draggable-overlay";

const panels: {
  kind: PanelKind;
  label: string;
  short: string;
  icon: typeof X;
  move: string;
}[] = [
  {
    kind: "control",
    short: "Control",
    icon: Gamepad2,
    label: "Control",
    move: "Move Control panel",
  },
  {
    kind: "health",
    short: "Health",
    icon: HeartPulse,
    label: "Health",
    move: "Move Health panel",
  },
  {
    kind: "camera",
    short: "Camera",
    icon: Video,
    label: "Camera",
    move: "Move camera panel",
  },
  {
    kind: "lidar",
    short: "LiDAR",
    icon: Radar,
    label: "LiDAR",
    move: "Move LiDAR panel",
  },
  // Owner 2026-12-12: Single robot shows no live SLAM; the merged map is the Indoor map tab.
  {
    kind: "fleet",
    short: "Fleet",
    icon: Route,
    label: "Fleet missions",
    move: "Move Fleet missions panel",
  },
  {
    kind: "events",
    short: "Events",
    icon: Activity,
    label: "Mission progress & Events",
    move: "Move Events panel",
  },
  {
    kind: "cards",
    short: "Robots",
    icon: UsersRound,
    label: "Robot list",
    move: "Move Robot list panel",
  },
];
const defaults: Record<PanelKind, boolean> = {
  control: true,
  health: false,
  camera: true,
  lidar: true,
  slam: false,
  fleet: false,
  events: false,
  cards: true,
};
type Layout = {
  visible: Record<PanelKind, boolean>;
  collapsed: Partial<Record<PanelKind, boolean>>;
};
const sheetQuery = "(max-width: 767px), (max-height: 499px)";
const subscribe = (callback: () => void) => {
  const media = window.matchMedia(sheetQuery);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
};
const sheetSnapshot = () => window.matchMedia(sheetQuery).matches;

function MapPanel({
  kind,
  label,
  move,
  viewer,
  mapContainer,
  revision,
  visible,
  collapsed,
  sheet,
  zIndex,
  onFocus,
  onCollapse,
  onClose,
  onSwap,
  swapped,
  children,
  summary,
}: {
  kind: PanelKind;
  label: string;
  move: string;
  viewer: string;
  mapContainer: RefObject<HTMLDivElement | null>;
  revision: number;
  visible: boolean;
  collapsed: boolean;
  sheet: boolean;
  zIndex: number;
  onFocus: () => void;
  onCollapse: () => void;
  onClose: () => void;
  /** Camera panel only: swap it with the map (picture-in-picture). */
  onSwap?: () => void;
  swapped?: boolean;
  children: ReactNode;
  summary?: ReactNode;
}) {
  const tr = useI18n();
  const { overlay, style, className, handleProps } = useDraggableOverlay(
    kind,
    viewer,
    mapContainer,
    visible && !sheet,
    revision,
  );
  // Native CSS resize writes inline width/height; keep them per viewer and panel.
  const sizeKey = `ansl:map-panel-size:${viewer}:${kind}`;
  useEffect(() => {
    const el = mapContainer.current?.querySelector<HTMLElement>(
      `.workspace-map-panel[data-panel="${kind}"]`,
    );
    if (!el) return;
    let saved: { w: number; h: number } | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(sizeKey) ?? "null");
    } catch {}
    const ok = !sheet && !!saved && saved.w > 0 && saved.h > 0;
    el.style.width = ok ? `${saved!.w}px` : "";
    el.style.height = ok ? `${saved!.h}px` : "";
    el.toggleAttribute("data-sized", ok);
    if (sheet) return;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      if (!el.style.width || el.dataset.collapsed === "true") return;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height) return;
        try {
          localStorage.setItem(
            sizeKey,
            JSON.stringify({
              w: Math.round(box.width),
              h: Math.round(box.height),
            }),
          );
        } catch {}
        el.toggleAttribute("data-sized", true);
      }, 300);
    });
    observer.observe(el);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [mapContainer, kind, sizeKey, sheet, revision]);
  return (
    <section
      ref={overlay}
      className={`workspace-map-panel map-${kind === "cards" ? "robots" : kind}-overlay ${className}`}
      data-panel={kind}
      data-collapsed={collapsed}
      aria-label={tr(label)}
      hidden={!visible}
      style={sheet ? undefined : { ...style, zIndex }}
      onPointerDownCapture={onFocus}
      onFocusCapture={onFocus}
    >
      <div {...handleProps} aria-label={tr(move)}>
        <GripVertical size={14} aria-hidden="true" />
        <strong>{tr(label)}</strong>
        {onSwap && (
          <button
            type="button"
            aria-label={tr("Swap map and camera")}
            aria-pressed={!!swapped}
            title={tr("Swap map and camera")}
            onClick={onSwap}
          >
            <ArrowLeftRight size={16} />
          </button>
        )}
        <button
          type="button"
          aria-label={tr(collapsed ? "Expand panel" : "Collapse panel")}
          aria-expanded={!collapsed}
          onClick={onCollapse}
        >
          {collapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
        </button>
        <button type="button" aria-label={tr("Close panel")} onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      {summary}
      <div className="workspace-panel-content" hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

/** A single workspace owns the sensor mounts, preventing duplicate browser streams. */
const streamKinds: PanelKind[] = ["lidar", "slam"];

export function MapWorkspacePanels({
  mapContainer,
  onFocus,
}: {
  mapContainer: RefObject<HTMLDivElement | null>;
  onFocus: (id: string) => void;
}) {
  const tr = useI18n();
  const robots = useFleet();
  // GUI review T: the Commander view has no control panel, drive pad or keyboard teleop.
  const [view] = useViewMode();
  const commander = view === "commander";
  // Indoor tiles own the SLAM streams: the stream-holding map panels stay closed.
  const indoor = useGcs((s) => s.mapType) !== "outdoor";
  const selectedId = useGcs((s) => s.selectedId);
  const robot = robots.find((r) => r.id === selectedId) ?? robots[0];
  const backend = useBackend((s) => s.mode) === "backend";
  const viewer = useBackend((s) => s.principal?.subject) ?? "anonymous";
  const cameraAvailable = useBackend(
    (s) => !!s.registry[robot?.id]?.capabilities?.cameras.length,
  );
  const hasMission = useBackend(
    (s) => !!s.snapshots[robot?.id]?.state?.mission?.missionId,
  );
  const storageKey = `ansl:expanded-map-overlays:${viewer}`;
  const [stored, setStored] = useState<{ viewer: string; layout: Layout }>();
  const layout =
    stored?.viewer === viewer
      ? stored.layout
      : { visible: defaults, collapsed: {} };
  const [revision, setRevision] = useState(0);
  const [active, setActive] = useState<PanelKind | null>("control");
  const [stack, setStack] = useState<PanelKind[]>([]);
  const [stopTarget, setStopTarget] = useState<HTMLDivElement | null>(null);
  const sheet = useSyncExternalStore(subscribe, sheetSnapshot, () => false);
  useEffect(() => {
    const next: Layout = { visible: { ...defaults }, collapsed: {} };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (saved && typeof saved === "object") {
        for (const { kind } of panels) {
          if (typeof saved[kind] === "boolean")
            next.visible[kind] = saved[kind];
          if (typeof saved.collapsed?.[kind] === "boolean")
            next.collapsed[kind] = saved.collapsed[kind];
        }
      }
    } catch {
      /* Old or inaccessible storage falls back to safe defaults. */
    }
    const frame = requestAnimationFrame(() => {
      setStored({ viewer, layout: next });
      setActive(panels.find(({ kind }) => next.visible[kind])?.kind ?? null);
    });
    return () => cancelAnimationFrame(frame);
  }, [viewer, storageKey]);
  const save = (next: Layout) => {
    setStored({ viewer, layout: next });
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ ...next.visible, collapsed: next.collapsed }),
      );
    } catch {}
  };
  const showing = (kind: PanelKind) =>
    layout.visible[kind] && (!sheet || active === kind);
  // Picture-in-picture: the map stays mounted; CSS shrinks it to a corner tile (the map's
  // ResizeObserver calls map.resize()) and the camera panel fills the main area.
  const [swap, setSwap] = useState(false);
  const swapped = swap && showing("camera") && cameraAvailable;
  useEffect(() => {
    const el = mapContainer.current;
    if (!el) return;
    if (swapped) el.setAttribute("data-swap", "camera");
    else el.removeAttribute("data-swap");
    return () => el.removeAttribute("data-swap");
  }, [mapContainer, swapped]);
  const close = (kind: PanelKind) => {
    if (kind === "control") currentTeleop()?.interrupt();
    save({ ...layout, visible: { ...layout.visible, [kind]: false } });
    if (active === kind) setActive(null);
  };
  const toggle = (kind: PanelKind) => {
    if (showing(kind)) close(kind);
    else {
      save({ ...layout, visible: { ...layout.visible, [kind]: true } });
      setActive(kind);
    }
  };
  const reset = () => {
    currentTeleop()?.interrupt();
    for (const { kind } of panels) {
      try {
        localStorage.removeItem(`ansl:map-overlay:${viewer}:${kind}`);
        localStorage.removeItem(`ansl:map-panel-size:${viewer}:${kind}`);
      } catch {}
    }
    save({ visible: { ...defaults }, collapsed: {} });
    setStack([]);
    setActive("control");
    setRevision((value) => value + 1);
  };
  const controlActive = showing("control") && !layout.collapsed.control;
  // Switching sheets or collapsing Control must release all manual input, just
  // as leaving its keyboard focus region does. The runtime retains the lease.
  useEffect(() => {
    if (!controlActive) currentTeleop()?.interrupt();
  }, [controlActive]);
  // The robot cards' "open control panel" action.
  useEffect(() => {
    const open = () => {
      if (!showing("control")) toggle("control");
      else setActive("control");
    };
    window.addEventListener("ansl:open-control", open);
    return () => window.removeEventListener("ansl:open-control", open);
  });
  if (!robot) return null;
  return (
    <OverlayModalContext value={true}>
      <div
        className={`map-workspace-panels ${sheet ? "map-sheet-layout" : ""}`}
      >
        <div
          className="map-overlay-toolbar"
          role="toolbar"
          aria-label={tr("Map overlays")}
        >
          {panels
            .filter(({ kind }) => !(indoor && streamKinds.includes(kind)))
            .filter(({ kind }) => !(commander && kind === "control"))
            .map(({ kind, label, short, icon: Icon }) => (
              <button
                key={kind}
                type="button"
                aria-label={tr(label)}
                title={tr(label)}
                aria-pressed={sheet ? showing(kind) : layout.visible[kind]}
                className={showing(kind) ? "active" : ""}
                onClick={() => toggle(kind)}
              >
                <Icon
                  className="map-panel-tab-icon"
                  size={14}
                  aria-hidden="true"
                />
                <span className="map-panel-tab-label">{tr(label)}</span>
                <span className="map-panel-tab-short-label" aria-hidden="true">
                  {tr(short)}
                </span>
              </button>
            ))}
          <button
            type="button"
            onClick={reset}
            aria-label={tr("Reset layout")}
            title={tr("Reset layout")}
          >
            <RotateCcw
              className="map-panel-tab-icon"
              size={14}
              aria-hidden="true"
            />
            <span className="reset-layout-label">{tr("Reset layout")}</span>
            <span className="map-panel-tab-short-label" aria-hidden="true">
              {tr("Reset")}
            </span>
          </button>
        </div>
        <div className="map-persistent-stop" ref={setStopTarget} />
        {backend &&
          hasMission &&
          (!sheet || !active || !showing(active)) &&
          (!showing("events") || layout.collapsed.events) && (
            <div
              className={`map-mission-progress ${sheet ? "mission-sheet-summary" : ""}`}
            >
              <MissionProgress robotId={robot.id} compact />
            </div>
          )}
        {panels.map(({ kind, label, move }) => {
          const visible = showing(kind);
          const collapsed = !!layout.collapsed[kind];
          // Keep Control mounted so its STOP portal follows the exact existing
          // command/retry path. Its TeleopPanel unmounts whenever it is inactive.
          if (!visible && kind !== "control") return null;
          if (indoor && streamKinds.includes(kind)) return null;
          if (commander && kind === "control") return null;
          // GUI review G: the fleet missions panel is docked at the map's bottom edge.
          if (kind === "fleet")
            return (
              <div
                key={kind}
                className="map-fleet-dock"
                data-panel="fleet"
                data-collapsed={collapsed}
              >
                <button
                  type="button"
                  className="icon-button fleet-dock-collapse"
                  aria-label={tr(collapsed ? "Expand panel" : "Collapse panel")}
                  aria-expanded={!collapsed}
                  onClick={() =>
                    save({
                      ...layout,
                      collapsed: { ...layout.collapsed, fleet: !collapsed },
                    })
                  }
                >
                  {collapsed ? (
                    <ChevronUp size={16} />
                  ) : (
                    <ChevronDown size={16} />
                  )}
                </button>
                {collapsed ? (
                  <strong className="fleet-dock-title">
                    {tr("Fleet missions")}
                  </strong>
                ) : backend ? (
                  <FleetMissions dock />
                ) : (
                  <p className="muted">
                    {tr("Connect a backend to control a robot.")}
                  </p>
                )}
              </div>
            );
          return (
            <MapPanel
              key={kind}
              kind={kind}
              label={label}
              move={move}
              viewer={viewer}
              mapContainer={mapContainer}
              revision={revision}
              visible={visible}
              collapsed={collapsed}
              sheet={sheet}
              summary={
                backend &&
                hasMission &&
                sheet &&
                visible &&
                (kind !== "events" || collapsed) ? (
                  <MissionProgress robotId={robot.id} compact />
                ) : undefined
              }
              zIndex={10 + stack.indexOf(kind)}
              onFocus={() =>
                setStack((old) =>
                  old.at(-1) === kind
                    ? old
                    : [...old.filter((p) => p !== kind), kind],
                )
              }
              onCollapse={() =>
                save({
                  ...layout,
                  collapsed: { ...layout.collapsed, [kind]: !collapsed },
                })
              }
              onClose={() => close(kind)}
              onSwap={
                kind === "camera" && cameraAvailable
                  ? () => {
                      if (!swap && layout.collapsed.camera)
                        save({
                          ...layout,
                          collapsed: { ...layout.collapsed, camera: false },
                        });
                      setSwap(!swap);
                    }
                  : undefined
              }
              swapped={swapped}
            >
              {kind === "control" && backend && (
                <div className="map-control-identity">
                  <h2>{robot.name}</h2>
                  <span>{robot.id}</span>
                </div>
              )}
              {kind === "control" &&
                (backend ? (
                  <BackendControl
                    key={robot.id}
                    robotId={robot.id}
                    stopTarget={stopTarget}
                    active={controlActive}
                  />
                ) : (
                  <p className="muted">
                    {tr("Connect a backend to control a robot.")}
                  </p>
                ))}
              {visible && !collapsed && (
                <>
                  {kind === "health" &&
                    (backend ? (
                      <FlyDriveDashboard
                        key={robot.id}
                        robot={robot}
                        healthOnly
                      />
                    ) : (
                      <TelemetryPanel
                        key={robot.id}
                        robot={robot}
                        notify={notify}
                      />
                    ))}
                  {kind === "camera" &&
                    (backend && cameraAvailable ? (
                      <BackendCamera key={robot.id} robotId={robot.id} />
                    ) : (
                      <p className="muted">
                        {tr("No camera fitted on this robot")}
                      </p>
                    ))}
                  {kind === "lidar" &&
                    (backend && robot.type === "UGV" ? (
                      <LidarPanel key={robot.id} robotId={robot.id} />
                    ) : (
                      <p className="muted">{tr("No LiDAR on this robot")}</p>
                    ))}
                  {kind === "events" &&
                    (backend ? (
                      <>
                        <MissionProgress robotId={robot.id} />
                        <BackendEvents />
                      </>
                    ) : (
                      <EventsPanel />
                    ))}
                  {kind === "cards" && (
                    <MapRobotCards robots={robots} onFocus={onFocus} />
                  )}
                </>
              )}
            </MapPanel>
          );
        })}
      </div>
    </OverlayModalContext>
  );
}
