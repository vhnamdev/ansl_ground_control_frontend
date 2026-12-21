"use client";

import { useEffect, useState } from "react";
import {
  ArrowUp,
  ArrowDown,
  RotateCcw,
  RotateCw,
  ArrowUpFromLine,
  ArrowDownToLine,
} from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { currentTeleop, teleopSafe } from "@/lib/backend/teleop";
import { commandCapability } from "@/lib/robot-contract";
import { constrainManualVelocity } from "@/lib/manual-input";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { useI18n } from "@/lib/i18n";
import { Badge } from "../ui";

/** Hold-to-drive on-screen buttons (dead-man). Drives the runtime's teleop session for `robotId`. */
export function DrivePad({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const raw = useBackend((s) => s.registry[robotId]);
  const velocity = commandCapability(raw, CommandKind.VELOCITY_SETPOINT);
  const permitted = useBackend(() => teleopSafe(robotId));
  const [driving, setDriving] = useState(false);
  const session = { current: currentTeleop() };
  useEffect(() => {
    const stop = () => {
      currentTeleop()?.interrupt();
      setDriving(false);
    };
    const stopPointer = () => {
      currentTeleop()?.stopInput("pointer");
      setDriving(false);
    };
    const visibility = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("blur", stop);
    window.addEventListener("pointerup", stopPointer);
    window.addEventListener("pointercancel", stopPointer);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      window.removeEventListener("blur", stop);
      window.removeEventListener("pointerup", stopPointer);
      window.removeEventListener("pointercancel", stopPointer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [robotId]);
  if (!velocity) return null;
  const drive = (
    event: React.PointerEvent<HTMLButtonElement>,
    vector: { x?: number; yaw?: number; z?: number },
  ) => {
    event.preventDefault();
    if (!teleopSafe(robotId)) return;
    session.current?.selectInput("pointer");
    event.currentTarget.setPointerCapture(event.pointerId);
    session.current?.start(
      velocity,
      constrainManualVelocity(velocity.limits!, vector),
    );
    setDriving(true);
  };
  return (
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
          onLostPointerCapture={() => session.current?.stopInput("pointer")}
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
              yaw: Math.min(0.3, velocity.limits?.maxAngularZRadps ?? 0),
            })
          }
          onPointerUp={() => session.current?.stopInput("pointer")}
          onPointerCancel={() => session.current?.stopInput("pointer")}
          onLostPointerCapture={() => session.current?.stopInput("pointer")}
        >
          <RotateCcw size={18} />
        </button>
        <Badge tone={permitted ? "green" : "muted"}>{tr("DEAD-MAN")}</Badge>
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
              yaw: -Math.min(0.3, velocity.limits?.maxAngularZRadps ?? 0),
            })
          }
          onPointerUp={() => session.current?.stopInput("pointer")}
          onPointerCancel={() => session.current?.stopInput("pointer")}
          onLostPointerCapture={() => session.current?.stopInput("pointer")}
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
          onLostPointerCapture={() => session.current?.stopInput("pointer")}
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
            onPointerCancel={() => session.current?.stopInput("pointer")}
            onLostPointerCapture={() => session.current?.stopInput("pointer")}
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
            onPointerCancel={() => session.current?.stopInput("pointer")}
            onLostPointerCapture={() => session.current?.stopInput("pointer")}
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
  );
}
