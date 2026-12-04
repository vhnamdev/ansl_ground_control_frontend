"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useBackend } from "@/lib/backend/store";
import { currentTeleop, teleopSafe } from "@/lib/backend/teleop";
import {
  gamepadReading,
  GAMEPAD_SAMPLE_TTL_MS,
  constrainManualVelocity,
} from "@/lib/manual-input";
import { useI18n } from "@/lib/i18n";
import { commandCapability } from "@/lib/robot-contract";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import type { ControlCapability } from "@/gen/orgcs/urp/v1/identity_pb";
type Device = { index: number; id: string; mapping: string };
export function GamepadInput({
  robotId,
  permitted,
  capability,
  panel,
}: {
  robotId: string;
  permitted: boolean;
  capability?: ControlCapability;
  panel: RefObject<HTMLElement | null>;
}) {
  const capabilityKey = JSON.stringify(capability);
  const tr = useI18n();
  const source = useBackend((s) => s.manualSource);
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState(
    "Detect a controller, then enable gamepad control.",
  );
  const [supported, setSupported] = useState(false);
  const activeDevice = useRef<Device | null>(null);
  const detect = () => {
    try {
      const pads = Array.from(navigator.getGamepads?.() ?? []).filter(
        (p): p is Gamepad => !!p?.connected,
      );
      setDevices(
        pads.map((p) => ({ index: p.index, id: p.id, mapping: p.mapping })),
      );
    } catch {
      setDevices([]);
      setStatus("Gamepad access is unavailable in this browser.");
    }
  };
  useEffect(() => {
    const connected = () => {
      setSupported(typeof navigator.getGamepads === "function");
      detect();
    };
    const disconnected = (event: GamepadEvent) => {
      detect();
      if (
        activeDevice.current?.index === event.gamepad.index &&
        currentTeleop()?.inputSource === "gamepad"
      )
        currentTeleop()?.interrupt();
    };
    const discovery = requestAnimationFrame(connected);
    window.addEventListener("gamepadconnected", connected);
    window.addEventListener("gamepaddisconnected", disconnected);
    return () => {
      cancelAnimationFrame(discovery);
      window.removeEventListener("gamepadconnected", connected);
      window.removeEventListener("gamepaddisconnected", disconnected);
      if (currentTeleop()?.inputSource === "gamepad")
        currentTeleop()?.interrupt();
    };
  }, []);
  useEffect(() => {
    const capability = commandCapability(
      useBackend.getState().registry[robotId],
      CommandKind.VELOCITY_SETPOINT,
    );
    if (
      !capabilityKey ||
      source !== "gamepad" ||
      !permitted ||
      !capability?.limits
    )
      return;
    const session = currentTeleop();
    if (!session) return;
    let neutralSeen = false,
      previousPoll = performance.now();
    const timer = setInterval(() => {
      if (session.inputSource !== "gamepad") return;
      const now = performance.now();
      if (
        now - previousPoll >= GAMEPAD_SAMPLE_TTL_MS ||
        document.hidden ||
        !panel.current?.contains(document.activeElement) ||
        !teleopSafe(robotId)
      ) {
        session.interrupt();
        return;
      }
      previousPoll = now;
      let pad: Gamepad | null | undefined;
      try {
        pad = navigator.getGamepads()[activeDevice.current?.index ?? -1];
      } catch {
        session.interrupt();
        setStatus("Gamepad access is unavailable in this browser.");
        return;
      }
      const sample = gamepadReading(
        pad,
        capability.limits!.forwardOnly === false,
      );
      if (!sample || !pad || pad.id !== activeDevice.current?.id) {
        session.interrupt();
        setStatus(
          "Controller disconnected or unsupported. Enable again after checking it.",
        );
        return;
      }
      if (!neutralSeen) {
        session.stopInput("gamepad");
        if (sample.neutral && !sample.deadman) {
          neutralSeen = true;
          setStatus("Ready: hold LB and move the left stick.");
        }
        return;
      }
      if (!sample.deadman || sample.neutral) {
        session.stopInput("gamepad");
        return;
      }
      const vector = constrainManualVelocity(capability.limits!, {
        x: sample.x * Math.min(0.25, capability.limits!.maxLinearXMps),
        yaw: sample.yaw * Math.min(0.3, capability.limits!.maxAngularZRadps),
      });
      if (!vector.x && !vector.yaw) session.stopInput("gamepad");
      else session.updateGamepad(capability, vector);
    }, 50);
    return () => {
      clearInterval(timer);
      session.stopInput("gamepad");
    };
  }, [source, permitted, capabilityKey, robotId, panel]);
  const device =
    devices.find((p) => `${p.index}:${p.id}` === selected) ?? devices[0];
  return (
    <div className="gamepad-input">
      <h4>{tr("Gamepad control")}</h4>
      <button
        className="button"
        type="button"
        onClick={detect}
        disabled={!supported}
      >
        {tr("Detect gamepads")}
      </button>
      <label className="field-label">
        {tr("Controller")}
        <select
          aria-label={tr("Controller")}
          disabled={source === "gamepad"}
          value={device ? `${device.index}:${device.id}` : ""}
          onChange={(e) => setSelected(e.target.value)}
        >
          {!devices.length && (
            <option value="">{tr("No controller detected")}</option>
          )}
          {devices.map((p) => (
            <option key={`${p.index}:${p.id}`} value={`${p.index}:${p.id}`}>
              {p.id}
              {p.mapping !== "standard"
                ? ` · ${tr("Unsupported mapping")}`
                : ""}
            </option>
          ))}
        </select>
      </label>
      <button
        className="button full"
        type="button"
        aria-pressed={source === "gamepad"}
        disabled={
          !permitted || !supported || !device || device.mapping !== "standard"
        }
        onClick={() => {
          const session = currentTeleop();
          if (source === "gamepad") session?.interrupt();
          else if (device && teleopSafe(robotId)) {
            activeDevice.current = device;
            setStatus("Center the left stick and release LB to prepare.");
            session?.selectInput("gamepad");
            if (capability)
              session?.start(capability, { x: 0, yaw: 0 }, "gamepad");
          }
          panel.current?.focus();
        }}
      >
        {tr(
          source === "gamepad"
            ? "Disable gamepad control"
            : "Enable gamepad control",
        )}
      </button>
      <p role="status" className="small muted">
        {tr(
          supported
            ? source === "gamepad"
              ? status
              : "Gamepad input is disabled."
            : "Gamepad access is unavailable in this browser.",
        )}
      </p>
      <p className="small muted">
        {tr(
          "Standard controller only: left stick moves forward/back and turns; hold LB as dead-man. Release LB to stop input. No arm or mode buttons are mapped.",
        )}
      </p>
    </div>
  );
}
