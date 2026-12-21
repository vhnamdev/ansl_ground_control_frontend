"use client";
// Compact robot cards over the map (GUI review E): one fixed row per robot plus quick actions.
import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  House,
  Pause,
  Plane,
  Car,
  Ship,
  PawPrint,
  SlidersHorizontal,
  Satellite,
  Bell,
} from "lucide-react";
import { canDriveRobot, useBackend } from "@/lib/backend/store";
import { AlertState } from "@/gen/orgcs/api/v1/audit_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import type { StoredRobotEvent } from "@/gen/orgcs/api/v1/audit_service_pb";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import type { Robot } from "@/lib/fleet";
import { supportsCommand } from "@/lib/robot-contract";
import { issue as teamIssue } from "@/lib/backend/team-actions";
import { useLinkAge } from "@/lib/backend/link-age";
import { linkLevel } from "@/lib/backend/link-quality";
import { useHolder } from "@/lib/backend/lease-holders";
import { useViewerPref } from "@/lib/viewer-pref";
import { lostLinkLines } from "@/lib/backend/link-quality";
import { LinkStatus } from "./link-status";
import { HolderChip } from "./holder-chip";
import { toast } from "@/lib/toast";
import { HoldButton } from "../hold-button";
import { operatingModeName } from "./mode-bar";

const typeIcon = { UAV: Plane, UGV: Car, USV: Ship, QUADRUPED: PawPrint };

