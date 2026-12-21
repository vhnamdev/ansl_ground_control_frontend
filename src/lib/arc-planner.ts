import type { Grid, RoutePlan, XY } from "./frontier";

export type ArcPose = { x: number; y: number; yaw: number };
export type ArcSegment = { curvature: number; lengthM: number };
export type ArcOptions = {
  minTurnRadiusM?: number;
  clearanceM?: number;
  fallbackClearanceM?: number;
  minClearanceM?: number;
  lengthsM?: number[];
  curvatures?: number[];
  allowTwoSegment?: boolean;
  goalToleranceM?: number;
  standing?: XY[];
};
export type ArcPlan = RoutePlan & {
  kind: "forward";
  goal: XY;
  segments: ArcSegment[];
  endPose: ArcPose;
  clearanceM: number;
  reason: string;
};
export type ArcResult = ArcPlan | { kind: "reverse"; reason: string };

const HALF_LENGTH_M = 0.35;
const HALF_WIDTH_M = 0.225;
const MAX_LENGTH_M = 2.5;
const UNKNOWN_TAIL_M = 0.3;
// Robots start parked beside clutter or each other; leaving needs only body clearance (on-board CA still guards).
const LEAVE_M = 0.4;
const LEAVE_CLEARANCE_M = 0.05;
const angleError = (a: number) =>
  Math.abs(Math.atan2(Math.sin(a), Math.cos(a)));

function advance(p: ArcPose, curvature: number, lengthM: number): ArcPose {
  const yaw = p.yaw + curvature * lengthM;
  return {
    x:
      p.x +
      (curvature
        ? (Math.sin(yaw) - Math.sin(p.yaw)) / curvature
        : lengthM * Math.cos(p.yaw)),
    y:
      p.y +
      (curvature
        ? (Math.cos(p.yaw) - Math.cos(yaw)) / curvature
        : lengthM * Math.sin(p.yaw)),
    yaw,
  };
}

