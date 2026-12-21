// Pure parts of the merge view: wall-edge points, live match share at a placement, enable rule.
// No runtime imports: node unit tests load this file directly.
const CELL_OCCUPIED = 2; // local-map.ts CELL_OCCUPIED

export type MapGrid = {
  cells: Uint8Array;
  width: number;
  height: number;
  res: number;
  ox: number;
  oy: number;
};
export type Tf = { x: number; y: number; yaw: number };
export type Pt = { x: number; y: number };

export const IDENTITY: Tf = { x: 0, y: 0, yaw: 0 };

/** Centres of occupied cells (the walls), subsampled to at most `max` points. */
export function edgePoints(g: MapGrid, max = 5000): Pt[] {
  const all: number[] = [];
  for (let i = 0; i < g.cells.length; i++)
    if (g.cells[i] === CELL_OCCUPIED) all.push(i);
  const stride = Math.max(1, Math.ceil(all.length / max));
  const out: Pt[] = [];
  for (let k = 0; k < all.length; k += stride) {
    const i = all[k];
    out.push({
      x: g.ox + ((i % g.width) + 0.5) * g.res,
      y: g.oy + (Math.floor(i / g.width) + 0.5) * g.res,
    });
  }
  return out;
}

export const applyTf = (t: Tf, p: Pt): Pt => ({
  x: t.x + Math.cos(t.yaw) * p.x - Math.sin(t.yaw) * p.y,
  y: t.y + Math.sin(t.yaw) * p.x + Math.cos(t.yaw) * p.y,
});

/** Eased interpolation between placements (yaw along the short way). */
export function lerpTf(a: Tf, b: Tf, s: number): Tf {
  const e = s < 0.5 ? 2 * s * s : 1 - (-2 * s + 2) ** 2 / 2;
  const dy = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
  return {
    x: a.x + (b.x - a.x) * e,
    y: a.y + (b.y - a.y) * e,
    yaw: a.yaw + dy * e,
  };
}

/** Which of B's edge points, placed with `t` into A's frame, land within one cell of an A wall. */
export function matches(a: MapGrid, bPts: Pt[], t: Tf): boolean[] {
  return bPts.map((p) => {
    const q = applyTf(t, p);
    const ci = Math.floor((q.x - a.ox) / a.res);
    const cj = Math.floor((q.y - a.oy) / a.res);
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const i = ci + di;
        const j = cj + dj;
        if (
          i >= 0 &&
          j >= 0 &&
          i < a.width &&
          j < a.height &&
          a.cells[j * a.width + i] === CELL_OCCUPIED
        )
          return true;
      }
    return false;
  });
}

export const share = (m: boolean[]) =>
  m.length ? m.filter(Boolean).length / m.length : 0;

/** Owner rule: merge only after a team run was stopped, with two robot maps. Returns why not. */
export function mergeBlocked(
  stoppedAfterRun: boolean,
  teamStarted: boolean,
  exploring: boolean,
  maps: number,
): string | undefined {
  if (teamStarted || exploring) return "Stop the team first, then merge.";
  if (!stoppedAfterRun)
    return "Run the team first; merge unlocks after Stop team.";
  if (maps < 2) return "Needs maps from two robots.";
  return undefined;
}

/**
 * Merged-frame metres <-> PX4 lat/lon, anchored on the reference robot (the merged frame is its SLAM
 * frame): one simultaneous pair of its SLAM pose `refXy` and PX4 position `refLatLon`. The edge feeds
 * PX4 north = +x_slam, east = -y_slam. Valid for another robot only once it is aligned to the reference.
 */
const M_PER_DEG = 111_320;
export function xyToLatLon(
  p: Pt,
  refXy: Pt,
  refLatLon: [number, number],
): [number, number] {
  const north = p.x - refXy.x;
  const east = -(p.y - refXy.y);
  return [
    refLatLon[0] + north / M_PER_DEG,
    refLatLon[1] +
      east / (M_PER_DEG * Math.cos((refLatLon[0] * Math.PI) / 180)),
  ];
}
export function latLonToXy(
  ll: [number, number],
  refXy: Pt,
  refLatLon: [number, number],
): Pt {
  const north = (ll[0] - refLatLon[0]) * M_PER_DEG;
  const east =
    (ll[1] - refLatLon[1]) *
    M_PER_DEG *
    Math.cos((refLatLon[0] * Math.PI) / 180);
  return { x: refXy.x + north, y: refXy.y - east };
}
