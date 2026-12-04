"use client";

import { useEffect, useRef, useState } from "react";
import { ControlSource, RcLinkState } from "@/gen/orgcs/urp/v1/state_pb";
import { GamepadInput } from "./gamepad-input";
import { Keyboard } from "lucide-react";
import { commandCapability } from "@/lib/robot-contract";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { useBackend } from "@/lib/backend/store";
import { manualAuthorityReason } from "@/lib/manual-authority";
import { keyboardVelocity, manualKey } from "@/lib/manual-input";
import { currentTeleop, teleopSafe } from "@/lib/backend/teleop";
import { useI18n } from "@/lib/i18n";

const directions: Record<string, { x?: number; yaw?: number }> = {
  w: { x: 1 },
  s: { x: -1 },
  a: { yaw: 1 },
  d: { yaw: -1 },
};

// The runtime owns the session/lease. Keyboard input is opt-in and focus scoped.
export function TeleopPanel({
  robotId,
  permitted,
  canStop,
  onStop,
}: {
  robotId: string;
  permitted: boolean;
  canStop: boolean;
  onStop: () => void;
}) {
  const tr = useI18n();
  const panel = useRef<HTMLElement>(null);
  const held = useRef(new Set<string>());
  const [focused, setFocused] = useState(false);
  const source = useBackend((s) => s.manualSource);
  const reversing = useBackend((s) => s.manualReversing);
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const connected = useBackend((s) => s.connected);
  const enabled = source === "keyboard";
  const localPriority = useBackend(
    (s) =>
      s.snapshots[robotId]?.state?.mode?.rc?.linkState === RcLinkState.ON ||
      s.snapshots[robotId]?.state?.control?.source === ControlSource.LOCAL,
  );
  const authorityReason = useBackend((s) =>
    manualAuthorityReason(s.registry[robotId], s.snapshots[robotId]?.state),
  );
  const capability = useBackend((s) =>
    commandCapability(s.registry[robotId], CommandKind.VELOCITY_SETPOINT),
  );
  const capabilityKey = JSON.stringify(capability);
  useEffect(() => {
    held.current.clear();
    currentTeleop()?.interrupt();
  }, [capabilityKey]);
  useEffect(() => {
    const keys = held.current;
    if (!permitted) {
      keys.clear();
      currentTeleop()?.interrupt();
    }
    const stop = () => {
      keys.clear();
      currentTeleop()?.interrupt();
      setFocused(false);
    };
    const visibility = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("blur", stop);

    document.addEventListener("visibilitychange", visibility);
    return () => {
      keys.clear();
      currentTeleop()?.interrupt();
      window.removeEventListener("blur", stop);

      document.removeEventListener("visibilitychange", visibility);
    };
  }, [robotId, permitted]);
  const stop = () => {
    held.current.clear();
    currentTeleop()?.stopInput("keyboard");
  };
  const moveKeyboard = () => {
    if (!capability?.limits || !teleopSafe(robotId)) {
      currentTeleop()?.stopInput("keyboard");
      return;
    }
    const vector = keyboardVelocity(capability.limits, held.current);
    if (!vector.x && !vector.yaw) currentTeleop()?.stopInput("keyboard");
    else currentTeleop()?.start(capability, vector, "keyboard");
  };
  useEffect(() => {
    if (source !== "keyboard") held.current.clear();
  }, [source]);
  const inputReason = authorityReason
    ? authorityReason
    : localPriority
      ? "RC / local control has priority. Remote input is disabled."
      : !connected.control || !connected.telemetry || !connected.fleet
        ? "Backend control or telemetry is not connected."
        : snapshot?.freshness !== 1
          ? "Wait for fresh robot telemetry."
          : !snapshot.state?.mode?.armed
            ? "Arm the robot before enabling manual input."
            : snapshot.state.control?.watchdogTripped
              ? "Edge watchdog tripped. Remote motion is disabled."
              : snapshot.state.control?.estopEngaged
                ? "Physical E-stop engaged."
                : capability?.allowedModes.length &&
                    !capability.allowedModes.includes(
                      snapshot.state.mode?.mode ?? "",
                    )
                  ? "Command unavailable in the current mode"
                  : !permitted
                    ? "Manual input is not ready. Enable it again."
                    : !enabled
                      ? "Enable keyboard control to send input."
                      : !focused
                        ? "Focus this panel to send keyboard input."
                        : "Ready — hold WASD to send input.";
  return (
    <section
      ref={panel}
      className="teleop-panel"
      tabIndex={0}
      aria-label={tr("Keyboard teleoperation")}
      onFocusCapture={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false);
          stop();
          currentTeleop()?.interrupt();
        }
      }}
      onKeyDown={(event) => {
        const key = manualKey(event.key);
        if (key === "escape") {
          stop();
          currentTeleop()?.interrupt();
          return;
        }
        if (
          key === " " &&
          event.target === event.currentTarget &&
          !event.repeat &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          event.preventDefault();
          currentTeleop()?.interrupt();
          if (canStop) onStop();
          return;
        }
        if (
          !enabled ||
          !permitted ||
          event.repeat ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.target !== event.currentTarget
        )
          return;
        const direction = directions[key];
        if (!direction || !capability?.limits || !teleopSafe(robotId)) return;
        event.preventDefault();
        held.current.add(key);
        moveKeyboard();
      }}
      onKeyUp={(event) => {
        const key = manualKey(event.key);
        if (directions[key]) {
          event.preventDefault();
          held.current.delete(key);
          if (enabled && event.target === event.currentTarget) moveKeyboard();
          else currentTeleop()?.stopInput("keyboard");
        }
      }}
    >
      <h4>
        <Keyboard size={14} /> {tr("Keyboard teleoperation")}
        <span
          className={`input-focus-state ${enabled && focused && permitted ? "ready" : ""}`}
        >
          <i
            className={`dot ${enabled && focused && permitted ? "green" : "amber"}`}
          />
          {tr(focused ? "Focused" : "Not focused")}
        </span>
      </h4>
      <button
        className="button full"
        disabled={!permitted}
        aria-pressed={enabled && permitted}
        onClick={() => {
          stop();
          if (enabled) currentTeleop()?.interrupt();
          else if (teleopSafe(robotId) && capability) {
            currentTeleop()?.selectInput("keyboard");
            currentTeleop()?.start(capability, { x: 0, yaw: 0 }, "keyboard");
          }
          panel.current?.focus();
        }}
      >
        {tr(
          enabled && permitted
            ? "Disable keyboard control"
            : "Enable keyboard control",
        )}
      </button>
      <p
        className={`manual-input-status ${enabled && focused && permitted ? "ready" : "blocked"}`}
        role="status"
      >
        {tr(inputReason)}
      </p>
      <p className="small muted">
        {tr(
          "Hold WASD to move. Space sends network STOP. Releasing a key or leaving this panel stops input.",
        )}
      </p>
      <p className="mono">
        {capability?.limits?.forwardOnly
          ? "W ↑ · W+A ↶ · W+D ↷ · Space ■"
          : capability?.limits?.forwardOnly === false
            ? `W/↑ · S/↓ ${tr("Reverse")} · A/← ↶ · D/→ ↷ · Space ■`
            : "W ↑ · A ↶ · D ↷ · Space ■"}
      </p>
      {capability?.limits?.forwardOnly && (
        <p className="small muted">
          {tr(
            "Forward-only vehicle: hold W with A/D to steer. Reverse and pivot turns are disabled.",
          )}
        </p>
      )}
      {localPriority && (
        <p role="status" className="form-error">
          {tr("RC / local control has priority. Remote input is disabled.")}
        </p>
      )}
      {authorityReason && (
        <p role="status" className="form-error">
          {tr(authorityReason)}
        </p>
      )}
      <p className="small">
        {tr("Selected input")}:{" "}
        {tr(
          {
            none: "Disabled",
            pointer: "On-screen buttons",
            keyboard: "Keyboard",
            gamepad: "Gamepad",
          }[source],
        )}{" "}
        <span aria-live="polite" aria-atomic="true">
          {reversing && capability?.limits?.forwardOnly === false && (
            <span className="badge amber">{tr("R · Reversing")}</span>
          )}
        </span>
      </p>
      <p className="small muted">
        {tr(
          "RC always has priority. After interruption, enable an input again; held inputs never resume automatically.",
        )}
      </p>
      <GamepadInput
        robotId={robotId}
        permitted={permitted}
        capability={capability}
        panel={panel}
      />
    </section>
  );
}
