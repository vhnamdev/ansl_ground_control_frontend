"use client";
// GUI review F: status of the selected robot in the top bar. Amber = warning, red = danger.
import { useBackend } from "@/lib/backend/store";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import { linkTypeLabel } from "@/lib/backend/link-quality";
import { formatAge, useLinkAge } from "@/lib/backend/link-age";
import { AlertState } from "@/gen/orgcs/api/v1/audit_service_pb";
import { Severity } from "@/gen/orgcs/urp/v1/event_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { operatingModeName } from "./mode-bar";

type Level = 0 | 1 | 2;

export function RobotStatusStrip() {
  const tr = useI18n();
  const mode = useBackend((s) => s.mode);
  const robots = useBackend((s) => s.robots);
  const selectedId = useGcs((s) => s.selectedId);
  const robot = robots.find((r) => r.id === selectedId) ?? robots[0];
  const snapshot = useBackend((s) =>
    robot ? s.snapshots[robot.id] : undefined,
  );
  const alerts = useBackend((s) => s.alerts);
  const link = useBackend((s) =>
    robot ? s.health[robot.id]?.health?.link : undefined,
  );
  const { ageMs, freshness } = useLinkAge(robot?.id);
  if (mode !== "backend" || !robot) return null;
  const st = snapshot?.state;
  const op = st?.mode?.operatingMode ?? OperatingMode.UNSPECIFIED;
  const battery =
    robot.batteryAvailable !== false && st?.battery?.availability === 1
      ? st.battery.percent
      : undefined;
  const active = Object.values(alerts)
    .filter((a) => a.robotId === robot.id && a.state === AlertState.ACTIVE)
    .sort(
      (a, b) =>
        Number(b.raisedAt?.seconds ?? 0) - Number(a.raisedAt?.seconds ?? 0),
    );
  const alert = active[0];
  const sats = st?.satellites ?? 0;
  const position =
    st?.positionValid && robot.positionValid !== false
      ? sats > 0
        ? `GNSS ${sats} sats`
        : "GNSS fix"
      : st?.navProgress
        ? "SLAM"
        : tr("No fix");
  // Obstacle (CA) status is not part of the robot state yet, so it cannot raise the strip.
  let level: Level = 0;
  const raise = (l: Level) => {
    level = Math.max(level, l) as Level;
  };
  if (battery !== undefined) raise(battery < 15 ? 2 : battery < 25 ? 1 : 0);
  if (freshness === "OFFLINE") raise(2);
  else if (freshness === "STALE") raise(1);
  for (const a of active) {
    if (a.severity >= Severity.CRITICAL) raise(2);
    else if (a.severity >= Severity.WARNING) raise(1);
  }
  const text = alert?.message || "";
  return (
    <div
      className={`robot-strip level-${level}`}
      role="status"
      aria-label={tr("Selected robot status")}
      style={{ "--marker": robot.color } as React.CSSProperties}
    >
      <b className="strip-name" title={robot.id}>
        {robot.name}
      </b>
      <span className="strip-mode">
        {op === OperatingMode.MANUAL ? "RC MANUAL" : operatingModeName(op)}
        {" · "}
        {st?.mode?.armed ? tr("ARMED") : tr("Disarmed")}
      </span>
      <span className="strip-battery" title={tr("Battery")}>
        {battery === undefined ? "—" : `${battery.toFixed(0)}%`}
      </span>
      <span className="strip-position" title={tr("Positioning")}>
        {position}
      </span>
      <span
        className="strip-link"
        title={`${tr("Seconds since the last message")} · ${tr("Link")}: ${linkTypeLabel(link, tr)}`}
      >
        {freshness === "OFFLINE"
          ? tr("OFFLINE")
          : freshness === "STALE"
            ? tr("STALE")
            : ""}{" "}
        {formatAge(ageMs)}
      </span>
      <span className="strip-message" title={text}>
        {text || tr("No active alerts")}
      </span>
    </div>
  );
}
