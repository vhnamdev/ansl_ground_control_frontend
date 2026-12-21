"use client";
// Backend-backed panels: telemetry details, events, alerts and the fleet overview.
import { AttitudeCompass } from "@/components/attitude-compass";
import { useCallback, useEffect, useState } from "react";
import { Activity, ShieldCheck, Satellite, Plug, Download } from "lucide-react";
import {
  useBackend,
  usePermission,
  backendAlertEvents,
  useBackendFleet,
  useVisibleAlerts,
} from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import type { Robot } from "@/lib/fleet";
import {
  snapshotAgeMs,
  effectiveFreshness,
} from "@/lib/backend/telemetry-freshness";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { LandedState, ControlSource } from "@/gen/orgcs/urp/v1/state_pb";
import { Availability, DataQuality } from "@/gen/orgcs/urp/v1/common_pb";
import {
  AlertState,
  AuditOutcome,
  type AuditEntry,
} from "@/gen/orgcs/api/v1/audit_service_pb";
import { Badge, EventIcon, downloadJson, VehicleIcon } from "../ui";
import { RobotConfigurationPanel } from "./robot-configuration";
import { RobotCapabilities } from "./robot-capabilities";
import { BackendControl } from "./control";
import { BackendCamera } from "./camera";
import { RobotHistory, RobotEvents, RobotAdmin } from "./robot-insights";
import { RobotOwnership } from "./ownership";
import { telemetryNumber, hasKnownQuality } from "@/lib/telemetry-values";
import { MissionProgress } from "../mission-progress";

const diagnosticValue = (
  value: number | undefined,
  digits: number,
  unit: string,
  fallback: string,
) =>
  typeof value === "number" && Number.isFinite(value)
    ? `${value.toFixed(digits)}${unit}`
    : fallback;

const diagnosticUptime = (seconds: bigint | undefined, fallback: string) => {
  if (seconds === undefined) return fallback;
  const totalMinutes = Number(seconds / 60n);
  if (!Number.isSafeInteger(totalMinutes) || totalMinutes < 0) return fallback;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
};

