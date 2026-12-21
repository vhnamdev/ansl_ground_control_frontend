// Pure occupancy-grid planning in the supplied map's frame. Cells: unknown=0, free=1, occupied=2.
export type Grid = {
  width: number;
  height: number;
  resolution: number;
  originX: number;
  originY: number;
  cells: Uint8Array;
};
export type XY = [number, number];
export type RobotAt = { id: string; x: number; y: number; yaw?: number };
export type RoutePlan = { target: XY; route: XY[]; pathM: number };
export type FrontierPlan = RoutePlan & {
  id: string;
  kind: "frontier" | "cover";
  why: string;
};
export type FrontierOptions = {
  clearanceM?: number;
  selfClearM?: number;
  maxStepM?: number;
  minFrontierM?: number;
  avoid?: XY[];
  avoidM?: number;
  coverM?: number;
  spreadM?: number;
  robotM?: number;
  standing?: XY[];
  turnCostM?: number;
  sector?: { x: number; y: number; yaw: number };
};

const distance = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const point = (r: RobotAt): XY => [r.x, r.y];
const allowed = (p: XY, o: FrontierOptions) =>
  !o.sector ||
  (p[0] - o.sector.x) * Math.cos(o.sector.yaw) +
    (p[1] - o.sector.y) * Math.sin(o.sector.yaw) >=
    0.3;

/** Each search clears only its own footprint; callers' cells are never changed. */
function search(g: Grid, rb: RobotAt, others: XY[], o: FrontierOptions) {
  const { width: w, height: h, resolution: res } = g;
  if (!(res > 0) || w <= 0 || h <= 0 || g.cells.length !== w * h)
    throw new Error("invalid grid size or resolution");
  const cells = g.cells.slice();
  const n = cells.length;
  const center = (c: number): XY => [
    g.originX + ((c % w) + 0.5) * res,
    g.originY + (Math.floor(c / w) + 0.5) * res,
  ];
  const cellOf = ([x, y]: XY) => {
    const i = Math.floor((x - g.originX) / res),
      j = Math.floor((y - g.originY) / res);
    return i >= 0 && j >= 0 && i < w && j < h ? j * w + i : -1;
  };
  for (let c = 0; c < n; c++)
    if (distance(center(c), point(rb)) <= (o.selfClearM ?? 0.45)) cells[c] = 1;

  const blocked = new Uint8Array(n);
  // 0.25 m (cell centres) is the least a ~0.45 m wide robot needs; at 0.3 m the real lab map
  // (chair/table legs ~0.5 m apart) leaves 2-3 m² reachable. Lone speckles get a 0.2 m halo.
  const clearance = o.clearanceM ?? 0.25;
  const disks = new Map<number, XY[]>();
  for (let c = 0; c < n; c++) {
    if (cells[c] !== 2) continue;
    const i = c % w,
      j = Math.floor(c / w);
    let isolated = true;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++)
        if (
          (di || dj) &&
          i + di >= 0 &&
          i + di < w &&
          j + dj >= 0 &&
          j + dj < h &&
          cells[(j + dj) * w + i + di] === 2
        )
          isolated = false;
    const radius = isolated ? 0.2 : clearance;
    let disk = disks.get(radius);
    if (!disk) {
      disk = [];
      const r = Math.ceil(radius / res);
      for (let dj = -r; dj <= r; dj++)
        for (let di = -r; di <= r; di++)
          if (Math.hypot(di, dj) * res <= radius + 1e-8) disk.push([di, dj]);
      disks.set(radius, disk);
    }
    for (const [di, dj] of disk) {
      const a = i + di,
        b = j + dj;
      if (a >= 0 && a < w && b >= 0 && b < h) blocked[b * w + a] = 1;
    }
  }
  const passable = (c: number) => c >= 0 && cells[c] === 1 && !blocked[c];
  const robotM = o.robotM ?? 0.9;
  // Robots starting close together may leave each other's exclusion disk.
  const nearOther = (to: XY, from: XY) =>
    others.some(
      (p) =>
        distance(to, p) < robotM && distance(to, p) <= distance(from, p) + 1e-9,
    );
  const clear = (a: XY, b: XY) => {
    const steps = Math.max(1, Math.ceil(distance(a, b) / (res / 4)));
    let prev = a;
    for (let k = 0; k <= steps; k++) {
      const q: XY = [
        a[0] + ((b[0] - a[0]) * k) / steps,
        a[1] + ((b[1] - a[1]) * k) / steps,
      ];
      if (!passable(cellOf(q)) || (k > 0 && nearOther(q, prev))) return false;
      prev = q;
    }
    return true;
  };
  const start = cellOf(point(rb));
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  if (passable(start) && clear(point(rb), center(start))) {
    const heap = new MinHeap();
    dist[start] = distance(point(rb), center(start));
    heap.push(dist[start], start);
    while (heap.size) {
      const [d, c] = heap.pop();
      if (d > dist[c]) continue;
      const i = c % w,
        j = Math.floor(c / w);
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const a = i + di,
            b = j + dj;
          if ((!di && !dj) || a < 0 || a >= w || b < 0 || b >= h) continue;
          const q = b * w + a;
          if (!passable(q) || nearOther(center(q), center(c))) continue;
          if (di && dj && (!passable(j * w + a) || !passable(b * w + i)))
            continue;
          const nd = d + Math.hypot(di, dj) * res;
          if (nd < dist[q]) {
            dist[q] = nd;
            prev[q] = c;
            heap.push(nd, q);
          }
        }
    }
  }
  const routeTo = (goal: number): RoutePlan | undefined => {
    if (!Number.isFinite(dist[goal])) return;
    const path: XY[] = [];
    for (let c = goal; c >= 0; c = prev[c]) path.push(center(c));
    path.reverse();
    const kept: XY[] = [point(rb)];
    let len = 0;
    for (const q of path) {
      const step = distance(kept[kept.length - 1], q);
      if (len + step > (o.maxStepM ?? 1.5) + 1e-9) break;
      if (step > 1e-9) kept.push(q);
      len += step;
    }
    if (kept.length < 2) return;
    const route: XY[] = [];
    let from = 0;
    while (from < kept.length - 1) {
      let to = kept.length - 1;
      while (to > from + 1 && !clear(kept[from], kept[to])) to--;
      if (!clear(kept[from], kept[to])) return;
      route.push(kept[to]);
      from = to;
    }
    let pathM = 0,
      at = point(rb);
    for (const q of route) {
      pathM += distance(at, q);
      at = q;
    }
    return { route, target: route[route.length - 1], pathM };
  };
  const turn = (c: number) => {
    if (rb.yaw === undefined) return 0;
    while (prev[c] >= 0 && dist[prev[c]] > 0.8) c = prev[c];
    const [x, y] = center(c);
    const d = Math.atan2(y - rb.y, x - rb.x) - rb.yaw;
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
  };
  return { cells, center, passable, dist, routeTo, turn };
}

