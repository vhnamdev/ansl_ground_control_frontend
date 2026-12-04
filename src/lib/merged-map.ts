// Pure helpers for the merged (two-robot SLAM) map: frame maths, nudges, refresh timing.
export type Tf = { xM: number; yM: number; yawRad: number };
export type Pt = { x: number; y: number };

export const IDENTITY: Tf = { xM: 0, yM: 0, yawRad: 0 };
export const REFRESH_MS = 5000;
export const NUDGE_M = 0.1;
export const NUDGE_RAD = Math.PI / 180;

/** Stable store key for an ordered robot pair (the first robot's frame is the merged frame). */
export const pairKey = (a: string, b: string) => `${a}|${b}`;

/** A point of the robot's own map frame, expressed in the merged frame. */
export function applyTf(t: Tf, p: Pt): Pt {
  const c = Math.cos(t.yawRad);
  const s = Math.sin(t.yawRad);
  return { x: t.xM + c * p.x - s * p.y, y: t.yM + s * p.x + c * p.y };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function poseInMerged(
  t: Tf,
  pose: { x: number; y: number; yaw: number },
) {
  const p = applyTf(t, pose);
  return { x: p.x, y: p.y, yaw: wrap(pose.yaw + t.yawRad) };
}

/** Rotate a map frame by `dYaw` about a point of the merged frame (e.g. the robot). */
export function rotateAbout(t: Tf, dYaw: number, pivot: Pt): Tf {
  const c = Math.cos(dYaw);
  const s = Math.sin(dYaw);
  const dx = t.xM - pivot.x;
  const dy = t.yM - pivot.y;
  return {
    xM: pivot.x + c * dx - s * dy,
    yM: pivot.y + s * dx + c * dy,
    yawRad: wrap(t.yawRad + dYaw),
  };
}

export type Nudge = "left" | "right" | "up" | "down" | "ccw" | "cw";
/** Move robot B's map: ±0.1 m in the merged frame (y up) or ±1° about `pivot`. */
export function nudge(
  t: Tf,
  kind: Nudge,
  pivot: Pt = { x: t.xM, y: t.yM },
): Tf {
  switch (kind) {
    case "left":
      return { ...t, xM: t.xM - NUDGE_M };
    case "right":
      return { ...t, xM: t.xM + NUDGE_M };
    case "up":
      return { ...t, yM: t.yM + NUDGE_M };
    case "down":
      return { ...t, yM: t.yM - NUDGE_M };
    case "ccw":
      return rotateAbout(t, NUDGE_RAD, pivot);
    case "cw":
      return rotateAbout(t, -NUDGE_RAD, pivot);
  }
}

/** Auto-refresh only with an accepted alignment, nothing in flight, no nudge pending, and 5 s since the last. */
export function shouldRefresh(s: {
  aligned: boolean;
  busy: boolean;
  nudging: boolean;
  lastMs: number;
  nowMs: number;
  intervalMs?: number;
}) {
  return (
    s.aligned &&
    !s.busy &&
    !s.nudging &&
    s.nowMs - s.lastMs >= (s.intervalMs ?? REFRESH_MS)
  );
}

/** Default pair: first two real robots, topped up with simulated ones. */
export function defaultPair(robots: { id: string; simulated?: boolean }[]) {
  const sorted = [
    ...robots.filter((r) => !r.simulated),
    ...robots.filter((r) => r.simulated),
  ];
  return [sorted[0]?.id, sorted[1]?.id] as const;
}