export function BackendTelemetryPanel({
  robot,
  detailsOnly = false,
}: {
  robot: Robot;
  detailsOnly?: boolean;
}) {
  const tr = useI18n();
  const snapshot = useBackend((s) => s.snapshots[robot.id]);
  const health = useBackend((s) => s.health[robot.id]?.health);
  const registry = useBackend((s) => s.registry[robot.id]);
  const linked = useBackend((s) => s.connected.telemetry);
  const configurationSession = useBackend(
    (s) => `${s.apiUrl}:${s.principal?.subject ?? ""}`,
  );
  const arrivals = useBackend((s) => s.arrivals);
  const [now, setNow] = useState(0);
  const [tab, setTab] = useState("Telemetry");
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(id);
  }, []);
  const state = snapshot?.state;
  const age = snapshotAgeMs(snapshot?.ageMs, arrivals[robot.id], now);
  const freshness = effectiveFreshness(snapshot?.freshness, age, !!linked);
  const fresh = freshness === Freshness.FRESH;
  const quality = state ? DataQuality[state.quality] : "UNAVAILABLE";
  const known = hasKnownQuality(state?.quality);
  const batteryAvailable =
    known && state?.battery?.availability === Availability.AVAILABLE;
  const heartbeat = health?.sensors.find(
    (sensor) => sensor.sensorId === "autopilot_heartbeat",
  );
  const validPosition =
    known &&
    !!state?.positionValid &&
    !!state.position &&
    Number.isFinite(state.position.latitudeDeg) &&
    Number.isFinite(state.position.longitudeDeg) &&
    Math.abs(state.position.latitudeDeg) <= 90 &&
    Math.abs(state.position.longitudeDeg) <= 180;
  const values = !known
    ? []
    : state?.vehicle.case === "usv"
      ? [
          ["Surge", state.vehicle.value.surgeMps, "m/s"],
          ["Sway", state.vehicle.value.swayMps, "m/s"],
          ["Yaw rate", state.vehicle.value.yawRateRadps, "rad/s"],
          [
            "Clearance",
            state.vehicle.value.clearanceAvailability === 1
              ? state.vehicle.value.clearanceM
              : undefined,
            "m",
          ],
        ]
      : state?.vehicle.case === "uav"
        ? [
            ["Altitude", state.vehicle.value.altitudeRelHomeM, "m"],
            ["Climb rate", state.vehicle.value.climbRateMps, "m/s"],
            ["Landed state", LandedState[state.vehicle.value.landedState], ""],
          ]
        : state?.vehicle.case === "ugv"
          ? [
              ["Left wheel", state.vehicle.value.leftWheelMps, "m/s"],
              ["Right wheel", state.vehicle.value.rightWheelMps, "m/s"],
            ]
          : [];
  return (
    <aside
      className={`telemetry-panel backend-telemetry ${fresh ? "" : "data-stale"}`}
      data-tour="robot-panel"
    >
      <div className="selected-robot">
        <span className="vehicle-icon large" style={{ color: robot.color }}>
          <VehicleIcon type={robot.type} size={24} />
        </span>
        <div>
          <h2>{robot.name}</h2>
          <span className="mono">
            {robot.id} · {robot.type}
          </span>
        </div>
        {(robot.simulated || state?.quality === DataQuality.SIMULATED) && (
          <Badge tone="amber">SIM</Badge>
        )}
      </div>
      <button
        className="button connection-shortcut"
        onClick={() => useGcs.getState().openRobotDialog(robot.id)}
      >
        <Plug size={13} />
        {tr("Connection settings")}
      </button>
      <div className="robot-state-line">
        <Badge tone={fresh ? "green" : "amber"}>
          {tr(Freshness[freshness])}
        </Badge>
        {!linked && <Badge>{tr("DISCONNECTED")}</Badge>}
        {registry && !registry.enabled && (
          <Badge tone="amber">{tr("QUARANTINED")}</Badge>
        )}
        {state?.mode?.armed && <Badge tone="amber">{tr("ARMED")}</Badge>}
        <span className="mono">{age === undefined ? "—" : `${age} ms`}</span>
        <Badge>{quality}</Badge>
      </div>
      <div className="panel-tabs">
        {[
          "Telemetry",
          "History",
          "Events",
          "Diagnostics",
          "Capabilities",
          "Configuration",
        ].map((t) => (
          <button
            key={t}
            className={t === tab ? "selected" : ""}
            onClick={() => setTab(t)}
          >
            {tr(t)}
          </button>
        ))}
      </div>
      {tab === "Telemetry" ? (
        <>
          <AttitudeCompass
            rollDeg={telemetryNumber(
              state?.attitudeEulerDeg?.x,
              state?.quality,
            )}
            pitchDeg={telemetryNumber(
              state?.attitudeEulerDeg?.y,
              state?.quality,
            )}
            headingDeg={telemetryNumber(state?.headingDeg, state?.quality)}
            stale={!fresh}
          />
          <div className="telemetry-grid">
            {[
              [
                "Ground speed",
                telemetryNumber(state?.groundSpeedMps, state?.quality),
                "m/s",
              ],
              [
                "Heading",
                telemetryNumber(state?.headingDeg, state?.quality),
                "deg",
              ],
              [
                "Battery",
                state?.battery?.availability === 1 &&
                state.battery.percent >= 0 &&
                state.battery.percent <= 100
                  ? telemetryNumber(state.battery.percent, state.quality)
                  : undefined,
                "%",
              ],
              ["Mode", state?.mode?.mode, ""],
            ].map(([label, value, unit]) => (
              <div key={label as string}>
                <span>{tr(String(label))}</span>
                <strong>
                  {typeof value === "number"
                    ? Number.isFinite(value)
                      ? value.toFixed(2)
                      : tr("N/A")
                    : (value ?? tr("N/A"))}
                  <small>{unit}</small>
                </strong>
              </div>
            ))}
          </div>
          <div className="position-card">
            <div>
              <span>
                <Satellite size={13} />
                {tr("GNSS position")}
              </span>
              <Badge tone={validPosition && fresh ? "green" : "amber"}>
                {tr(validPosition ? "Valid" : "Invalid position")}
              </Badge>
            </div>
            <p className="mono">
              {validPosition
                ? `${state.position?.latitudeDeg.toFixed(6)}, ${state.position?.longitudeDeg.toFixed(6)}`
                : "—"}
            </p>
          </div>
          {[
            [
              "Attitude (roll / pitch / yaw)",
              known &&
              state?.attitudeEulerDeg &&
              [
                state.attitudeEulerDeg.x,
                state.attitudeEulerDeg.y,
                state.attitudeEulerDeg.z,
              ].every(Number.isFinite)
                ? `${state.attitudeEulerDeg.x.toFixed(1)} / ${state.attitudeEulerDeg.y.toFixed(1)} / ${state.attitudeEulerDeg.z.toFixed(1)}`
                : undefined,
              "°",
            ],
            [
              "Body velocity x / y",
              known &&
              state?.linearVelocityBodyMps &&
              [
                state.linearVelocityBodyMps.x,
                state.linearVelocityBodyMps.y,
              ].every(Number.isFinite)
                ? `${state.linearVelocityBodyMps.x.toFixed(2)} / ${state.linearVelocityBodyMps.y.toFixed(2)}`
                : undefined,
              "m/s",
            ],
            [
              "Control source",
              state?.control ? ControlSource[state.control.source] : undefined,
              "",
            ],
            [
              "Horizontal accuracy",
              state?.positionValid
                ? state.position?.horizontalAccuracyM
                : undefined,
              "m",
            ],
          ].map(([label, value, unit]) => (
            <div className="detail-row" key={String(label)}>
              <span>{tr(String(label))}</span>
              <b>
                {typeof value === "number"
                  ? Number.isFinite(value)
                    ? value.toFixed(2)
                    : tr("N/A")
                  : (value ?? tr("N/A"))}{" "}
                {value === undefined ? "" : unit}
              </b>
            </div>
          ))}
          {values.map(([label, value, unit]) => (
            <div className="detail-row" key={String(label)}>
              <span>{tr(String(label))}</span>
              <b>
                {typeof value === "number"
                  ? Number.isFinite(value)
                    ? value.toFixed(2)
                    : tr("N/A")
                  : (value ?? tr("N/A"))}{" "}
                {unit}
              </b>
            </div>
          ))}
        </>
      ) : tab === "History" ? (
        <RobotHistory robotId={robot.id} />
      ) : tab === "Configuration" ? (
        <RobotConfigurationPanel
          key={`${configurationSession}:${robot.id}`}
          robotId={robot.id}
        />
      ) : tab === "Capabilities" ? (
        <RobotCapabilities robotId={robot.id} />
      ) : tab === "Events" ? (
        <RobotEvents robotId={robot.id} />
      ) : (
        <div className="diagnostics">
          <div className="detail-row">
            <span>{tr("Battery")}</span>
            <b>
              {batteryAvailable &&
              state?.battery &&
              Number.isFinite(state.battery.percent) &&
              state.battery.percent >= 0 &&
              state.battery.percent <= 100
                ? `${state.battery.percent.toFixed(1)}%`
                : tr("N/A")}
            </b>
          </div>
          {[
            [
              "CPU usage",
              typeof health?.cpuPercent === "number" &&
              Number.isFinite(health.cpuPercent)
                ? `${health.cpuPercent.toFixed(1)}%`
                : tr("N/A"),
            ],
            [
              "Memory",
              typeof health?.memoryPercent === "number" &&
              Number.isFinite(health.memoryPercent)
                ? `${health.memoryPercent.toFixed(1)}%`
                : tr("N/A"),
            ],
            [
              "Temperature",
              diagnosticValue(health?.temperatureC, 1, " °C", tr("N/A")),
            ],
            ["Uptime", diagnosticUptime(health?.uptimeS, tr("N/A"))],
            [
              "Voltage",
              batteryAvailable
                ? diagnosticValue(state?.battery?.voltageV, 2, " V", tr("N/A"))
                : tr("N/A"),
            ],
            [
              "Current",
              batteryAvailable
                ? diagnosticValue(state?.battery?.currentA, 2, " A", tr("N/A"))
                : tr("N/A"),
            ],
            [
              "Time remaining",
              batteryAvailable
                ? diagnosticValue(
                    state?.battery?.remainingS,
                    0,
                    " s",
                    tr("N/A"),
                  )
                : tr("N/A"),
            ],
            [
              "Round-trip time",
              typeof health?.link?.rttMs === "number" &&
              Number.isFinite(health.link.rttMs)
                ? `${health.link.rttMs.toFixed(1)} ms`
                : tr("N/A"),
            ],
            [
              "Packet loss",
              typeof health?.link?.packetLossPercent === "number" &&
              Number.isFinite(health.link.packetLossPercent)
                ? `${health.link.packetLossPercent.toFixed(2)}%`
                : tr("N/A"),
            ],
            ["Firmware", registry?.identity?.firmwareVersion || "—"],
          ].map(([label, value]) => (
            <div className="detail-row" key={label}>
              <span>{tr(label)}</span>
              <b>{value}</b>
            </div>
          ))}
          {!batteryAvailable && (
            <div className="detail-row">
              <span>{tr("Battery status")}</span>
              <b>{tr("Autopilot reports no battery data")}</b>
            </div>
          )}
          <div className="detail-row">
            <span>{tr("Autopilot heartbeat")}</span>
            <b>
              {heartbeat ? (
                <>
                  <Badge
                    tone={
                      heartbeat.availability === Availability.AVAILABLE
                        ? "green"
                        : "amber"
                    }
                  >
                    {tr(
                      heartbeat.availability === Availability.AVAILABLE
                        ? "OK"
                        : "LOST",
                    )}
                  </Badge>{" "}
                  {heartbeat.lastUpdateAgeMs >= 0n
                    ? `${heartbeat.lastUpdateAgeMs} ms`
                    : tr("N/A")}{" "}
                  ·{" "}
                  {heartbeat.rateHz > 0
                    ? `${heartbeat.rateHz.toFixed(1)} Hz`
                    : tr("N/A")}
                </>
              ) : (
                tr("N/A")
              )}
            </b>
          </div>
          {health?.adapters.map((a) => (
            <div className="detail-row" key={a.name}>
              <span>{a.name}</span>
              <b>
                <Badge tone={a.healthy ? "green" : "amber"}>
                  {tr(a.healthy ? "Healthy" : "Unhealthy")}
                </Badge>{" "}
                {a.message}
              </b>
            </div>
          ))}
        </div>
      )}
      {!detailsOnly && (
        <>
          <BackendCamera robotId={robot.id} />
          <BackendControl robotId={robot.id} />
          <MissionProgress robotId={robot.id} />
        </>
      )}
      <RobotOwnership robotId={robot.id} />
      <RobotAdmin robotId={robot.id} />
    </aside>
  );
}
export { BackendControl } from "./control";
export function BackendEvents() {
  const tr = useI18n();
  const commands = useBackend((s) => s.commands);
  const alerts = useVisibleAlerts();
  const active = alerts
    .filter((a) => a.state === AlertState.ACTIVE)
    .sort(
      (a, b) =>
        Number(b.raisedAt?.seconds ?? 0n) - Number(a.raisedAt?.seconds ?? 0n),
    );
  return (
    <section className="events-panel">
      <div className="events-toolbar">
        <div className="events-tabs">
          <button className="selected">
            <Activity size={13} />
            {tr("Activity")}
          </button>
        </div>
      </div>
      <div className="event-list">
        {active.slice(0, 3).map((a) => (
          <div className="event-row" key={a.alertId}>
            <EventIcon severity="warning" />
            <strong>{a.robotId}</strong>
            <span>
              {a.code} · {a.message}
            </span>
          </div>
        ))}
        {commands.slice(0, 3).map((c) => (
          <div className="event-row" key={c.commandId}>
            <span>{c.robotId}</span>
            <Badge>{CommandStatus[c.status]}</Badge>
            <span>
              {CommandKind[c.kind]}
              {c.message ? ` · ${c.message}` : ""}
            </span>
          </div>
        ))}
        {!commands.length && !active.length && (
          <p className="inline-notice">
            {tr("No active alerts or recent commands.")}
          </p>
        )}
      </div>
    </section>
  );
}
export function BackendAlerts() {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const alerts = useVisibleAlerts();
  const robots = useBackendFleet();
  const canAck = usePermission("alert.ack");
  const canAudit = usePermission("audit.view");
  const [filter, setFilter] = useState<"active" | "all">("active");
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditNext, setAuditNext] = useState("");
  const [auditRobot, setAuditRobot] = useState("");
  const [auditAction, setAuditAction] = useState("");
  const [error, setError] = useState("");
  const loadAudit = useCallback(
    async (token: string, signal?: AbortSignal) => {
      if (!api || !canAudit) return;
      try {
        const result = await api.audit.listAuditEntries(
          {
            pageSize: 50,
            pageToken: token,
            robotId: auditRobot,
            actionPrefix: auditAction,
          },
          { signal },
        );
        setAudit((old) =>
          token ? [...old, ...result.entries] : result.entries,
        );
        setAuditNext(result.nextPageToken);
      } catch (e) {
        if (!signal?.aborted) setError(apiError(e));
      }
    },
    [api, canAudit, auditRobot, auditAction],
  );
  useEffect(() => {
    const controller = new AbortController();
    const t = setTimeout(() => void loadAudit("", controller.signal), 0);
    return () => {
      controller.abort();
      clearTimeout(t);
    };
  }, [loadAudit]);
  const seconds = (a: { raisedAt?: { seconds: bigint } }) =>
    Number(a.raisedAt?.seconds ?? 0n);
  const list = alerts
    .filter((a) => filter === "all" || a.state === AlertState.ACTIVE)
    .sort(
      (a, b) =>
        Number(b.state === AlertState.ACTIVE) -
          Number(a.state === AlertState.ACTIVE) || seconds(b) - seconds(a),
    );
  const at = (t?: { seconds: bigint }) =>
    t ? new Date(Number(t.seconds) * 1000).toLocaleString("en-GB") : "—";
  return (
    <div className="workspace-view">
      <div className="view-intro">
        <div>
          <h2>{tr("Alerts & audit")}</h2>
          <p>{tr("Robot events and the record of who did what.")}</p>
        </div>
        <button
          className="button"
          onClick={() =>
            downloadJson("backend-events.json", backendAlertEvents(list))
          }
        >
          <Download size={13} />
          {tr("Export log")}
        </button>
      </div>
      <section className="surface audit-events">
        <div className="table-toolbar">
          <div className="filter-tabs">
            {(
              [
                ["active", "Active"],
                ["all", "All alerts"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                className={filter === key ? "selected" : ""}
                onClick={() => setFilter(key)}
              >
                {tr(label)}
              </button>
            ))}
          </div>
          <span className="muted small">
            {list.length} {tr("alerts")}
          </span>
        </div>
        {list.slice(0, 200).map((a) => (
          <div className="audit-event" key={a.alertId}>
            <EventIcon
              severity={a.state === AlertState.ACTIVE ? "warning" : "info"}
            />
            <div>
              <strong>{a.message}</strong>
              <span>
                {a.robotId} · {a.code} · {a.source} ·{" "}
                <time className="mono">{at(a.raisedAt)}</time>
              </span>
            </div>
            <Badge tone={a.state === AlertState.ACTIVE ? "amber" : "muted"}>
              {AlertState[a.state]}
            </Badge>
            {canAck && a.state === AlertState.ACTIVE && (
              <button
                className="button"
                onClick={async () => {
                  try {
                    const result = await api!.alerts.acknowledgeAlert({
                      alertId: a.alertId,
                    });
                    if (result.alert)
                      useBackend.setState((s) => ({
                        alerts: { ...s.alerts, [a.alertId]: result.alert! },
                      }));
                  } catch (e) {
                    setError(apiError(e));
                  }
                }}
              >
                {tr("Acknowledge")}
              </button>
            )}
          </div>
        ))}
        {!list.length && (
          <div className="empty-state">
            <ShieldCheck />
            <p>{tr(filter === "active" ? "No active alerts" : "No alerts")}</p>
          </div>
        )}
      </section>
      {canAudit && (
        <section className="surface backend-audit">
          <div className="table-toolbar">
            <h3>{tr("Audit trail")}</h3>
            <select
              aria-label={tr("Audit robot filter")}
              value={auditRobot}
              onChange={(e) => setAuditRobot(e.target.value)}
            >
              <option value="">{tr("All robots")}</option>
              {robots.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id}
                </option>
              ))}
            </select>
            <select
              aria-label={tr("Audit action filter")}
              value={auditAction}
              onChange={(e) => setAuditAction(e.target.value)}
            >
              <option value="">{tr("All actions")}</option>
              {["control.", "mission.", "fleet.", "media.", "alert."].map(
                (p) => (
                  <option key={p} value={p}>
                    {p}*
                  </option>
                ),
              )}
            </select>
          </div>
          {audit.map((a) => (
            <div className="detail-row" key={a.entryId}>
              <span>
                <time className="mono">{at(a.time)}</time> ·{" "}
                {a.actorName || a.actor} · {a.action}
              </span>
              <b>
                {a.robotId} · {AuditOutcome[a.outcome]}
                {a.reason ? ` · ${a.reason}` : ""}
              </b>
            </div>
          ))}
          {!audit.length && (
            <p className="small muted">{tr("No audit entries.")}</p>
          )}
          {auditNext && (
            <button
              className="button full"
              onClick={() => void loadAudit(auditNext)}
            >
              {tr("Load more")}
            </button>
          )}
        </section>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
export function BackendOverview() {
  const tr = useI18n();
  const robots = useBackendFleet();
  return (
    <div className="workspace-view">
      <div className="view-intro">
        <div>
          <h2>{tr("Robots")}</h2>
          <p>{tr("Robots you own or that are shared with you.")}</p>
        </div>
      </div>
      <div className="overview-robots">
        {robots.map((r) => (
          <button
            key={r.id}
            onClick={() => {
              useGcs.getState().selectRobot(r.id);
              useGcs.getState().setSection("operations");
            }}
          >
            <h3>{r.name}</h3>
            <span className="mono">{r.id}</span>
            <footer>
              <Badge>{tr(r.status)}</Badge>
              {r.simulated && <Badge>SIM</Badge>}
            </footer>
          </button>
        ))}
      </div>
    </div>
  );
}
