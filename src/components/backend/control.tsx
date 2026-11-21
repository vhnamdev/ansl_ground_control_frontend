"use client";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { useEffect, useState } from "react";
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
import { currentTeleop } from "@/lib/backend/teleop";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { Frame } from "@/gen/orgcs/urp/v1/common_pb";
import {
  CommandStatus,
  IssueCommandRequestSchema,
} from "@/gen/orgcs/api/v1/control_service_pb";
import { useI18n } from "@/lib/i18n";
import { Badge, Modal } from "../ui";
import { ModeBar } from "./mode-bar";
export function BackendControl({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robotId]);
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const lease = useBackend((s) => s.lease);
  const principal = useBackend((s) => s.principal);
  const linked = useBackend((s) => s.connected);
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
  const velocity = raw?.capabilities?.controls.find(
    (c) => c.kind === CommandKind.VELOCITY_SETPOINT,
  );
  const owned = !!lease && lease.operatorId === principal?.subject;
  // Owner or DRIVE share (members only). The server enforces it; the UI
  // just does not offer what would be refused.
  const canDrive = !!raw && canDriveRobot(raw, principal);
  const supported = (kind: CommandKind) =>
    !!raw?.capabilities?.controls.some((c) => c.kind === kind);
  // The lease session belongs to the runtime (selected robot); this panel
  // only drives it. Stop motion whenever the operator's attention goes.
  const session = { current: currentTeleop() };
  useEffect(() => {
    const stop = () => {
      currentTeleop()?.stop();
      setDriving(false);
    };
    window.addEventListener("blur", stop);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("gamepaddisconnected", stop);
    const visibility = () => {
      if (document.hidden) stop();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      window.removeEventListener("blur", stop);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("gamepaddisconnected", stop);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [robotId]);
  const permitted =
    owned &&
    canCommand &&
    snapshot?.freshness === 1 &&
    !!snapshot.state?.mode?.armed &&
    !snapshot.state.control?.watchdogTripped &&
    !snapshot.state.control?.estopEngaged &&
    !!linked.control &&
    !!linked.telemetry &&
    !!linked.fleet &&
    raw?.enabled &&
    velocity?.frame === Frame.BODY_FLU &&
    (velocity.allowedModes.length === 0 ||
      velocity.allowedModes.includes(snapshot.state.mode.mode));
  useEffect(() => {
    if (!permitted) currentTeleop()?.stop();
  }, [permitted]);
  async function issue(
    command: NonNullable<
      MessageInitShape<typeof IssueCommandRequestSchema>["command"]
    >,
    confirmed = false,
  ) {
    if (!api) return;
    setBusy(true);
    setError("");
    // One id per click: a retry after a lost response returns the same
    // command instead of sending it twice (spec §7.4).
    const request = {
      robotId,
      requestId: newRequestId(),
      leaseId: command.case === "stopMotion" ? "" : (lease?.leaseId ?? ""),
      confirmed,
      command,
    };
    try {
      const result = await api.control
        .issueCommand(request)
        .catch((e: unknown) => {
          const code = ConnectError.from(e).code;
          if (code === Code.Unavailable || code === Code.DeadlineExceeded)
            return api.control.issueCommand(request);
          throw e;
        });
      if (result.command) {
        const record = result.command;
        useBackend.setState((s) => ({
          commands: [
            record,
            ...s.commands.filter((c) => c.commandId !== record.commandId),
          ],
        }));
      }
    } catch (e) {
      setError(apiError(e));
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
    if (!permitted || !velocity) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    session.current?.start(velocity, vector);
    setDriving(true);
  };
  const stop = () => {
    session.current?.stop();
    setDriving(false);
  };
  return (
    <section className="backend-control">
      <div className="panel-title">
        <h3>
          <ShieldCheck size={14} />
          {tr("Control authority")}
        </h3>
        <LockKeyhole size={13} />
      </div>
      <ModeBar robotId={robotId} />
      {canStop && (
        <>
          <button
            className="button network-stop full"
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
        </>
      )}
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
          (c) => c.kind !== CommandKind.STOP_MOTION,
        ) && (
          <button
            className="button full"
            disabled={busy || raw?.connectivity !== 2 || !raw.enabled}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                if (owned) {
                  useBackend.setState({ lease: undefined });
                  await session.current?.release();
                } else {
                  const acquired = await session.current?.acquire();
                  if (acquired) useBackend.setState({ lease: acquired });
                }
              } catch (e) {
                setError(apiError(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {owned ? tr("Release control") : tr("Acquire control")}
          </button>
        )}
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
          {supported(CommandKind.ARM) && (
            <button
              className="button"
              disabled={busy}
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
          {supported(CommandKind.MISSION_PAUSE) && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void issue({ case: "missionPause", value: {} })}
            >
              {tr("Pause mission")}
            </button>
          )}
          {supported(CommandKind.MISSION_RESUME) && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void issue({ case: "missionResume", value: {} })}
            >
              {tr("Resume mission")}
            </button>
          )}
          {supported(CommandKind.MISSION_ABORT) && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void issue({ case: "missionAbort", value: {} })}
            >
              {tr("Abort mission")}
            </button>
          )}
          {supported(CommandKind.SET_MODE) &&
            !!raw?.capabilities?.modes.length && (
              <>
                <select
                  aria-label={tr("Control mode")}
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                >
                  <option value="">{tr("Select mode")}</option>
                  {raw.capabilities.modes.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
                <button
                  className="button"
                  disabled={busy || !mode}
                  onClick={() => setConfirm("setMode")}
                >
                  {tr("Set mode")}
                </button>
              </>
            )}
        </div>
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
              onPointerUp={stop}
              onPointerCancel={stop}
              onLostPointerCapture={stop}
            >
              <ArrowUp size={18} />
            </button>
            <button
              className="button"
              aria-label={tr("Hold to turn left")}
              disabled={!permitted}
              onPointerDown={(e) =>
                drive(e, {
                  yaw: Math.min(0.3, velocity.limits?.maxAngularZRadps ?? 0),
                })
              }
              onPointerUp={stop}
              onPointerCancel={stop}
              onLostPointerCapture={stop}
            >
              <RotateCcw size={18} />
            </button>
            <Badge tone={permitted ? "green" : "muted"}>{tr("DEAD-MAN")}</Badge>
            <button
              className="button"
              aria-label={tr("Hold to turn right")}
              disabled={!permitted}
              onPointerDown={(e) =>
                drive(e, {
                  yaw: -Math.min(0.3, velocity.limits?.maxAngularZRadps ?? 0),
                })
              }
              onPointerUp={stop}
              onPointerCancel={stop}
              onLostPointerCapture={stop}
            >
              <RotateCw size={18} />
            </button>
            <button
              className="button"
              aria-label={tr("Hold to move backward")}
              disabled={!permitted}
              onPointerDown={(e) =>
                drive(e, {
                  x: -Math.min(0.25, velocity.limits?.maxLinearXMps ?? 0),
                })
              }
              onPointerUp={stop}
              onPointerCancel={stop}
              onLostPointerCapture={stop}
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
                  drive(e, { z: Math.min(0.2, velocity.limits!.maxLinearZMps) })
                }
                onPointerUp={stop}
                onPointerCancel={stop}
                onLostPointerCapture={stop}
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
                onPointerUp={stop}
                onPointerCancel={stop}
                onLostPointerCapture={stop}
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