export function planFrontier(
  g: Grid,
  robots: RobotAt[],
  o: FrontierOptions = {},
): { plans: FrontierPlan[]; done: boolean; reason?: string } {
  const avoid = o.avoid ?? [];
  const avoidM = o.avoidM ?? 0.6,
    coverM = o.coverM ?? 1.2;
  const minAvoid = (p: XY) =>
    avoid.reduce((d, q) => Math.min(d, distance(p, q)), Infinity);
  const searches = robots.map((rb) =>
    search(
      g,
      rb,
      [...robots.filter((q) => q !== rb).map(point), ...(o.standing ?? [])],
      o,
    ),
  );
  type Candidate = {
    cluster: number;
    cell: number;
    cost: number;
    kind: "frontier" | "cover";
    plan?: RoutePlan;
  };
  const candidates = searches.map((s, ri) => {
    const { width: w, height: h } = g;
    const frontier = new Uint8Array(w * h);
    for (let j = 1; j < h - 1; j++)
      for (let i = 1; i < w - 1; i++) {
        const c = j * w + i;
        if (
          s.passable(c) &&
          [c - 1, c + 1, c - w, c + w].some((q) => s.cells[q] === 0)
        )
          frontier[c] = 1;
      }
    const seen = new Uint8Array(w * h);
    const cands: Candidate[] = [];
    let cluster = 0;
    for (let c = 0; c < frontier.length; c++) {
      if (!frontier[c] || seen[c]) continue;
      const members: number[] = [],
        stack = [c];
      seen[c] = 1;
      while (stack.length) {
        const k = stack.pop()!;
        members.push(k);
        const i = k % w,
          j = Math.floor(k / w);
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const a = i + di,
              b = j + dj,
              q = b * w + a;
            if (a >= 0 && a < w && b >= 0 && b < h && frontier[q] && !seen[q]) {
              seen[q] = 1;
              stack.push(q);
            }
          }
      }
      if (
        members.length >=
        Math.max(1, Math.round((o.minFrontierM ?? 0.4) / g.resolution))
      ) {
        const eligible = members.filter(
          (q) =>
            Number.isFinite(s.dist[q]) &&
            s.dist[q] >= avoidM &&
            allowed(s.center(q), o) &&
            minAvoid(s.center(q)) >= avoidM,
        );
        eligible.sort((a, b) => score(a) - score(b));
        for (const cell of eligible) {
          const plan = s.routeTo(cell);
          if (
            plan &&
            allowed(plan.target, o) &&
            minAvoid(plan.target) >= avoidM &&
            distance(plan.target, point(robots[ri])) >= avoidM
          ) {
            cands.push({
              cluster,
              cell,
              cost: score(cell),
              kind: "frontier",
              plan,
            });
            break;
          }
        }
      }
      cluster++;
    }
    function score(c: number) {
      return s.dist[c] + (o.turnCostM ?? 1.5) * s.turn(c);
    }
    if (cands.length) return cands;
    const coverage: Candidate[] = [];
    for (let c = 0; c < s.cells.length; c++) {
      const p = s.center(c);
      if (
        Number.isFinite(s.dist[c]) &&
        allowed(p, o) &&
        minAvoid(p) >= coverM &&
        distance(p, point(robots[ri])) >= coverM
      )
        coverage.push({
          cluster: g.cells.length + c,
          cell: c,
          kind: "cover",
          cost: score(c) - 0.5 * Math.min(3, minAvoid(p)),
        });
    }
    coverage.sort((a, b) => a.cost - b.cost);
    for (const cand of coverage) {
      const plan = s.routeTo(cand.cell);
      if (
        plan &&
        allowed(plan.target, o) &&
        minAvoid(plan.target) >= coverM &&
        distance(plan.target, point(robots[ri])) >= coverM
      ) {
        cand.plan = plan;
        cands.push(cand);
        if (cands.length >= 8) break;
      }
    }
    return cands;
  });
  // Keep the existing multi-robot API: distinct clusters, then shortest paths with a spread cost.
  let bestCost = Infinity,
    best: (Candidate | undefined)[] = [];
  const pick: (Candidate | undefined)[] = [];
  const assign = (ri: number, cost: number) => {
    if (ri === robots.length) {
      if (cost < bestCost) {
        bestCost = cost;
        best = [...pick];
      }
      return;
    }
    for (const cand of [...candidates[ri], undefined]) {
      if (cand && pick.some((p) => p?.cluster === cand.cluster)) continue;
      const spread = o.spreadM ?? 1.5;
      const extra = cand
        ? pick.reduce(
            (sum, p) =>
              sum +
              (p && distance(p.plan!.target, cand.plan!.target) < spread
                ? spread * 2
                : 0),
            0,
          )
        : 0;
      pick[ri] = cand;
      assign(ri + 1, cost + (cand ? cand.cost + extra - 1e6 : 0));
      pick.length = ri;
    }
  };
  assign(0, 0);
  const plans = best.flatMap((cand, ri): FrontierPlan[] =>
    cand
      ? [
          {
            ...cand.plan!,
            id: robots[ri].id,
            kind: cand.kind,
            why:
              cand.kind === "frontier"
                ? "Reachable free space beside unknown cells in the start sector."
                : "No unvisited reachable frontier; visit uncovered free space in the start sector.",
          },
        ]
      : [],
  );
  return {
    plans,
    done: !plans.length,
    ...(!plans.length
      ? {
          reason:
            "No reachable unvisited frontier or coverage target in the start sector.",
        }
      : {}),
  };
}

