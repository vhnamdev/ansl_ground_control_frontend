"use client";
import { useState } from "react";
import { Gamepad2, Route, Bot } from "lucide-react";
import { Code, ConnectError } from "@connectrpc/connect";
import { useBackend, canDriveRobot, newRequestId } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { useI18n } from "@/lib/i18n";
import { Modal } from "../ui";

/** Display name of an operating mode (spec §8). */
export function operatingModeName(m?: OperatingMode) {
  switch (m) {
    case OperatingMode.IDLE:
      return "IDLE";
    case OperatingMode.MANUAL:
      return "MANUAL";
    case OperatingMode.MISSION:
      return "MISSION";
    case OperatingMode.AI:
      return "AI";
  }
  return "UNKNOWN";
}

/**
 * Who drives the robot, as the edge reports it: MANUAL comes only from the RC
 * switches; Mission and AI are chosen here. The server and the edge
 * enforce every rule again; this only offers what would be accepted.
 */
export function ModeBar({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robotId]);
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const lease = useBackend((s) => s.lease);
  const principal = useBackend((s) => s.principal);
  const [confirm, setConfirm] = useState<OperatingMode | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mode = snapshot?.state?.mode;
  const op = mode?.operatingMode ?? OperatingMode.UNSPECIFIED;
  const rc = mode?.rc;
  const manual = op === OperatingMode.MANUAL;
  const supported = !!raw?.capabilities?.controls.some(
    (c) => c.kind === CommandKind.SET_OPERATING_MODE,
  );
  const owned =
    !!lease &&
    lease.robotId === robotId &&
    lease.operatorId === principal?.subject;
  const canDrive = !!raw && canDriveRobot(raw, principal);
  const blocked = manual
    ? "RC manual mode is active"
    : !supported
      ? "Selected with the RC switch on this robot"
      : !canDrive
        ? "View only"
        : !owned
          ? "Acquire control first"
          : "";

  async function setMode(m: OperatingMode) {
    if (!api || !lease) return;
    setBusy(true);
    setError("");
    const request = {
      robotId,
      leaseId: lease.leaseId,
      confirmed: true,
      requestId: newRequestId(),
      command: { case: "setOperatingMode" as const, value: { mode: m } },
    };
    try {
      const r = await api.control.issueCommand(request).catch((e: unknown) => {
        const code = ConnectError.from(e).code;
        if (code === Code.Unavailable || code === Code.DeadlineExceeded)
          return api.control.issueCommand(request);
        throw e;
      });
      const c = r.command;
      if (
        c &&
        c.status !== CommandStatus.APPLIED &&
        c.status !== CommandStatus.ACCEPTED
      )
        setError(
          `${CommandStatus[c.status]}${c.message ? `: ${c.message}` : ""}`,
        );
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  const segment = (
    m: OperatingMode,
    label: string,
    Icon: typeof Route,
    disabled: boolean,
    title?: string,
  ) => (
    <button
      className={`mode-segment ${op === m ? "active" : ""}`}
      aria-pressed={op === m}
      disabled={disabled || busy}
      title={title}
      onClick={() => setConfirm(m)}
    >
      <Icon size={13} />
      {tr(label)}
    </button>
  );
  return (
    <div className="mode-bar" aria-label={tr("Operating mode")}>
      <div className="mode-bar-head">
        <span className="mini-label">{tr("OPERATING MODE")}</span>
        <b
          className={`mode-current mode-${operatingModeName(op).toLowerCase()}`}
        >
          {tr(operatingModeName(op))}
        </b>
      </div>
      <div className="mode-segments" role="group">
        <button
          className={`mode-segment readonly ${manual ? "active" : ""}`}
          aria-pressed={manual}
          disabled
          title={tr("Selected with the RC transmitter switches")}
        >
          <Gamepad2 size={13} />
          {tr("Manual")}
          <span className="mode-hint">RC</span>
        </button>
        {segment(
          OperatingMode.MISSION,
          "Mission",
          Route,
          !!blocked || op === OperatingMode.MISSION,
          tr(blocked) || undefined,
        )}
        {segment(
          OperatingMode.AI,
          "AI",
          Bot,
          !!blocked || op === OperatingMode.AI,
          tr(blocked) || undefined,
        )}
      </div>
      {(op === OperatingMode.MISSION || op === OperatingMode.AI) &&
        !blocked && (
          <button
            className="button full"
            disabled={busy}
            onClick={() => setConfirm(OperatingMode.IDLE)}
          >
            {tr("Back to Idle (stops autonomy)")}
          </button>
        )}
      <p className="small muted mode-rc">
        {rc?.present
          ? `${tr("RC")} ${rc.stale ? tr("(stale)") : ""} ${rc.channelsUs
              .slice(0, 8)
              .map((v, i) => `CH${i + 1} ${v}`)
              .join(" · ")}`
          : tr("RC: no signal reported")}
      </p>
      {blocked && blocked !== "View only" && (
        <p className="small muted">{tr(blocked)}</p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {confirm !== null && (
        <Modal
          title={tr(
            confirm === OperatingMode.MISSION
              ? "Switch to Mission mode"
              : confirm === OperatingMode.AI
                ? "Switch to AI mode"
                : "Switch to Idle",
          )}
          onClose={() => setConfirm(null)}
        >
          <p className="small">
            {tr(
              confirm === OperatingMode.MISSION
                ? "The robot may then run an uploaded mission when you press Start. The RC transmitter always overrides."
                : confirm === OperatingMode.AI
                  ? "The robot's AI stack drives. A running mission is paused first. The RC transmitter always overrides."
                  : "A running mission is paused and the vehicle holds position.",
            )}
          </p>
          <div className="robot-form-actions">
            <button className="button" onClick={() => setConfirm(null)}>
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy}
              onClick={() => void setMode(confirm)}
            >
              {tr("Switch")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
