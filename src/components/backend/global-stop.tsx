"use client";
// GUI review change A: one red STOP in the top bar on every page. Single click, never a confirm.
import { Square } from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { stopEverything, stopRobot } from "@/lib/backend/global-stop";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function GlobalStop() {
  const tr = useI18n();
  const mode = useBackend((s) => s.mode);
  const robots = useBackend((s) => s.robots);
  const selectedId = useGcs((s) => s.selectedId);
  if (mode !== "backend" || !robots.length) return null;
  const robot = robots.find((r) => r.id === selectedId) ?? robots[0];
  const name = robot.name || robot.id;
  return (
    <div
      className="global-stop"
      role="group"
      aria-label={tr("Emergency stop")}
      title={tr("Network STOP does not replace a physical E-stop.")}
    >
      <button
        className="global-stop-one"
        style={{ "--marker": robot.color } as React.CSSProperties}
        aria-label={`${tr("STOP")} ${name}`}
        onClick={() =>
          void stopRobot(robot.id).then(
            () => toast.success(`${name} · ${tr("STOP command sent")}`),
            (e) =>
              toast.error({
                title: `${name} · ${tr("STOP failed")}`,
                detail: why(e),
              }),
          )
        }
      >
        <Square size={12} fill="currentColor" />
        <span>{tr("STOP")}</span>
        <i className="global-stop-name">{name}</i>
      </button>
      <button
        className="global-stop-all"
        // Never disabled: a repeated STOP is always allowed.
        onClick={() =>
          void stopEverything().then(
            (ids) =>
              toast.success(`${tr("STOP sent to all robots")} (${ids.length})`),
            (e) => toast.error({ title: tr("STOP failed"), detail: why(e) }),
          )
        }
      >
        {tr("Stop all")}
      </button>
    </div>
  );
}
