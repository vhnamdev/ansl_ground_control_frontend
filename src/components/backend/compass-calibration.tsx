"use client";
// Setup step: start the autopilot's compass calibration and follow its
// progress through the robot event log. This is the only command the setup
// wizard sends (calibration start / cancel), after an explicit confirmation.
import { useEffect, useRef, useState } from "react";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  useBackend,
  usePermission,
  newRequestId,
  canDriveRobot,
} from "@/lib/backend/store";
import { currentTeleop } from "@/lib/backend/teleop";
import { apiError } from "@/lib/backend/api";
import { supportsCommand } from "@/lib/robot-contract";
import {
  CAL_TIMEOUT_MS,
  calStarted,
  foldCalibration,
  type CalState,
} from "@/lib/compass-calibration";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { useI18n } from "@/lib/i18n";

const POLL_MS = 1500;

export function CompassCalibration({
  robotId,
  live,
}: {
  robotId: string;
  live: boolean;
}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robotId]);
  const principal = useBackend((s) => s.principal);
  const state = useBackend((s) => s.snapshots[robotId]?.state);
  const canCommand = usePermission("control.command");
  const [confirmed, setConfirmed] = useState(false);
  const [cal, setCalState] = useState<CalState | null>(null);
  // The fold mutates `seen`, so it must not run inside a (StrictMode-doubled) state updater.
  const calRef = useRef<CalState | null>(null);
  const setCal = (next: CalState | null) => {
    calRef.current = next;
    setCalState(next);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seen = useRef(new Set<string>());
  const startedAt = useRef(0);

  const armed = !!state?.mode?.armed;
  const op = state?.mode?.operatingMode ?? OperatingMode.UNSPECIFIED;
  const running = cal?.phase === "running";
  const reason = !supportsCommand(raw, CommandKind.COMPASS_CALIBRATION)
    ? "This robot does not support compass calibration."
    : !raw || !canDriveRobot(raw, principal) || !canCommand
      ? "You need permission to control this robot."
      : !live
        ? "The robot is offline or its data is not fresh."
        : armed
          ? "Disarm the robot first."
          : op !== OperatingMode.IDLE && op !== OperatingMode.UNSPECIFIED
            ? "Switch the robot to Idle first."
            : "";

  async function issue(cancel: boolean) {
    let l = useBackend.getState().lease;
    if (!(l && l.robotId === robotId && l.operatorId === principal?.subject)) {
      l = await currentTeleop()?.acquire();
      if (!l) throw new Error(tr("Could not take control of the robot."));
      useBackend.setState({ lease: l });
    }
    const request = {
      robotId,
      leaseId: l.leaseId,
      confirmed: true,
      requestId: newRequestId(),
      command: {
        case: "compassCalibration" as const,
        value: { cancel },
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
  }

  async function run(cancel: boolean) {
    if (!api || busy) return;
    setBusy(true);
    setError("");
    try {
      if (!cancel) {
        // Events already in the log belong to earlier runs.
        const before = await api.audit.listRobotEvents({
          robotId,
          pageSize: 100,
        });
        seen.current = new Set(
          before.events.map((e) => e.event?.eventId ?? ""),
        );
      }
      await issue(cancel);
      if (cancel) {
        if (calRef.current) setCal({ ...calRef.current, phase: "cancelled" });
      } else {
        startedAt.current = Date.now();
        setCal(calStarted);
      }
    } catch (e) {
      setError(e instanceof ConnectError ? apiError(e) : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!running || !api) return;
    const poll = async () => {
      if (Date.now() - startedAt.current > CAL_TIMEOUT_MS) {
        if (calRef.current?.phase === "running")
          setCal({
            ...calRef.current,
            phase: "failed",
            message: "Calibration timed out.",
          });
        return;
      }
      try {
        const r = await api.audit.listRobotEvents({ robotId, pageSize: 100 });
        const events = r.events.flatMap((s) =>
          s.event
            ? [
                {
                  eventId: s.event.eventId,
                  code: s.event.code,
                  message: s.event.message,
                  attributes: s.event.attributes,
                },
              ]
            : [],
        );
        if (calRef.current)
          setCal(foldCalibration(calRef.current, events, seen.current));
      } catch {
        /* transient: the next poll retries until the timeout */
      }
    };
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, api, robotId]);

  return (
    <div className="setup-content">
      <h3>{tr("Compass calibration")}</h3>
      <p>
        {tr(
          "The vehicle must be disarmed. You will rotate the vehicle through all orientations: for a ground vehicle, lift it and turn it by hand as the autopilot instructs. Keep away from metal, magnets and cables.",
        )}
      </p>
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          disabled={running}
          onChange={(e) => setConfirmed(e.target.checked)}
        />{" "}
        {tr(
          "I understand: the vehicle is disarmed and I will rotate it by hand.",
        )}
      </label>
      {reason && (
        <p role="status" className="small muted">
          {tr(reason)}
        </p>
      )}
      <div className="robot-form-actions">
        <button
          type="button"
          className="button primary"
          disabled={!!reason || !confirmed || busy || running}
          onClick={() => void run(false)}
        >
          {tr("Start calibration")}
        </button>
        <button
          type="button"
          className="button"
          disabled={!running || busy}
          onClick={() => void run(true)}
        >
          {tr("Cancel calibration")}
        </button>
      </div>
      {cal && (
        <div aria-live="polite">
          <progress
            max={100}
            value={cal.percent}
            aria-label={tr("Calibration progress")}
          />{" "}
          <span className="small">{cal.percent}%</span>
          {cal.hint && running && <p className="small">{cal.hint}</p>}
          {cal.phase === "done" && (
            <p role="status">{tr("Compass calibration done.")}</p>
          )}
          {cal.phase === "cancelled" && (
            <p role="status">{tr("Compass calibration cancelled.")}</p>
          )}
          {cal.phase === "failed" && (
            <p role="alert" className="form-error">
              {tr("Compass calibration failed.")}{" "}
              {cal.message && tr(cal.message)}
            </p>
          )}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
