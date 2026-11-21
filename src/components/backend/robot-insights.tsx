"use client";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldAlert, ShieldCheck, UserX } from "lucide-react";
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
import { Badge, Modal } from "../ui";

const time = (t?: { seconds: bigint }) =>
  t ? new Date(Number(t.seconds) * 1000).toLocaleTimeString("en-GB") : "—";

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
  const values = samples
    .map(pick)
    .filter((v): v is number => v !== undefined && Number.isFinite(v));
  if (values.length < 2)
    return (
      <div className="trend">
        <div className="detail-row">
          <span>{tr(label)}</span>
          <b>—</b>
        </div>
      </div>
    );
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map(
      (v, i) =>
        `${((i / (values.length - 1)) * 156).toFixed(1)},${(36 - ((v - min) / span) * 32).toFixed(1)}`,
    )
    .join(" ");
  return (
    <div className="trend">
      <div className="detail-row">
        <span>{tr(label)}</span>
        <b>
          {values.at(-1)!.toFixed(1)} {unit}
          <small className="muted">
            {" "}
            · {min.toFixed(1)}–{max.toFixed(1)}
          </small>
        </b>
      </div>
      <svg
        viewBox="0 0 156 40"
        className="sparkline"
        role="img"
        aria-label={tr(label)}
      >
        <polyline
          points={points}
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

export function RobotHistory({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const samples = useBackend((s) => s.history[robotId]);
  const [minutes, setMinutes] = useState(15);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reload = useCallback(
    async (m: number) => {
      if (!api) return;
      setBusy(true);
      setError("");
      try {
        await loadHistory(api, robotId, m);
      } catch (e) {
        setError(apiError(e));
      } finally {
        setBusy(false);
      }
    },
    [api, robotId],
  );
  const list = samples ?? [];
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
            setMinutes(m);
            void reload(m);
          }}
        >
          {[15, 60, 360, 1440].map((m) => (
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
      <p className="small muted">
        {list.length} {tr("samples")} · {tr("GPS fix")}{" "}
        {list.length ? Math.round((fixes / list.length) * 100) : 0}% ·{" "}
        {tr("modes")}: {modes.join(", ") || "—"}
      </p>
      <Trend
        label="Ground speed"
        unit="m/s"
        samples={list}
        pick={(s) => s.groundSpeedMps}
        color="#b5ed75"
      />
      <Trend
        label="Battery"
        unit="%"
        samples={list}
        pick={(s) => (s.batteryPercent > 0 ? s.batteryPercent : undefined)}
        color="#f4ba65"
      />
      <Trend
        label="Heading"
        unit="°"
        samples={list}
        pick={(s) => s.headingDeg}
        color="#7cc4ff"
      />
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
