"use client";
// Control panel: lease, STOP, hold, arm/mode commands and dead-man teleop buttons.
import type { MessageInitShape } from "@bufbuild/protobuf";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  ArrowDown,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Square,
  LockKeyhole,
  ArrowUpFromLine,
  ArrowDownToLine,
} from "lucide-react";
import {
  useBackend,
  usePermission,
  canDriveRobot,
  newRequestId,
} from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { Code, ConnectError } from "@connectrpc/connect";
import { currentTeleop, teleopSafe } from "@/lib/backend/teleop";
import {
  commandCapability,
  commandAllowedInMode,
  commandKinds,
  supportsCommand,
} from "@/lib/robot-contract";
import { constrainManualVelocity } from "@/lib/manual-input";
import { Frame } from "@/gen/orgcs/urp/v1/common_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import {
  CommandStatus,
  IssueCommandRequestSchema,
} from "@/gen/orgcs/api/v1/control_service_pb";
import { useI18n } from "@/lib/i18n";
import { Badge, Modal } from "../ui";
import { ModeBar } from "./mode-bar";
import { TeleopPanel } from "./teleop-panel";
import { MissionRunControls } from "./mission-run-controls";
import { toast } from "@/lib/toast";
export function BackendControl({
  robotId,
  missionControls = true,
  stopTarget,
  active = true,
}: {
  robotId: string;
  missionControls?: boolean;
  /** Map workspace keeps the same STOP command available outside its panel. */
  stopTarget?: HTMLElement | null;
  active?: boolean;
}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robotId]);
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const lease = useBackend((s) => s.lease);
  const fleetLease = useBackend((s) => s.fleetLeases[robotId]);
  const principal = useBackend((s) => s.principal);
  const connected = useBackend((s) => s.connected); // Recompute the shared safety gate on stream changes.
  const commands = useBackend((s) => s.commands);
  const canLease = usePermission("control.lease");
  const canCommand = usePermission("control.command");
  const canStop = usePermission("control.stop");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<
    "arm" | "setMode" | "returnHome" | "takeoff" | null
  >(null);
  const [altitude, setAltitude] = useState(10);
  const [mode, setMode] = useState("");
  const [driving, setDriving] = useState(false);
  const velocity = commandCapability(raw, CommandKind.VELOCITY_SETPOINT);
  const owned =
    !!lease &&
    lease.robotId === robotId &&
    lease.operatorId === principal?.subject;
  // Owner or DRIVE share (members only). The server enforces it; the UI
  // just does not offer what would be refused.
  const canDrive = !!raw && canDriveRobot(raw, principal);
  const supported = (kind: CommandKind) =>
    commandAllowedInMode(raw, kind, snapshot?.state?.mode?.mode ?? "");
  const online = raw?.connectivity === 2 && raw.enabled;
  const telemetryReady = connected.telemetry && snapshot?.freshness === 1;
  const acquireReason = owned
    ? ""
    : !online
      ? "The robot is offline or quarantined."
      : fleetLease
        ? "Fleet mission retains control"
        : "";
  const armDeclared = supportsCommand(raw, CommandKind.ARM);
  const armAllowed = commandAllowedInMode(
    raw,
    CommandKind.ARM,
    snapshot?.state?.mode?.mode ?? "",
  );
  const armReason = !owned
    ? "Acquire control first"
    : !armAllowed
      ? "Command unavailable in the current mode"
      : "";
  // The lease session belongs to the runtime (selected robot); this panel
  // only drives it. Stop motion whenever the operator's attention goes.
  const session = { current: currentTeleop() };
  useEffect(() => {
    const stop = () => {
      currentTeleop()?.interrupt();
      setDriving(false);
    };
    window.addEventListener("blur", stop);
    const stopPointer = () => {
      currentTeleop()?.stopInput("pointer");
      setDriving(false);
    };
    window.addEventListener("pointerup", stopPointer);
    window.addEventListener("pointercancel", stopPointer);
    window.addEventListener("gamepaddisconnected", stop);
    const visibility = () => {
      if (document.hidden) stop();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      window.removeEventListener("blur", stop);
      window.removeEventListener("pointerup", stopPointer);
      window.removeEventListener("pointercancel", stopPointer);
      window.removeEventListener("gamepaddisconnected", stop);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [robotId]);
  useEffect(() => {
    if (!active) currentTeleop()?.interrupt();
  }, [active]);
  const permitted = teleopSafe(robotId);
  const velocityKey = JSON.stringify(velocity);
  useEffect(() => {
    currentTeleop()?.interrupt();
  }, [velocityKey]);
  useEffect(() => {
    if (!permitted) currentTeleop()?.interrupt();
  }, [permitted]);
  async function issue(
    command: NonNullable<
      MessageInitShape<typeof IssueCommandRequestSchema>["command"]
    >,
    confirmed = false,
  ) {
    if (!api) return;
    const current = useBackend.getState();
    if (
      command.case !== "stopMotion" &&
      (!command.case ||
        !commandAllowedInMode(
          current.registry[robotId],
          commandKinds[command.case] ?? CommandKind.UNSPECIFIED,
          current.snapshots[robotId]?.state?.mode?.mode ?? "",
        ) ||
        current.lease?.robotId !== robotId ||
        current.lease.operatorId !== current.principal?.subject)
    ) {
      setError(tr("Robot capabilities or control authority changed."));
      setConfirm(null);
      return;
    }
    if (
      command.case === "setMode" &&
      !current.registry[robotId]?.capabilities?.modes.includes(
        command.value.mode ?? "",
      )
    ) {
      setError(tr("Robot capabilities or control authority changed."));
      return;
    }
    setBusy(true);
    setError("");
    // One id per click: a retry after a lost response returns the same
    // command instead of sending it twice.
    const request = {
      robotId,
      requestId: newRequestId(),
      leaseId: command.case === "stopMotion" ? "" : (lease?.leaseId ?? ""),
      confirmed,
      command,
    };
    const robotName = raw?.displayName || robotId;
    const label =
      command.case === "arm"
        ? "Arm"
        : command.case === "disarm"
          ? "Disarm"
          : command.case === "stopMotion"
            ? "STOP"
            : command.case === "setMode"
              ? "PX4 mode"
              : "Command";
    try {
      const operation = api.control
        .issueCommand(request)
        .catch((e: unknown) => {
          const code = ConnectError.from(e).code;
          if (code === Code.Unavailable || code === Code.DeadlineExceeded)
            return api.control.issueCommand(request);
          throw e;
        })
        .then((result) => {
          const record = result.command;
          if (record)
            useBackend.setState((state) => ({
              commands: [
                record,
                ...state.commands.filter(
                  (command) => command.commandId !== record.commandId,
                ),
              ],
            }));
          if (
            record &&
            [
              CommandStatus.DENIED,
              CommandStatus.REJECTED,
              CommandStatus.FAILED,
              CommandStatus.EXPIRED,
            ].includes(record.status)
          )
            throw new Error(record.message || CommandStatus[record.status]);
          return result;
        });
      if (command.case === "arm")
        await toast.promise(operation, {
          loading: { title: `${robotName} · ${tr("Arming…")}` },
          success: {
            title: `${robotName} · ${tr("Arm command accepted")}`,
          },
          error: (e) => ({
            title: `${robotName} · ${tr("Arm command rejected")}`,
            detail:
              e instanceof ConnectError ? apiError(e) : (e as Error).message,
          }),
        });
      else await operation;
      if (command.case !== "arm")
        toast.success(
          command.case === "stopMotion"
            ? `${robotName} · ${tr("STOP command sent")}`
            : `${robotName} · ${tr(`${label} command accepted`)}`,
        );
    } catch (e) {
      const message =
        e instanceof ConnectError ? apiError(e) : (e as Error).message;
      setError(message);
      if (command.case !== "arm")
        toast.error({
          title: `${robotName} · ${tr(`${label} command rejected`)}`,
          detail: message,
        });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  const drive = (
    event: React.PointerEvent<HTMLButtonElement>,
    vector: { x?: number; yaw?: number; z?: number },
  ) => {
    event.preventDefault();
    if (!teleopSafe(robotId) || !velocity) return;
    session.current?.selectInput("pointer");
    event.currentTarget.setPointerCapture(event.pointerId);
    session.current?.start(
      velocity,
      constrainManualVelocity(velocity.limits!, vector),
    );
    setDriving(true);
  };
  const stop = () => {
    session.current?.interrupt();
    setDriving(false);
  };
  const networkStop = (
    <div className="network-stop-block">
      <button
        className="button network-stop full"
        data-tour="stop"
        onClick={() => {
          stop();
          void issue({ case: "stopMotion", value: {} });
        }}
      >
        <Square size={14} />
        {tr("STOP · network command")}
      </button>
      <p className="small muted">
        {tr("Network STOP does not replace a physical E-stop.")}
      </p>
    </div>
  );
  return (
    <section className="backend-control">
      <div className="panel-title">
        <h3>
          <ShieldCheck size={14} />
          {tr("Control authority")}
        </h3>
        <LockKeyhole size={13} />
      </div>
      <div className="control-step connection-step">
        <span className="step-number">1</span>
        <div>
          <strong>{tr("Connection and health")}</strong>
          <span className="step-state">
            <i
              className={`dot ${online && telemetryReady ? "green" : "amber"}`}
            />
            {tr(
              !online
                ? "The robot is offline or quarantined."
                : telemetryReady
                  ? "Live telemetry ready"
                  : "Wait for fresh robot telemetry.",
            )}
          </span>
        </div>
      </div>
      {canStop &&
        (stopTarget ? createPortal(networkStop, stopTarget) : networkStop)}
      <div className={`control-step ${owned ? "step-complete" : ""}`}>
        <span className="step-number">2</span>
        <div className="control-step-content">
          <div className="control-step-heading">
            <strong>{tr("Acquire control")}</strong>
            <span>{owned ? tr("Control acquired") : tr("Required")}</span>
          </div>
          <div className="detail-row">
            <span>{tr("Operator lease")}</span>
            <b>
              {lease
                ? owned
                  ? `${lease.operatorName} (${tr("you")})`
                  : lease.operatorName
                : tr("Free")}
            </b>
          </div>
          {!canDrive && (
            <p
              className="view-only"
              title={tr(
                "Only the owner and members it shares drive access with can take control.",
              )}
            >
              {tr("View only")}
            </p>
          )}
          {canLease &&
            canDrive &&
            !!raw?.capabilities?.controls.some(
              (c) =>
                c.kind !== CommandKind.STOP_MOTION &&
                supportsCommand(raw, c.kind),
            ) && (
              <button
                className="button full"
                disabled={busy || !online || (owned && !!fleetLease)}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    if (owned) {
                      await session.current?.release();
                      useBackend.setState({ lease: undefined });
                      toast.success(
                        `${raw?.displayName || robotId} · ${tr("Control released")}`,
                      );
                    } else {
                      const acquired = await session.current?.acquire();
                      if (acquired) {
                        useBackend.setState({ lease: acquired });
                        toast.success(
                          `${raw?.displayName || robotId} · ${tr("Control acquired")}`,
                        );
                      }
                    }
                  } catch (e) {
                    const message = apiError(e);
                    setError(message);
                    toast.error({
                      title: `${raw?.displayName || robotId} · ${tr(owned ? "Could not release control" : "Could not acquire control")}`,
                      detail: message,
                    });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {owned && fleetLease
                  ? tr("Fleet mission retains control")
                  : owned
                    ? tr("Release control")
                    : tr("Acquire control")}
              </button>
            )}
          {acquireReason && (
            <p className="control-block-reason" role="status">
              {tr(acquireReason)}
            </p>
          )}
        </div>
      </div>
      <div className={`control-step ${owned ? "" : "step-locked"}`}>
        <span className="step-number">3</span>
        <div className="control-step-content">
          <ModeBar robotId={robotId} />
        </div>
      </div>
      <div className={`control-step ${owned ? "" : "step-locked"}`}>
        <span className="step-number">4</span>
        <div className="control-step-content">
          <div className="control-step-heading">
            <strong>{tr("Arm and safety commands")}</strong>
            <span>
              {snapshot?.state?.mode?.armed ? tr("ARMED") : tr("Disarmed")}
            </span>
          </div>
          {canCommand && owned && (
            <div className="command-buttons">
              {supported(CommandKind.HOLD) && (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => void issue({ case: "hold", value: {} })}
                >
                  {tr("Hold")}
                </button>
              )}
              {armDeclared && (
                <button
                  className="button"
                  disabled={busy || !armAllowed}
                  onClick={() => setConfirm("arm")}
                >
                  {tr("Arm")}
                </button>
              )}
              {supported(CommandKind.DISARM) && (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => void issue({ case: "disarm", value: {} })}
                >
                  {tr("Disarm")}
                </button>
              )}
              {supported(CommandKind.RETURN_HOME) && (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => setConfirm("returnHome")}
                >
                  {tr("Return home")}
                </button>
              )}
              {supported(CommandKind.TAKEOFF) && (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => setConfirm("takeoff")}
                >
                  {tr("Takeoff")}
                </button>
              )}
              {supported(CommandKind.LAND) && (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => void issue({ case: "land", value: {} })}
                >
                  {tr("Land")}
                </button>
              )}
            </div>
          )}
          {canCommand && !owned && armDeclared && (
            <button className="button full" disabled>
              {tr("Arm")}
            </button>
          )}
          {armReason && armDeclared && (
            <p className="control-block-reason" role="status">
              {tr(armReason)}
              {owned && !armAllowed && (
                <> · {tr("Choose the required PX4 flight mode below.")}</>
              )}
            </p>
          )}
          {supportsCommand(raw, CommandKind.SET_MODE) &&
            !!raw?.capabilities?.modes.length && (
              <details className="advanced-flight-mode">
                <summary>{tr("PX4 flight mode (advanced)")}</summary>
                <p>
                  {tr(
                    "This changes the autopilot flight mode. It does not select web Manual control.",
                  )}
                </p>
                <select
                  aria-label={tr("PX4 flight mode")}
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                  disabled={!owned}
                >
                  <option value="">{tr("Select mode")}</option>
                  {raw.capabilities.modes.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
                <button
                  className="button full"
                  disabled={
                    busy ||
                    !owned ||
                    !supported(CommandKind.SET_MODE) ||
                    !raw?.capabilities?.modes.includes(mode)
                  }
                  onClick={() => setConfirm("setMode")}
                >
                  {tr("Set PX4 flight mode")}
                </button>
                {!supported(CommandKind.SET_MODE) && (
                  <p className="control-block-reason" role="status">
                    {tr("Command unavailable in the current mode")}
                  </p>
                )}
              </details>
            )}
        </div>
      </div>
      <div className={`control-step drive-step ${owned ? "" : "step-locked"}`}>
        <span className="step-number">5</span>
        <div className="control-step-content">
          <div className="control-step-heading">
            <strong>{tr("Drive or run a mission")}</strong>
            <span>
              {owned ? tr("Choose one input") : tr("Acquire control first")}
            </span>
          </div>
          {canCommand && (!velocity || velocity.frame !== Frame.BODY_FLU) && (
            <p className="control-block-reason" role="status">
              {tr(
                "Keyboard/gamepad unavailable: this robot does not declare BODY_FLU velocity control.",
              )}
            </p>
          )}
          {active &&
            canDrive &&
            owned &&
            canCommand &&
            velocity &&
            velocity.frame === Frame.BODY_FLU && (
              <TeleopPanel
                robotId={robotId}
                permitted={!!permitted}
                canStop={canStop}
                onStop={() => {
                  stop();
                  void issue({ case: "stopMotion", value: {} });
                }}
              />
            )}
          {missionControls && (
            <MissionRunControls key={robotId} robotId={robotId} />
          )}
          {canCommand && velocity && (
            <>
              <div className={`drive-pad ${driving ? "driving" : ""}`}>
                <button
                  className="button"
                  aria-label={tr("Hold to move forward")}
                  disabled={!permitted}
                  onPointerDown={(e) =>
                    drive(e, {
                      x: Math.min(0.25, velocity.limits?.maxLinearXMps ?? 0),
                    })
                  }
                  onPointerUp={() => session.current?.stopInput("pointer")}
                  onPointerCancel={() => session.current?.stopInput("pointer")}
                  onLostPointerCapture={() =>
                    session.current?.stopInput("pointer")
                  }
                >
                  <ArrowUp size={18} />
                </button>
                <button
                  className="button"
                  aria-label={tr(
                    velocity.limits?.minTurnRadiusM
                      ? "Hold to curve left"
                      : "Hold to turn left",
                  )}
                  disabled={!permitted}
                  onPointerDown={(e) =>
                    drive(e, {
                      x: velocity.limits?.minTurnRadiusM ? 0.15 : 0,
                      yaw: Math.min(
                        0.3,
                        velocity.limits?.maxAngularZRadps ?? 0,
                      ),
                    })
                  }
                  onPointerUp={() => session.current?.stopInput("pointer")}
                  onPointerCancel={() => session.current?.stopInput("pointer")}
                  onLostPointerCapture={() =>
                    session.current?.stopInput("pointer")
                  }
                >
                  <RotateCcw size={18} />
                </button>
                <Badge tone={permitted ? "green" : "muted"}>
                  {tr("DEAD-MAN")}
                </Badge>
                <button
                  className="button"
                  aria-label={tr(
                    velocity.limits?.minTurnRadiusM
                      ? "Hold to curve right"
                      : "Hold to turn right",
                  )}
                  disabled={!permitted}
                  onPointerDown={(e) =>
                    drive(e, {
                      x: velocity.limits?.minTurnRadiusM ? 0.15 : 0,
                      yaw: -Math.min(
                        0.3,
                        velocity.limits?.maxAngularZRadps ?? 0,
                      ),
                    })
                  }
                  onPointerUp={() => session.current?.stopInput("pointer")}
                  onPointerCancel={() => session.current?.stopInput("pointer")}
                  onLostPointerCapture={() =>
                    session.current?.stopInput("pointer")
                  }
                >
                  <RotateCw size={18} />
                </button>
                <button
                  className="button"
                  aria-label={tr("Hold to move backward")}
                  disabled={!permitted || velocity.limits?.forwardOnly}
                  onPointerDown={(e) =>
                    drive(e, {
                      x: -Math.min(0.25, velocity.limits?.maxLinearXMps ?? 0),
                    })
                  }
                  onPointerUp={() => session.current?.stopInput("pointer")}
                  onPointerCancel={() => session.current?.stopInput("pointer")}
                  onLostPointerCapture={() =>
                    session.current?.stopInput("pointer")
                  }
                >
                  <ArrowDown size={18} />
                </button>
              </div>
              {!!velocity.limits?.maxLinearZMps && (
                <div className="command-buttons">
                  <button
                    className="button"
                    disabled={!permitted}
                    onPointerDown={(e) =>
                      drive(e, {
                        z: Math.min(0.2, velocity.limits!.maxLinearZMps),
                      })
                    }
                    onPointerUp={() => session.current?.stopInput("pointer")}
                    onPointerCancel={() =>
                      session.current?.stopInput("pointer")
                    }
                    onLostPointerCapture={() =>
                      session.current?.stopInput("pointer")
                    }
                  >
                    <ArrowUpFromLine size={14} />
                    {tr("Hold to ascend")}
                  </button>
                  <button
                    className="button"
                    disabled={!permitted}
                    onPointerDown={(e) =>
                      drive(e, {
                        z: -Math.min(0.2, velocity.limits!.maxLinearZMps),
                      })
                    }
                    onPointerUp={() => session.current?.stopInput("pointer")}
                    onPointerCancel={() =>
                      session.current?.stopInput("pointer")
                    }
                    onLostPointerCapture={() =>
                      session.current?.stopInput("pointer")
                    }
                  >
                    <ArrowDownToLine size={14} />
                    {tr("Hold to descend")}
                  </button>
                </div>
              )}
              <p className="small muted">
                {tr(
                  "Hold a direction to send fresh setpoints at 10 Hz. Release, blur or hide this tab to stop sending.",
                )}
              </p>
            </>
          )}
        </div>
      </div>
      {snapshot?.state?.control?.watchdogTripped && (
        <p className="form-error">
          {tr("Edge watchdog tripped. Remote motion is disabled.")}
        </p>
      )}
      {snapshot?.state?.control?.estopEngaged && (
        <p className="form-error">{tr("Physical E-stop engaged.")}</p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {commands.slice(0, 8).map((c) => (
        <div className="command-result" key={c.commandId}>
          <Badge
            tone={
              c.status === CommandStatus.APPLIED ||
              c.status === CommandStatus.ACCEPTED
                ? "green"
                : c.status === CommandStatus.SENT
                  ? "muted"
                  : "amber"
            }
          >
            {CommandStatus[c.status]}
          </Badge>
          <span>
            <span className="mono">
              {c.issuedAt
                ? new Date(
                    Number(c.issuedAt.seconds) * 1000,
                  ).toLocaleTimeString("en-GB")
                : ""}
            </span>{" "}
            {CommandKind[c.kind]}
            {c.message ? ` · ${c.message}` : ""}
          </span>
        </div>
      ))}
      {confirm && (
        <Modal
          title={tr("Confirm robot command")}
          onClose={() => setConfirm(null)}
        >
          <p className="small">
            {confirm === "arm"
              ? tr("Arm this robot?")
              : confirm === "returnHome"
                ? tr("Return this robot to its home position?")
                : confirm === "takeoff"
                  ? tr("Take off to the altitude below (relative to home)?")
                  : tr("Change robot mode?")}
            {confirm === "setMode" ? ` ${mode}` : ""}
          </p>
          {confirm === "takeoff" && (
            <label className="field-label">
              {tr("Altitude (m)")}
              <input
                type="number"
                min="1"
                max="120"
                value={altitude}
                onChange={(e) => setAltitude(Number(e.target.value))}
              />
            </label>
          )}
          <div className="robot-form-actions">
            <button className="button" onClick={() => setConfirm(null)}>
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy || !owned}
              onClick={() =>
                void issue(
                  confirm === "arm"
                    ? { case: "arm", value: {} }
                    : confirm === "returnHome"
                      ? { case: "returnHome", value: {} }
                      : confirm === "takeoff"
                        ? {
                            case: "takeoff",
                            value: { altitudeRelHomeM: altitude },
                          }
                        : { case: "setMode", value: { mode } },
                  true,
                )
              }
            >
              {tr("Confirm")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
