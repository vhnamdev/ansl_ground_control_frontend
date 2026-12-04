"use client";
// Operating mode bar: shows MANUAL/MISSION/AI and lets the operator pick
// Mission or AI when the robot allows it.
import { useState } from "react";
import { Gamepad2, Route, Bot } from "lucide-react";
import { Code, ConnectError } from "@connectrpc/connect";
import { useBackend, canDriveRobot, newRequestId } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { OperatingMode, RcLinkState } from "@/gen/orgcs/urp/v1/state_pb";
import { supportsCommand, commandAllowedInMode } from "@/lib/robot-contract";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { webSelectableModes } from "@/lib/manual-authority";
import { useI18n } from "@/lib/i18n";
import { Modal } from "../ui";
import { toast } from "@/lib/toast";

/** Display name of an operating mode. */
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
  const supported = supportsCommand(raw, CommandKind.SET_OPERATING_MODE);
  const owned =
    !!lease &&
    lease.robotId === robotId &&
    lease.operatorId === principal?.subject;
  const canDrive = !!raw && canDriveRobot(raw, principal);
  const blocked = !supported
    ? "Remote mode selection is not declared"
    : !commandAllowedInMode(
          raw,
          CommandKind.SET_OPERATING_MODE,
          mode?.mode ?? "",
        )
      ? "Command unavailable in the current mode"
      : !canDrive
        ? "View only"
        : !owned
          ? "Acquire control first"
          : "";

  async function setMode(m: OperatingMode) {
    if (!api || !lease) return;
    const current = useBackend.getState();
    if (
      !commandAllowedInMode(
        current.registry[robotId],
        CommandKind.SET_OPERATING_MODE,
        current.snapshots[robotId]?.state?.mode?.mode ?? "",
      )
    ) {
      setError(tr("Robot capabilities or control authority changed."));
      setConfirm(null);
      return;
    }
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
      ) {
        const message = `${CommandStatus[c.status]}${c.message ? `: ${c.message}` : ""}`;
        setError(message);
        toast.error({
          title: `${raw?.displayName || robotId} · ${tr("Operating mode rejected")}`,
          detail: message,
        });
      } else {
        toast.success(
          `${raw?.displayName || robotId} · ${tr("Operating mode changed")}`,
        );
      }
    } catch (e) {
      const message = apiError(e);
      setError(message);
      toast.error({
        title: `${raw?.displayName || robotId} · ${tr("Operating mode rejected")}`,
        detail: message,
      });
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
    <div
      className="mode-bar primary-mode-control"
      data-tour="control-modes"
      aria-label={tr("Operating mode")}
    >
      <div className="mode-bar-head">
        <span>
          <b>{tr("Operating mode")}</b>
          <small>{tr("Choose who drives the robot")}</small>
        </span>
        <b
          className={`mode-current mode-${operatingModeName(op).toLowerCase()}`}
        >
          {tr(operatingModeName(op))}
        </b>
      </div>
      <p className="mode-purpose">
        {tr(
          "This is the web control mode required before arming or using keyboard/gamepad input. It is separate from the PX4 flight mode below.",
        )}
      </p>
      <div className="mode-segments" role="group">
        {segment(
          OperatingMode.MANUAL,
          "Manual",
          Gamepad2,
          !webSelectableModes(raw) || !!blocked || op === OperatingMode.MANUAL,
          tr(
            !webSelectableModes(raw)
              ? "Robot firmware does not declare independent Manual control."
              : blocked,
          ) || undefined,
        )}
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
      {webSelectableModes(raw) && (
        <p className="small muted" role="status">
          {tr("RC link")}:{" "}
          {!rc?.linkStateFresh || rc.linkStateAgeMs >= 1000
            ? tr("Unknown")
            : rc.linkState === RcLinkState.ON
              ? "ON"
              : rc.linkState === RcLinkState.OFF
                ? "OFF"
                : tr("Unknown")}
        </p>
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
            confirm === OperatingMode.MANUAL
              ? "Switch to Manual mode"
              : confirm === OperatingMode.MISSION
                ? "Switch to Mission mode"
                : confirm === OperatingMode.AI
                  ? "Switch to AI mode"
                  : "Switch to Idle",
          )}
          onClose={() => setConfirm(null)}
        >
          <p className="small">
            {tr(
              confirm === OperatingMode.MANUAL
                ? "Manual driving: RC on uses RC; RC off allows keyboard/gamepad. Selecting a mode does not arm the vehicle."
                : confirm === OperatingMode.MISSION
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