/** Route toward the nearest passable cell to a goal, with the same footprint and clearance rules. */
export function planTo(
  g: Grid,
  robot: RobotAt,
  goal: XY,
  o: FrontierOptions = {},
): RoutePlan | undefined {
  const s = search(g, robot, o.standing ?? [], o);
  let nearest = -1,
    d = Infinity;
  for (let c = 0; c < g.cells.length; c++) {
    if (!s.passable(c)) continue;
    const m = distance(s.center(c), goal);
    if (m < d) {
      nearest = c;
      d = m;
    }
  }
  return nearest >= 0 ? s.routeTo(nearest) : undefined;
}

/** Rear band must be known free (or, with allowUnknown, merely not occupied), except cells whose centres are within ignoreWithinM of the robot. */
export function clearBehind(
  g: Grid,
  x: number,
  y: number,
  yaw: number,
  fromM: number,
  toM: number,
  halfWidthM: number,
  ignoreWithinM = 0,
  allowUnknown = false,
): boolean {
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    step = g.resolution / 2;
  for (let a = 0; a <= Math.ceil((toM - fromM) / step); a++)
    for (let b = 0; b <= Math.ceil((2 * halfWidthM) / step); b++) {
      const d = Math.min(toM, fromM + a * step);
      const l = Math.min(halfWidthM, -halfWidthM + b * step);
      const px = x - d * c - l * s;
      const py = y - d * s + l * c;
      const i = Math.floor((px - g.originX) / g.resolution);
      const j = Math.floor((py - g.originY) / g.resolution);
      const cx = g.originX + (i + 0.5) * g.resolution;
      const cy = g.originY + (j + 0.5) * g.resolution;
      if (ignoreWithinM > 0 && Math.hypot(cx - x, cy - y) <= ignoreWithinM)
        continue;
      const outside = i < 0 || j < 0 || i >= g.width || j >= g.height;
      const cell = outside ? 0 : g.cells[j * g.width + i];
      if (allowUnknown ? cell === 2 : cell !== 1) return false;
    }
  return true;
}

class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, val: number) {
    const k = this.k,
      v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): [number, number] {
    const k = this.k,
      v = this.v;
    const top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!,
      lv = v.pop()!;
    if (k.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= k.length) break;
        const c = l + 1 < k.length && k[l + 1] < k[l] ? l + 1 : l;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}
