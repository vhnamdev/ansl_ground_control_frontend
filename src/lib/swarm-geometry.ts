/** Local ENU geometry. Points are metres, heading is radians clockwise from north. */
export type Point = [number, number];
export type LatLon = [number, number];
const M = 111_320;
const EPS = 1e-7;
export const distance = (a: Point, b: Point) =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);
export function toENU(p: LatLon, ref: LatLon): Point {
  return [
    (p[1] - ref[1]) * M * Math.cos((ref[0] * Math.PI) / 180),
    (p[0] - ref[0]) * M,
  ];
}
export function fromENU(p: Point, ref: LatLon): LatLon {
  return [
    ref[0] + p[1] / M,
    ref[1] + p[0] / (M * Math.cos((ref[0] * Math.PI) / 180)),
  ];
}
export function centroid(points: Point[]): Point {
  if (!points.length) throw new Error("No positions.");
  return [
    points.reduce((s, p) => s + p[0], 0) / points.length,
    points.reduce((s, p) => s + p[1], 0) / points.length,
  ];
}
export function headingTo(a: Point, b: Point) {
  return Math.atan2(b[0] - a[0], b[1] - a[1]);
}
export function formationSlots(
  center: Point,
  heading: number,
  count: number,
  spacing: number,
  shape: "line" | "column",
): Point[] {
  if (
    !Number.isInteger(count) ||
    count < 2 ||
    !Number.isFinite(spacing) ||
    spacing < 1.5
  )
    throw new Error("Formation needs 2+ robots and spacing ≥1.5 m.");
  const angle = heading + (shape === "line" ? Math.PI / 2 : 0);
  return Array.from({ length: count }, (_, i) => {
    const offset = (i - (count - 1) / 2) * spacing;
    return [
      center[0] + Math.sin(angle) * offset,
      center[1] + Math.cos(angle) * offset,
    ];
  });
}
export function surroundSlots(
  center: Point,
  count: number,
  radius: number,
  minDistance = 1.5,
): Point[] {
  if (
    !Number.isInteger(count) ||
    count < 2 ||
    !Number.isFinite(radius) ||
    radius < 2 ||
    2 * radius * Math.sin(Math.PI / count) + EPS < minDistance
  )
    throw new Error("Increase surround radius to keep slots separated.");
  return Array.from({ length: count }, (_, i) => [
    center[0] + radius * Math.sin((i * 2 * Math.PI) / count),
    center[1] + radius * Math.cos((i * 2 * Math.PI) / count),
  ]);
}
export function followGoal(
  leader: Point,
  heading: number,
  followDistance: number,
): Point {
  if (
    !Number.isFinite(heading) ||
    !Number.isFinite(followDistance) ||
    followDistance < 2
  )
    throw new Error("Follow distance must be ≥2 m and heading valid.");
  return [
    leader[0] - Math.sin(heading) * followDistance,
    leader[1] - Math.cos(heading) * followDistance,
  ];
}
const cross = (a: Point, b: Point, c: Point) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
export function pathsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  return (
    cross(a, b, c) * cross(a, b, d) < -EPS &&
    cross(c, d, a) * cross(c, d, b) < -EPS
  );
}
/** Exact closest approach during a simultaneous linear phase, including stationary robots. */
export function phaseSeparation(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): number {
  const r: Point = [a[0] - c[0], a[1] - c[1]];
  const v: Point = [b[0] - a[0] - d[0] + c[0], b[1] - a[1] - d[1] + c[1]];
  const vv = v[0] ** 2 + v[1] ** 2;
  const t = vv
    ? Math.max(0, Math.min(1, -(r[0] * v[0] + r[1] * v[1]) / vv))
    : 0;
  return Math.hypot(r[0] + t * v[0], r[1] + t * v[1]);
}
export function separated(points: Point[], minDistance: number): boolean {
  return points.every((a, i) =>
    points.slice(i + 1).every((b) => distance(a, b) + EPS >= minDistance),
  );
}
/** Robots may start closer than the planned spacing (GPS, side by side); only the routes must stay apart. */
export const MIN_START_GAP = 1;
/** Separation a pair must keep: the planned minimum, or the gap it already has if smaller. */
export const pairMinimum = (a: Point, b: Point, minDistance: number) =>
  Math.min(minDistance, distance(a, b));
