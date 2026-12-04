"use client";
// Vehicle tuning (speed, turn gain) changed before a run, only while disarmed.
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  useBackend,
  usePermission,
  newRequestId,
  canDriveRobot,
} from "@/lib/backend/store";
import { currentTeleop } from "@/lib/backend/teleop";
import { apiError } from "@/lib/backend/api";
import { supportsCommand, commandAllowedInMode } from "@/lib/robot-contract";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import type { ParameterValue } from "@/gen/orgcs/urp/v1/state_pb";
import { useI18n } from "@/lib/i18n";
import { Modal } from "../ui";
import { toast } from "@/lib/toast";

/** Shows a value without float noise (PX4 stores float32). */
const fmt = (v: number) => String(Number(v.toFixed(3)));
const NO_PARAMETERS: readonly ParameterValue[] = [];

/**
 * Tuning parameters the robot lists (max speed, max yaw rate...), changed
 * before a run. The edge refuses any change while armed or out of range;
 * this only offers what would be accepted.
 */
export function VehicleParameters({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robotId]);
  const principal = useBackend((s) => s.principal);
  const lease = useBackend((s) => s.lease);
  const reportedParams = useBackend(
    (s) => s.snapshots[robotId]?.state?.parameters,
  );
  const params = reportedParams ?? NO_PARAMETERS;
  const armed = useBackend((s) => !!s.snapshots[robotId]?.state?.mode?.armed);
  const canCommand = usePermission("control.command");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{
    p: ParameterValue;
    value: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const supported = supportsCommand(raw, CommandKind.SET_PARAMETER);
  if (!supported || params.length === 0) return null;
  const canDrive = !!raw && canDriveRobot(raw, principal) && canCommand;
  const blocked = !canDrive
    ? "View only"
    : armed
      ? "Disarm the robot to change parameters."
      : "";

  async function apply(p: ParameterValue, value: number) {
    setBusy(true);
    setError("");
    setDone("");
    try {
      let l =
        lease &&
        lease.robotId === robotId &&
        lease.operatorId === principal?.subject
          ? lease
          : undefined;
      if (!l) {
        l = await currentTeleop()?.acquire();
        if (!l) throw new Error("Could not take control of the robot.");
        useBackend.setState({ lease: l });
      }
      const current = useBackend.getState();
      if (
        !commandAllowedInMode(
          current.registry[robotId],
          CommandKind.SET_PARAMETER,
          current.snapshots[robotId]?.state?.mode?.mode ?? "",
        )
      )
        throw new Error(tr("Robot capabilities or control authority changed."));
      const request = {
        robotId,
        leaseId: l.leaseId,
        confirmed: true,
        requestId: newRequestId(),
        command: {
          case: "setParameter" as const,
          value: { name: p.name, value },
        },
      };
      const r = await api!.control.issueCommand(request).catch((e: unknown) => {
        const code = ConnectError.from(e).code;
        if (code === Code.Unavailable || code === Code.DeadlineExceeded)
          return api!.control.issueCommand(request);
        throw e;
      });
      const st = r.command?.status ?? CommandStatus.UNSPECIFIED;
      if (st !== CommandStatus.APPLIED && st !== CommandStatus.ACCEPTED)
        throw new Error(
          `${CommandStatus[st]}${r.command?.message ? `: ${r.command.message}` : ""}`,
        );
      setDraft((d) => {
        const rest = { ...d };
        delete rest[p.name];
        return rest;
      });
      setDone(`${tr(p.label)} = ${fmt(value)} ${p.unit}`);
      toast.success({
        title: `${raw?.displayName || robotId} · ${tr("Parameter saved")}`,
        detail: `${tr(p.label)} = ${fmt(value)} ${p.unit}`,
      });
    } catch (e) {
      const message =
        e instanceof ConnectError ? apiError(e) : (e as Error).message;
      setError(message);
      toast.error({
        title: `${raw?.displayName || robotId} · ${tr("Parameter write rejected")}`,
        detail: message,
      });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  return (
    <section className="vehicle-params" aria-label={tr("Vehicle parameters")}>
      <div className="vehicle-params-head">
        <SlidersHorizontal size={14} />
        <span className="mini-label">{tr("VEHICLE PARAMETERS")}</span>
      </div>
      {params.map((p) => {
        const text = draft[p.name] ?? fmt(p.value);
        const value = Number(text);
        const valid =
          text.trim() !== "" &&
          Number.isFinite(value) &&
          value >= p.min &&
          value <= p.max;
        const changed = valid && Math.abs(value - p.value) > 1e-6;
        return (
          <div className="vehicle-param" key={p.name}>
            <label htmlFor={`param-${p.name}`}>
              {tr(p.label)}
              <span className="small muted">
                {" "}
                {fmt(p.min)}–{fmt(p.max)} {p.unit}
              </span>
            </label>
            <div className="vehicle-param-row">
              <input
                id={`param-${p.name}`}
                type="number"
                inputMode="decimal"
                min={p.min}
                max={p.max}
                step={p.max - p.min > 20 ? 1 : 0.1}
                value={text}
                disabled={!!blocked || busy}
                aria-invalid={!valid}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, [p.name]: e.target.value }))
                }
              />
              <span className="small muted">{p.unit}</span>
              <button
                className="button"
                disabled={!!blocked || busy || !changed}
                onClick={() => setConfirm({ p, value })}
              >
                {tr("Apply")}
              </button>
            </div>
          </div>
        );
      })}
      {blocked && blocked !== "View only" && (
        <p className="small muted">{tr(blocked)}</p>
      )}
      {done && (
        <p className="small" role="status">
          {tr("Saved on the robot:")} {done}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {confirm && (
        <Modal title={tr("Change parameter")} onClose={() => setConfirm(null)}>
          <p className="small">
            {tr(confirm.p.label)}: {fmt(confirm.p.value)} → {fmt(confirm.value)}{" "}
            {confirm.p.unit}
          </p>
          <p className="small muted">
            {tr(
              "The new value is saved on the autopilot and applies to every drive, including manual RC driving.",
            )}
          </p>
          <div className="robot-form-actions">
            <button className="button" onClick={() => setConfirm(null)}>
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy}
              onClick={() => void apply(confirm.p, confirm.value)}
            >
              {tr("Apply")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
