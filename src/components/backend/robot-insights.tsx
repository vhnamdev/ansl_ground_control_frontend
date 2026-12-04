"use client";
// Robot history chart, event log and maintenance actions (quarantine, revoke lease).
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserX,
} from "lucide-react";
import {
  useBackend,
  usePermission,
  loadHistory,
  putRobot,
} from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { useI18n } from "@/lib/i18n";
import type { HistorySample } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import type { StoredRobotEvent } from "@/gen/orgcs/api/v1/audit_service_pb";
import { Severity, EventCategory } from "@/gen/orgcs/urp/v1/event_pb";
import { gcsPreferences } from "@/lib/gcs-preferences";
import { historyScalar, historyTrend } from "@/lib/telemetry-history";
import { DataQuality } from "@/gen/orgcs/urp/v1/common_pb";
import { Badge, Modal } from "../ui";
import { CsvExport } from "./csv-export";
import { VehicleLogs } from "./vehicle-logs";

const time = (t?: { seconds: bigint }) =>
  t ? new Date(Number(t.seconds) * 1000).toLocaleTimeString("en-GB") : "—";

function CsvExportDrawer({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        className="button"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Download size={13} /> {tr("Export CSV")}
      </button>
      {open && api && <CsvExport key={robotId} api={api} robotId={robotId} />}
    </div>
  );
}

/** Real telemetry trend (no synthetic data): one value per history sample. */
function Trend({
  label,
  unit,
  samples,
  pick,
  color,
}: {
  label: string;
  unit: string;
  samples: HistorySample[];
  pick: (s: HistorySample) => number | undefined;
  color: string;
}) {
  const tr = useI18n();
  const trend = historyTrend(samples, pick);
  const span = (trend.max ?? 0) - (trend.min ?? 0) || 1;
  const duration = (trend.end ?? 0) - (trend.start ?? 0) || 1;
  const x = (time: number) => ((time - (trend.start ?? time)) / duration) * 156;
  const y = (value: number) =>
    36 - ((value - (trend.min ?? value)) / span) * 32;
  return (
    <div className="trend" aria-label={tr(`${label} history`)}>
      <div className="detail-row">
        <span>{tr(label)}</span>
        <b>
          {trend.latest === undefined
            ? tr("N/A")
            : `${trend.latest.toFixed(1)} ${unit}`}
          {trend.min !== undefined && (
            <small className="muted">
              {" "}
              · {trend.min.toFixed(1)}–{trend.max!.toFixed(1)}
            </small>
          )}
        </b>
      </div>
      {trend.segments.length > 0 && (
        <svg
          viewBox="0 0 156 40"
          className="sparkline"
          role="img"
          aria-label={tr(`${label} history`)}
        >
          {trend.segments.map((segment, index) =>
            segment.length === 1 ? (
              <circle
                key={index}
                cx={x(segment[0].time)}
                cy={y(segment[0].value)}
                r="2"
                fill={color}
              />
            ) : (
              <polyline
                key={index}
                points={segment
                  .map(
                    (p) => `${x(p.time).toFixed(1)},${y(p.value).toFixed(1)}`,
                  )
                  .join(" ")}
                fill="none"
                stroke={color}
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            ),
          )}
        </svg>
      )}
      {trend.start !== undefined && trend.end !== undefined && (
        <small className="muted">
          {new Date(trend.start).toLocaleTimeString("en-GB")} –{" "}
          {new Date(trend.end).toLocaleTimeString("en-GB")}
        </small>
      )}
    </div>
  );
}

