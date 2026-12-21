// GUI review I: live distance between swarm robots and the minimum separation the plan uses.
import type { LatLon } from "./swarm-geometry";

export type Pair = { a: string; b: string; m: number };

const R = 6371000;
export function metres(a: LatLon, b: LatLon) {
  const rad = Math.PI / 180;
  const dy = (b[0] - a[0]) * rad * R;
  const dx = (b[1] - a[1]) * rad * R * Math.cos(((a[0] + b[0]) / 2) * rad);
  return Math.hypot(dx, dy);
}

export function pairDistances(
  ids: string[],
  at: (id: string) => LatLon | undefined,
): Pair[] {
  const out: Pair[] = [];
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      const p = at(ids[i]);
      const q = at(ids[j]);
      if (p && q) out.push({ a: ids[i], b: ids[j], m: metres(p, q) });
    }
  return out;
}

/** The controller's rule: coverage uses 1.5 m, every other behaviour its spacing. */
export const minSeparation = (behaviour: string, spacing: number) =>
  behaviour === "coverage" ? 1.5 : spacing;

/** ok, warn (within 25 % above the minimum) or bad (below it). */
export const separationLevel = (m: number, min: number) =>
  m < min ? "bad" : m < min * 1.25 ? "warn" : "ok";
