/** NUC self-checks relayed by the edge as the "robot_checks" health line: "name=ok:msg;name=fail:msg". */
/** warn: edge motion warnings while driving (shown, never a Start block). */
export type RobotCheck = {
  name: string;
  ok: boolean;
  warn?: boolean;
  msg: string;
};
export type RobotChecks =
  | { state: "absent" } // legacy edge / simulator: no self-check service
  | { state: "stale" }
  | { state: "ok" | "fail"; items: RobotCheck[] };
type Health = { adapters: { name: string; message?: string }[] };

export const CHECK_LABELS: Record<string, string> = {
  lidar: "LiDAR link",
  slam_ok: "SLAM",
  slam: "SLAM service",
  local_map: "Local map",
  nav: "Onboard navigation",
  ca: "Collision avoidance",
  ca_bridge: "CA bridge",
  pixhawk: "Pixhawk USB",
  ca_link: "CA → Pixhawk link",
  steering: "Steering",
  drive: "Drive",
};

export function parseRobotChecks(health?: Health | null): RobotChecks {
  const line = health?.adapters.find((a) => a.name === "robot_checks")?.message;
  if (line === undefined) return { state: "absent" };
  if (line === "stale" || !line) return { state: "stale" };
  const items: RobotCheck[] = [];
  for (const part of line.split(";")) {
    const m = part.match(/^([a-z][a-z0-9_]*)=(ok|fail|warn):(.*)$/);
    if (m)
      items.push({
        name: m[1],
        ok: m[2] !== "fail",
        warn: m[2] === "warn",
        msg: m[3].trim(),
      });
  }
  if (!items.length) return { state: "stale" };
  return { state: items.every((i) => i.ok) ? "ok" : "fail", items };
}

/** Start-team preflight: why these robots must not start, or undefined. Robots without the service pass. */
export function checksBlock(
  ids: string[],
  health: Record<string, { health?: Health | null } | undefined>,
): string | undefined {
  const lines: string[] = [];
  for (const id of ids) {
    const c = parseRobotChecks(health[id]?.health);
    if (c.state === "stale") lines.push(`${id}: self-check not reporting`);
    if (c.state === "fail")
      for (const i of c.items.filter((i) => !i.ok))
        lines.push(`${id}: ${CHECK_LABELS[i.name] ?? i.name} — ${i.msg}`);
  }
  return lines.length ? `Robot checks failed:\n${lines.join("\n")}` : undefined;
}
