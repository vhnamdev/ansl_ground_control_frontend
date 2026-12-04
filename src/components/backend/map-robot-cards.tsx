"use client";
// Robot cards shown on top of the full-screen map.
import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Satellite,
  BatteryMedium,
  Bell,
} from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { AlertState } from "@/gen/orgcs/api/v1/audit_service_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import type { StoredRobotEvent } from "@/gen/orgcs/api/v1/audit_service_pb";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import type { Robot } from "@/lib/fleet";
import { operatingModeName } from "./mode-bar";

/** Adapter name as operators know it. */
function linkName(adapter: string) {
  const a = adapter.toLowerCase();
  if (a.startsWith("mavlink")) return "MavLink";
  if (a.startsWith("ros")) return "ROS 2";
  if (a.startsWith("sim")) return "SIM";
  return adapter || "—";
}

/**
 * Compact per-robot cards over the map (left edge): link, name, mode, GNSS,
 * battery, active alerts, last events. Clicking selects and centers.
 */
export function MapRobotCards({
  robots,
  onFocus,
}: {
  robots: Robot[];
  onFocus: (id: string) => void;
}) {
  const tr = useI18n();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [mobileOpen, setMobileOpen] = useState(false);
  return (
    <div className={`map-robot-cards ${mobileOpen ? "mobile-open" : ""}`}>
      <button
        className="map-cards-chip"
        onClick={() => setMobileOpen(!mobileOpen)}
        aria-expanded={mobileOpen}
      >
        {tr("Fleet")} · {robots.length}
      </button>
      <div className="map-cards-list">
        {robots.map((r) => (
          <RobotCard
            key={r.id}
            robot={r}
            expanded={!!open[r.id]}
            onToggle={() => setOpen((o) => ({ ...o, [r.id]: !o[r.id] }))}
            onFocus={() => onFocus(r.id)}
          />
        ))}
      </div>
    </div>
  );
}

function RobotCard({
  robot,
  expanded,
  onToggle,
  onFocus,
}: {
  robot: Robot;
  expanded: boolean;
  onToggle: () => void;
  onFocus: () => void;
}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const snapshot = useBackend((s) => s.snapshots[robot.id]);
  const raw = useBackend((s) => s.registry[robot.id]);
  const alerts = useBackend(
    (s) =>
      Object.values(s.alerts).filter(
        (a) => a.robotId === robot.id && a.state === AlertState.ACTIVE,
      ).length,
  );
  const selected = useGcs((s) => s.selectedId) === robot.id;
  const [events, setEvents] = useState<StoredRobotEvent[] | null>(null);
  const st = snapshot?.state;
  const op = st?.mode?.operatingMode ?? OperatingMode.UNSPECIFIED;
  const battery = st?.battery;
  const sats = st?.satellites ?? 0;
  const toggle = () => {
    if (!expanded && api && events === null)
      void api.audit
        .listRobotEvents({ robotId: robot.id, pageSize: 4 })
        .then((r) => setEvents(r.events))
        .catch(() => setEvents([]));
    onToggle();
  };
  return (
    <article
      className={`map-robot-card ${selected ? "selected" : ""} ${robot.status !== "online" ? "offline" : ""}`}
      style={{ "--marker": robot.color } as React.CSSProperties}
    >
      <div className="card-head">
        <button
          className="card-select"
          aria-label={`${tr("Select")} ${robot.name}`}
          onClick={onFocus}
        >
          <span className="card-swatch" />
          <span className="card-link">
            {linkName(raw?.identity?.adapterName ?? robot.adapter)}
          </span>
          <b className="card-name">{robot.name}</b>
        </button>
        <button
          className="icon-button"
          aria-label={tr(expanded ? "Collapse" : "Expand")}
          onClick={toggle}
        >
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>
      <div className="card-row">
        <span
          className={`mode-chip mode-${operatingModeName(op).toLowerCase()}`}
        >
          {op === OperatingMode.MANUAL ? "RC MANUAL" : operatingModeName(op)}
        </span>
        <span className="muted">{st?.mode?.mode || "—"}</span>
        {st?.mode?.armed && <span className="card-armed">{tr("ARMED")}</span>}
      </div>
      <div className="card-row stats">
        {robot.positionValid !== false && st?.positionValid ? (
          <span title={tr("GNSS satellites")}>
            <Satellite size={11} /> {sats > 0 ? `${sats} sats` : tr("fix")}
          </span>
        ) : (
          <span className="card-nogps">{tr("No GPS")}</span>
        )}
        {robot.batteryAvailable !== false && battery?.availability === 1 && (
          <span>
            <BatteryMedium size={11} /> {battery.percent.toFixed(0)}%
            {battery.voltageV > 0 && ` · ${battery.voltageV.toFixed(1)} V`}
          </span>
        )}
        {alerts > 0 && (
          <span className="card-alerts">
            <Bell size={11} /> {alerts}
          </span>
        )}
      </div>
      {expanded && (
        <ul className="card-events">
          {events === null ? (
            <li className="muted">{tr("Loading…")}</li>
          ) : events.length === 0 ? (
            <li className="muted">{tr("No recent events")}</li>
          ) : (
            events.map((e, i) => (
              <li key={i}>
                <time>
                  {e.receivedAt
                    ? new Date(
                        Number(e.receivedAt.seconds) * 1000,
                      ).toLocaleTimeString()
                    : ""}
                </time>{" "}
                {e.event?.message || e.event?.code}
              </li>
            ))
          )}
        </ul>
      )}
    </article>
  );
}