export function RobotHistory({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const samples = useBackend((s) => s.history[robotId]);
  const robot = useBackend((s) => s.registry[robotId]);
  const configuration = useBackend((s) => s.gcsConfigurations[robotId]);
  const preferredMinutes = gcsPreferences(robot, configuration).minutes;
  const [windowOverride, setWindowOverride] = useState<{
    baseline: number;
    minutes: number;
  }>();
  const minutes =
    windowOverride?.baseline === preferredMinutes
      ? windowOverride.minutes
      : preferredMinutes;
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadedMinutes, setLoadedMinutes] = useState<number | null>(null);
  const reload = useCallback(
    async (m: number) => {
      if (!api) return;
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      setBusy(true);
      setError("");
      try {
        await loadHistory(api, robotId, m, controller.signal, false);
        if (pending.current === controller && !controller.signal.aborted)
          setLoadedMinutes(m);
      } catch (e) {
        if (!controller.signal.aborted) setError(apiError(e));
      } finally {
        if (pending.current === controller && !controller.signal.aborted)
          setBusy(false);
      }
    },
    [api, robotId],
  );
  useEffect(() => {
    const timer = setTimeout(() => void reload(minutes), 0);
    return () => {
      clearTimeout(timer);
      pending.current?.abort();
    };
  }, [reload, minutes]);
  const list = loadedMinutes === minutes && !busy ? (samples ?? []) : [];
  const simulated = list.filter(
    (s) => s.simulated || s.quality === DataQuality.SIMULATED,
  ).length;
  const unknown = list.filter(
    (s) => s.quality === DataQuality.UNSPECIFIED,
  ).length;
  const modes = [...new Set(list.map((s) => s.mode).filter(Boolean))];
  const fixes = list.filter((s) => s.positionValid).length;
  return (
    <div className="robot-history">
      <div className="mission-actions">
        <select
          aria-label={tr("History window")}
          value={minutes}
          onChange={(e) => {
            const m = Number(e.target.value);
            setWindowOverride({ baseline: preferredMinutes, minutes: m });
          }}
        >
          {[...new Set([preferredMinutes, 15, 60, 360, 1440])]
            .sort((a, b) => a - b)
            .map((m) => (
              <option key={m} value={m}>
                {m < 60 ? `${m} min` : `${m / 60} h`}
              </option>
            ))}
        </select>
        <button
          className="icon-button"
          aria-label={tr("Reload history")}
          disabled={busy}
          onClick={() => void reload(minutes)}
        >
          <RefreshCw size={13} />
        </button>
      </div>
      <div className="history-provenance">
        {simulated > 0 && (
          <Badge tone="amber">
            SIM · {simulated}/{list.length}
          </Badge>
        )}
        {unknown > 0 && (
          <Badge tone="amber">
            {tr("Unknown provenance")} · {unknown}/{list.length}
          </Badge>
        )}
        {!simulated && !unknown && list.length > 0 && (
          <Badge>{tr("Recorded telemetry")}</Badge>
        )}
      </div>
      <p className="small muted">
        {list.length} {tr("samples")} · {tr("GPS fix")}{" "}
        {list.length ? Math.round((fixes / list.length) * 100) : 0}% ·{" "}
        {tr("modes")}: {modes.join(", ") || "—"}
      </p>
      <Trend
        label="Ground speed"
        unit="m/s"
        samples={list}
        pick={(s) => historyScalar(s, "groundSpeedMps")}
        color="#b5ed75"
      />
      <Trend
        label="Battery"
        unit="%"
        samples={list}
        pick={(s) => historyScalar(s, "batteryPercent")}
        color="#f4ba65"
      />
      <Trend
        label="Heading"
        unit="°"
        samples={list}
        pick={(s) => historyScalar(s, "headingDeg")}
        color="#7cc4ff"
      />
      <CsvExportDrawer robotId={robotId} />
      <VehicleLogs key={robotId} robotId={robotId} />
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

export function RobotEvents({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const [events, setEvents] = useState<StoredRobotEvent[]>([]);
  const [next, setNext] = useState("");
  const [minSeverity, setMinSeverity] = useState(Severity.UNSPECIFIED);
  const [error, setError] = useState("");
  const load = useCallback(
    async (token: string, signal?: AbortSignal) => {
      if (!api) return;
      try {
        const r = await api.audit.listRobotEvents(
          { robotId, minSeverity, pageSize: 30, pageToken: token },
          { signal },
        );
        setEvents((old) => (token ? [...old, ...r.events] : r.events));
        setNext(r.nextPageToken);
        setError("");
      } catch (e) {
        if (!signal?.aborted) setError(apiError(e));
      }
    },
    [api, robotId, minSeverity],
  );
  useEffect(() => {
    const c = new AbortController();
    const first = setTimeout(() => void load("", c.signal), 0);
    // Robot events also arrive as alerts; poll the log for the rest.
    const t = setInterval(() => void load("", c.signal), 10_000);
    return () => {
      c.abort();
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);
  return (
    <div className="robot-events">
      <select
        aria-label={tr("Minimum severity")}
        value={minSeverity}
        onChange={(e) => setMinSeverity(Number(e.target.value))}
      >
        <option value={Severity.UNSPECIFIED}>{tr("All severities")}</option>
        <option value={Severity.WARNING}>{tr("Warning and above")}</option>
        <option value={Severity.ERROR}>{tr("Error and above")}</option>
      </select>
      {events.map(({ event, receivedAt }) => (
        <div className="detail-row event-line" key={event?.eventId}>
          <span>
            <span className="mono">{time(receivedAt)}</span>{" "}
            {event?.message || event?.code}
          </span>
          <Badge
            tone={
              (event?.severity ?? 0) >= Severity.ERROR
                ? "amber"
                : event?.severity === Severity.WARNING
                  ? "amber"
                  : "muted"
            }
          >
            {EventCategory[event?.category ?? 0]} · {event?.code}
          </Badge>
        </div>
      ))}
      {!events.length && (
        <p className="inline-notice">{tr("No robot events recorded.")}</p>
      )}
      {next && (
        <button className="button full" onClick={() => void load(next)}>
          {tr("Load older events")}
        </button>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

/** Quarantine (fleet.maintain) and lease revocation (control.revoke). */
export function RobotAdmin({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robotId]);
  const lease = useBackend((s) => s.lease);
  const principal = useBackend((s) => s.principal);
  const canMaintain = usePermission("fleet.maintain");
  const canRevoke = usePermission("control.revoke");
  const [dialog, setDialog] = useState<"quarantine" | "revoke" | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!raw || (!canMaintain && !canRevoke)) return null;
  const foreignLease =
    !!lease &&
    lease.robotId === robotId &&
    lease.operatorId !== principal?.subject;
  async function submit() {
    if (!api || !dialog) return;
    setBusy(true);
    setError("");
    try {
      if (dialog === "quarantine") {
        const r = await api.fleet.setRobotEnabled({
          robotId,
          enabled: !raw!.enabled,
          reason: reason.trim(),
        });
        if (r.robot) putRobot(r.robot);
      } else {
        await api.control.revokeLease({ robotId, reason: reason.trim() });
        useBackend.setState({ lease: undefined });
      }
      setDialog(null);
      setReason("");
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }
  const needsReason =
    dialog === "revoke" || (dialog === "quarantine" && raw.enabled);
  return (
    <section className="robot-admin">
      <div className="panel-title">
        <h3>
          {raw.enabled ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}
          {tr("Maintenance")}
        </h3>
        <Badge tone={raw.enabled ? "green" : "amber"}>
          {raw.enabled ? tr("ENABLED") : tr("QUARANTINED")}
        </Badge>
      </div>
      <div className="command-buttons">
        {canMaintain && (
          <button className="button" onClick={() => setDialog("quarantine")}>
            {raw.enabled ? tr("Quarantine robot") : tr("Re-enable robot")}
          </button>
        )}
        {canRevoke && (
          <button
            className="button"
            disabled={!lease}
            title={lease ? `${lease.operatorName}` : tr("No active lease")}
            onClick={() => setDialog("revoke")}
          >
            <UserX size={13} />
            {tr("Revoke lease")}
          </button>
        )}
      </div>
      {foreignLease && (
        <p className="small muted">
          {tr("Controlled by")} {lease!.operatorName}
        </p>
      )}
      {error && !dialog && <p className="form-error">{error}</p>}
      {dialog && (
        <Modal
          title={tr(
            dialog === "revoke"
              ? "Revoke control lease"
              : raw.enabled
                ? "Quarantine robot"
                : "Re-enable robot",
          )}
          onClose={() => setDialog(null)}
        >
          <p className="small">
            {tr(
              dialog === "revoke"
                ? "The operator loses control immediately. The edge stops accepting their setpoints."
                : raw.enabled
                  ? "A quarantined robot refuses leases, uploads and every command except STOP."
                  : "The robot accepts leases, uploads and commands again.",
            )}
          </p>
          {needsReason && (
            <label className="field-label">
              {tr("Reason (audited)")}
              <input
                autoFocus
                value={reason}
                maxLength={200}
                aria-label={tr("Reason")}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
          {error && <p className="form-error">{error}</p>}
          <div className="robot-form-actions">
            <button className="button" onClick={() => setDialog(null)}>
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy || (needsReason && !reason.trim())}
              onClick={() => void submit()}
            >
              {tr("Confirm")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