/**
 * One row per robot: colour stripe, type icon (+SIM), name, mode, battery, link age, and quick
 * actions. The robot id is the name's tooltip. Clicking the name selects and centers.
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
  // GUI review T: the Operator view lists the robots you can drive or hold; with none, all of them.
  const [view] = useViewerPref<"commander" | "operator">(
    "view-mode",
    "operator",
  );
  const registry = useBackend((s) => s.registry);
  const principal = useBackend((s) => s.principal);
  const fleetLeases = useBackend((s) => s.fleetLeases);
  const lease = useBackend((s) => s.lease);
  const mine = robots.filter((r) => {
    const raw = registry[r.id];
    return (
      !!fleetLeases[r.id] ||
      (lease?.robotId === r.id && lease.operatorId === principal?.subject) ||
      (!!raw && canDriveRobot(raw, principal))
    );
  });
  const shown = view === "operator" && mine.length ? mine : robots;
  return (
    <div className={`map-robot-cards ${mobileOpen ? "mobile-open" : ""}`}>
      <button
        className="map-cards-chip"
        onClick={() => setMobileOpen(!mobileOpen)}
        aria-expanded={mobileOpen}
      >
        {tr("Fleet")} · {shown.length}
      </button>
      <div className="map-cards-list">
        {shown.map((r) => (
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
  const link = useBackend((s) => s.health[robot.id]?.health?.link);
  const holder = useHolder(robot.id);
  const hasLease = holder.kind === "you";
  const [view] = useViewerPref<"commander" | "operator">(
    "view-mode",
    "operator",
  );
  const alerts = useBackend(
    (s) =>
      Object.values(s.alerts).filter(
        (a) => a.robotId === robot.id && a.state === AlertState.ACTIVE,
      ).length,
  );
  const selected = useGcs((s) => s.selectedId) === robot.id;
  const [events, setEvents] = useState<StoredRobotEvent[] | null>(null);
  const { ageMs, freshness } = useLinkAge(robot.id);
  const st = snapshot?.state;
  const op = st?.mode?.operatingMode ?? OperatingMode.UNSPECIFIED;
  const battery = st?.battery;
  const sats = st?.satellites ?? 0;
  const stale = freshness !== "FRESH";
  const level = linkLevel(ageMs, freshness);
  const Icon = typeIcon[robot.type] ?? Car;
  const canHold = supportsCommand(raw, CommandKind.HOLD);
  const canHome = supportsCommand(raw, CommandKind.RETURN_HOME);
  const needLease = tr("Take control in the Control panel first");
  const send = (label: string, command: "hold" | "returnHome") =>
    teamIssue(robot.id, { case: command, value: {} }).then(
      () => toast.success(`${robot.name} · ${label}`),
      (e) =>
        toast.error({
          title: `${robot.name} · ${label}`,
          detail: e instanceof Error ? e.message : String(e),
        }),
    );
  const toggle = () => {
    if (!expanded && api && events === null)
      void api.audit
        .listRobotEvents({ robotId: robot.id, pageSize: 4 })
        .then((r) => setEvents(r.events))
        .catch(() => setEvents([]));
    onToggle();
  };
  const openControl = () => {
    onFocus();
    const gcs = useGcs.getState();
    if (gcs.section !== "operations") gcs.setSection("operations");
    else window.dispatchEvent(new Event("ansl:open-control"));
  };
  return (
    <article
      className={`map-robot-card ${selected ? "selected" : ""} ${robot.status !== "online" ? "offline" : ""} ${stale ? "stale" : ""} link-${level}`}
      style={{ "--marker": robot.color } as React.CSSProperties}
    >
      <div className="card-head">
        <button
          className="card-select"
          aria-label={`${tr("Select")} ${robot.name}`}
          title={robot.id}
          onClick={onFocus}
        >
          <Icon size={14} className="card-type" aria-hidden="true" />
          {robot.simulated && (
            <span className="card-sim" title={tr("Simulated robot")}>
              {tr("SIM")}
            </span>
          )}
          <b className="card-name">{robot.name}</b>
        </button>
        <span
          className={`mode-chip mode-${operatingModeName(op).toLowerCase()}`}
        >
          {operatingModeName(op)}
        </span>
        <span className="card-battery">
          {robot.batteryAvailable !== false && battery?.availability === 1
            ? `${battery.percent.toFixed(0)}%`
            : "—"}
        </span>
      </div>
      <div className="card-link-row">
        <HolderChip name={robot.name} holder={holder} robotId={robot.id} />
        <LinkStatus robotId={robot.id} ageMs={ageMs} freshness={freshness} />
      </div>
      <div className="card-actions">
        <button
          className="icon-button"
          aria-label={`${tr("Center on map")} ${robot.name}`}
          title={tr("Center on map")}
          onClick={onFocus}
        >
          <Crosshair size={13} />
        </button>
        <button
          className="icon-button"
          aria-label={`${tr("Hold")} ${robot.name}`}
          title={
            !canHold
              ? tr("This robot does not support HOLD")
              : !hasLease
                ? needLease
                : tr("Hold position (PX4 HOLD)")
          }
          disabled={!canHold || !hasLease}
          onClick={() => void send(tr("Hold"), "hold")}
        >
          <Pause size={13} />
        </button>
        <HoldButton
          className="icon-button"
          title={
            !canHome
              ? tr("This robot does not support return home")
              : !hasLease
                ? needLease
                : tr("Press and hold to return home")
          }
          disabled={!canHome || !hasLease}
          onConfirm={() => void send(tr("Return home"), "returnHome")}
        >
          <House size={13} aria-label={`${tr("Return home")} ${robot.name}`} />
        </HoldButton>
        {view === "operator" && (
          <button
            className="icon-button"
            aria-label={`${tr("Open control panel")} ${robot.name}`}
            title={tr("Open control panel")}
            onClick={openControl}
          >
            <SlidersHorizontal size={13} />
          </button>
        )}
        {alerts > 0 && (
          <span className="card-alerts">
            <Bell size={11} /> {alerts}
          </span>
        )}
        <button
          className="icon-button card-expand"
          aria-label={tr(expanded ? "Collapse" : "Expand")}
          onClick={toggle}
        >
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>
      {expanded && (
        <div className="card-detail">
          <span className="muted">{robot.id}</span>
          {robot.positionValid !== false && st?.positionValid ? (
            <span title={tr("GNSS satellites")}>
              <Satellite size={11} /> {sats > 0 ? `${sats} sats` : tr("fix")}
            </span>
          ) : (
            <span className="card-nogps">{tr("No GPS")}</span>
          )}
          <span className="muted">{st?.mode?.mode || "—"}</span>
          {st?.mode?.armed && <span className="card-armed">{tr("ARMED")}</span>}
          {lostLinkLines(link, tr).map((line) => (
            <span key={line} className="card-lostlink">
              {line}
            </span>
          ))}
        </div>
      )}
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