/** Exhaustive minimum-cost matching (2–8 robots), pruning crossings and unsafe form-up phases. */
export function assignSlots(
  starts: Point[],
  slots: Point[],
  minDistance = 1.5,
  ends?: Point[],
): number[] {
  if (
    starts.length !== slots.length ||
    starts.length < 2 ||
    starts.length > 8 ||
    (ends && ends.length !== slots.length)
  )
    throw new Error("Choose 2–8 robots and one slot each.");
  if (
    !separated(starts, Math.min(minDistance, MIN_START_GAP)) ||
    !separated(slots, minDistance) ||
    (ends && !separated(ends, minDistance))
  )
    throw new Error("Planned separation is below the minimum distance.");
  let best: number[] | undefined,
    cost = Infinity;
  const visit = (chosen: number[], total: number) => {
    if (total >= cost) return;
    const i = chosen.length;
    if (i === starts.length) {
      best = [...chosen];
      cost = total;
      return;
    }
    for (let k = 0; k < slots.length; k++) {
      if (
        chosen.includes(k) ||
        chosen.some(
          (j, r) =>
            pathsCross(starts[i], slots[k], starts[r], slots[j]) ||
            phaseSeparation(starts[i], slots[k], starts[r], slots[j]) + EPS <
              pairMinimum(starts[i], starts[r], minDistance) ||
            (ends &&
              phaseSeparation(slots[k], ends[k], slots[j], ends[j]) + EPS <
                minDistance),
        )
      )
        continue;
      visit(
        [...chosen, k],
        total +
          distance(starts[i], slots[k]) +
          (ends ? distance(slots[k], ends[k]) : 0),
      );
    }
  };
  visit([], 0);
  if (!best)
    throw new Error(
      "No separated, non-crossing assignment. Reposition robots or change target.",
    );
  return best;
}
export function polygonArea(p: Point[]): number {
  return (
    Math.abs(
      p.reduce((s, a, i) => {
        const b = p[(i + 1) % p.length];
        return s + a[0] * b[1] - b[0] * a[1];
      }, 0),
    ) / 2
  );
}
/** Sutherland–Hodgman against one axis-aligned half-plane. */
export function clipPolygon(
  polygon: Point[],
  axis: 0 | 1,
  bound: number,
  greater: boolean,
): Point[] {
  const out: Point[] = [];
  const inside = (p: Point) => (greater ? p[axis] >= bound : p[axis] <= bound);
  polygon.forEach((b, i) => {
    const a = polygon[(i + polygon.length - 1) % polygon.length];
    if (inside(a) !== inside(b)) {
      const t = (bound - a[axis]) / (b[axis] - a[axis]);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
    if (inside(b)) out.push(b);
  });
  return out;
}
export function splitStrips(
  polygon: Point[],
  count: number,
): { strips: Point[][]; axis: 0 | 1 } {
  if (
    polygon.length < 3 ||
    polygon.some((p) => !p.every(Number.isFinite)) ||
    polygonArea(polygon) < 1 ||
    count < 2 ||
    count > 8 ||
    !Number.isInteger(count)
  )
    throw new Error("Draw a polygon of at least 1 m² for 2–8 robots.");
  for (let i = 0; i < polygon.length; i++)
    for (let j = i + 1; j < polygon.length; j++)
      if (
        pathsCross(
          polygon[i],
          polygon[(i + 1) % polygon.length],
          polygon[j],
          polygon[(j + 1) % polygon.length],
        )
      )
        throw new Error(
          "Use a simple coverage polygon without self-intersections.",
        );
  const range = ([0, 1] as const).map((axis) => [
    Math.min(...polygon.map((p) => p[axis])),
    Math.max(...polygon.map((p) => p[axis])),
  ]);
  const axis = range[0][1] - range[0][0] >= range[1][1] - range[1][0] ? 0 : 1;
  const [lo, hi] = range[axis];
  const strips = Array.from({ length: count }, (_, i) =>
    clipPolygon(
      clipPolygon(polygon, axis, lo + ((hi - lo) * i) / count, true),
      axis,
      lo + ((hi - lo) * (i + 1)) / count,
      false,
    ),
  );
  if (strips.some((s) => polygonArea(s) < 0.5))
    throw new Error("Coverage strips are too small.");
  return { strips, axis };
}
export function alongTrack(p: Point, start: Point, heading: number): number {
  return (
    (p[0] - start[0]) * Math.sin(heading) +
    (p[1] - start[1]) * Math.cos(heading)
  );
}
/** Pause only a leader; hysteresis resumes once within half a spacing. */
export function syncPauseRule(
  progress: number[],
  paused: boolean[],
  active: boolean[],
  spacing: number,
): ("pause" | "resume" | undefined)[] {
  const slowest = Math.min(...progress);
  return progress.map((p, i) =>
    paused[i]
      ? p - slowest <= spacing / 2
        ? "resume"
        : undefined
      : active.every(Boolean) && p - slowest > spacing
        ? "pause"
        : undefined,
  );
}
export function routeLength(points: Point[]): number {
  return points.slice(1).reduce((s, p, i) => s + distance(points[i], p), 0);
}
/** Conservative distance between segments for asynchronous coverage/return legs. */
export function segmentDistance(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): number {
  if (pathsCross(a, b, c, d)) return 0;
  const toSegment = (p: Point, x: Point, y: Point) => {
    const v: Point = [y[0] - x[0], y[1] - x[1]],
      l = distance(x, y) ** 2;
    const t = l
      ? Math.max(
          0,
          Math.min(1, ((p[0] - x[0]) * v[0] + (p[1] - x[1]) * v[1]) / l),
        )
      : 0;
    return distance(p, [x[0] + t * v[0], x[1] + t * v[1]]);
  };
  return Math.min(
    toSegment(a, c, d),
    toSegment(b, c, d),
    toSegment(c, a, b),
    toSegment(d, a, b),
  );
}
export function routesSeparated(routes: Point[][], minimum: number): boolean {
  return routes.every((r, i) =>
    routes
      .slice(i + 1)
      .every((s) =>
        r
          .slice(1)
          .every((b, k) =>
            s
              .slice(1)
              .every(
                (d, j) => segmentDistance(r[k], b, s[j], d) + EPS >= minimum,
              ),
          ),
      ),
  );
}

/** Includes the boundary. Used to reject lawnmower turns that leave a concave area. */
export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j],
      b = polygon[i];
    if (segmentDistance(point, point, a, b) < EPS) return true;
    if (
      a[1] > point[1] !== b[1] > point[1] &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      inside = !inside;
  }
  return inside;
}
/** Split at every boundary intersection and check each resulting interval. */
export function segmentInPolygon(
  a: Point,
  b: Point,
  polygon: Point[],
): boolean {
  if (!pointInPolygon(a, polygon) || !pointInPolygon(b, polygon)) return false;
  const v: Point = [b[0] - a[0], b[1] - a[1]],
    cuts = [0, 1];
  for (let i = 0; i < polygon.length; i++) {
    const c = polygon[i],
      d = polygon[(i + 1) % polygon.length];
    const w: Point = [d[0] - c[0], d[1] - c[1]],
      det = v[0] * w[1] - v[1] * w[0];
    if (Math.abs(det) < EPS) continue;
    const offset: Point = [c[0] - a[0], c[1] - a[1]];
    const t = (offset[0] * w[1] - offset[1] * w[0]) / det;
    const u = (offset[0] * v[1] - offset[1] * v[0]) / det;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
  }
  cuts.sort((x, y) => x - y);
  return cuts.slice(1).every((t, i) => {
    const mid = (t + cuts[i]) / 2;
    return pointInPolygon([a[0] + v[0] * mid, a[1] + v[1] * mid], polygon);
  });
}