/** Forward, tangent-continuous Ackermann primitives. No map cells are cleared, even at the start. */
export function planArc(
  g: Grid,
  pose: ArcPose,
  goals: XY[],
  o: ArcOptions = {},
): ArcResult {
  const radius = o.minTurnRadiusM ?? 0.9;
  const wide = o.clearanceM ?? 0.35;
  const fallback = o.fallbackClearanceM ?? Math.min(wide, 0.25);
  const least = Math.min(o.minClearanceM ?? 0, fallback);
  const lengths = o.lengthsM ?? [0.6, 1, 1.4];
  const tolerance = o.goalToleranceM ?? 0.2;
  const curvatures =
    o.curvatures ?? Array.from({ length: 9 }, (_, i) => (i - 4) / (4 * radius));
  if (
    !Number.isInteger(g.width) ||
    !Number.isInteger(g.height) ||
    g.width <= 0 ||
    g.height <= 0 ||
    g.cells.length !== g.width * g.height ||
    ![
      g.resolution,
      g.originX,
      g.originY,
      pose.x,
      pose.y,
      pose.yaw,
      radius,
      wide,
      fallback,
      tolerance,
    ].every(Number.isFinite) ||
    g.resolution <= 0 ||
    radius <= 0 ||
    fallback < 0 ||
    !(least >= 0) ||
    tolerance < 0 ||
    wide < fallback ||
    !lengths.length ||
    lengths.some((v) => !Number.isFinite(v) || v <= 0 || v > MAX_LENGTH_M) ||
    !curvatures.length ||
    curvatures.some(
      (v) => !Number.isFinite(v) || Math.abs(v) > 1 / radius + 1e-9,
    ) ||
    [...goals, ...(o.standing ?? [])].some((p) => !p.every(Number.isFinite))
  )
    throw new Error("Invalid arc grid, pose, goals or options");
  if (!goals.length)
    return {
      kind: "reverse",
      reason: "No reachable target supplied for a forward arc.",
    };

  const step = Math.min(0.05, g.resolution / 2);
  // Bound every body point's motion between samples; cell squares are tested, not just centres.
  const guard =
    (step / 2) *
    (1 + Math.hypot(HALF_LENGTH_M + wide, HALF_WIDTH_M + wide) / radius);
  const mapRight = g.originX + g.width * g.resolution;
  const mapTop = g.originY + g.height * g.resolution;
  const check = (p: ArcPose, clearance: number, tail: boolean): number => {
    const c = Math.cos(p.yaw),
      s = Math.sin(p.yaw);
    const ac = Math.abs(c),
      as = Math.abs(s);
    const hl = HALF_LENGTH_M + clearance + guard;
    const hw = HALF_WIDTH_M + clearance + guard;
    const ex = ac * hl + as * hw,
      ey = as * hl + ac * hw;
    if (
      p.x - ex <= g.originX ||
      p.x + ex >= mapRight ||
      p.y - ey <= g.originY ||
      p.y + ey >= mapTop
    )
      return -1;
    // Scan an extra metre to score the open side, using a lower bound on body-to-cell distance.
    const scan = Math.max(
      Math.hypot(hl, hw) + g.resolution,
      Math.hypot(HALF_LENGTH_M, HALF_WIDTH_M) + 1,
    );
    let margin = Math.min(
      1,
      p.x - g.originX - ex + clearance,
      mapRight - p.x - ex + clearance,
      p.y - g.originY - ey + clearance,
      mapTop - p.y - ey + clearance,
    );
    const i0 = Math.max(0, Math.floor((p.x - scan - g.originX) / g.resolution));
    const i1 = Math.min(
      g.width - 1,
      Math.floor((p.x + scan - g.originX) / g.resolution),
    );
    const j0 = Math.max(0, Math.floor((p.y - scan - g.originY) / g.resolution));
    const j1 = Math.min(
      g.height - 1,
      Math.floor((p.y + scan - g.originY) / g.resolution),
    );
    const halfCell = g.resolution / 2,
      projection = halfCell * (ac + as);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const value = g.cells[j * g.width + i];
        if (value === 1) continue;
        const dx = g.originX + (i + 0.5) * g.resolution - p.x;
        const dy = g.originY + (j + 0.5) * g.resolution - p.y;
        const u = Math.abs(dx * c + dy * s),
          v = Math.abs(-dx * s + dy * c);
        if (
          u <= hl + projection &&
          v <= hw + projection &&
          Math.abs(dx) <= ex + halfCell &&
          Math.abs(dy) <= ey + halfCell &&
          (value !== 0 || !tail)
        )
          return -1;
        if (value === 2)
          margin = Math.min(
            margin,
            Math.hypot(
              Math.max(0, u - HALF_LENGTH_M - projection),
              Math.max(0, v - HALF_WIDTH_M - projection),
            ),
          );
      }
    for (const [x, y] of o.standing ?? []) {
      const dx = x - p.x,
        dy = y - p.y;
      const gap =
        Math.hypot(
          Math.max(0, Math.abs(dx * c + dy * s) - HALF_LENGTH_M),
          Math.max(0, Math.abs(-dx * s + dy * c) - HALF_WIDTH_M),
        ) - Math.hypot(HALF_LENGTH_M, HALF_WIDTH_M);
      if (gap <= clearance + guard) return -1;
      margin = Math.min(margin, gap);
    }
    return margin;
  };

  // The lab map is dense with chair legs and clutter: tighten step by step; on-board CA still guards real contacts.
  const levels = [
    ...new Set([
      wide,
      fallback,
      ...[0.1, least].filter((c) => c >= least && c < fallback),
    ]),
  ];
  for (const clearanceM of levels) {
    let best: ArcPlan | undefined,
      bestScore = -Infinity;
    const consider = (primitives: ArcSegment[]) => {
      let pathM = primitives.reduce((sum, seg) => sum + seg.lengthM, 0);
      const segments: ArcSegment[] = [];
      let p = pose,
        travelled = 0,
        openness = 0,
        samples = 0;
      motion: for (const seg of primitives) {
        const start = p,
          n = Math.ceil(seg.lengthM / step);
        for (let k = 1; k <= n; k++) {
          const along = (seg.lengthM * k) / n;
          p = advance(start, seg.curvature, along);
          const margin = check(
            p,
            travelled + along <= LEAVE_M
              ? Math.min(clearanceM, LEAVE_CLEARANCE_M)
              : clearanceM,
            pathM - travelled - along + step / 2 <= UNKNOWN_TAIL_M + 1e-9,
          );
          if (margin < 0) return;
          openness += margin;
          samples++;
          if (
            goals.some(([x, y]) => Math.hypot(x - p.x, y - p.y) <= tolerance)
          ) {
            segments.push({ curvature: seg.curvature, lengthM: along });
            pathM = travelled + along;
            break motion;
          }
        }
        segments.push(seg);
        travelled += seg.lengthM;
      }
      const steering = segments.reduce(
        (sum, seg) => sum + Math.abs(seg.curvature) * radius * seg.lengthM,
        0,
      );
      let continuation: boolean | undefined;
      for (const goal of goals) {
        const before = Math.hypot(goal[0] - pose.x, goal[1] - pose.y);
        const after = Math.hypot(goal[0] - p.x, goal[1] - p.y);
        const headingBefore = angleError(
          Math.atan2(goal[1] - pose.y, goal[0] - pose.x) - pose.yaw,
        );
        const headingAfter =
          after < 0.3
            ? 0
            : angleError(Math.atan2(goal[1] - p.y, goal[0] - p.x) - p.yaw);
        let score =
          3 * (before - after) +
          1.5 * (headingBefore - headingAfter) +
          (0.8 * openness) / samples -
          0.15 * steering -
          0.12 * pathM -
          0.1 * (segments.length - 1);
        if (score <= bestScore + 1e-9) continue;
        // Avoid a safe short hop that strands the car nose-first against clutter on the next hop.
        continuation ??= curvatures.some((curvature) => {
          for (let d = step; d <= 0.6 + step / 2; d += step)
            if (
              check(
                advance(p, curvature, Math.min(d, 0.6)),
                clearanceM,
                false,
              ) < 0
            )
              return false;
          return true;
        });
        if (!continuation) score -= 4;
        if (score <= bestScore + 1e-9) continue;
        const route: XY[] = [];
        let at = pose;
        for (const seg of segments) {
          const n = Math.ceil(seg.lengthM / 0.3);
          for (let k = 1; k <= n; k++) {
            const q = advance(at, seg.curvature, (seg.lengthM * k) / n);
            route.push([q.x, q.y]);
          }
          at = advance(at, seg.curvature, seg.lengthM);
        }
        bestScore = score;
        best = {
          kind: "forward",
          target: route[route.length - 1],
          route,
          pathM,
          goal,
          segments,
          endPose: p,
          clearanceM,
          reason: `Arc curvature ${segments.map((seg) => seg.curvature.toFixed(2)).join(" / ")} 1/m, length ${pathM.toFixed(2)} m, clearance ${clearanceM.toFixed(2)} m; progress ${(before - after).toFixed(2)} m, open margin ${(openness / samples).toFixed(2)} m.`,
        };
      }
    };
    for (const lengthM of lengths)
      for (const curvature of curvatures) consider([{ curvature, lengthM }]);
    if (o.allowTwoSegment !== false)
      for (const first of lengths)
        for (const second of lengths) {
          if (first + second > MAX_LENGTH_M + 1e-9) continue;
          for (const a of curvatures)
            for (const b of curvatures) {
              consider(
                a === b
                  ? [{ curvature: a, lengthM: first + second }]
                  : [
                      { curvature: a, lengthM: first },
                      { curvature: b, lengthM: second },
                    ],
              );
            }
        }
    if (best) return best;
  }
  return {
    kind: "reverse",
    reason: `No collision-free forward arc at ${levels.map((c) => c.toFixed(2)).join(" / ")} m clearance; reverse and replan.`,
  };
}
