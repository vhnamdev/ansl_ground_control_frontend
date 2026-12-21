// GUI review I: the UAV scout's slot: over the goal, the area centre, or the leader.
import type { LatLon } from "./swarm-geometry";
import type { SwarmConfig } from "./swarm-store";

/** Altitude separation between scouts over one point (m): scout i loiters at base + i * step. */
export const SCOUT_ALT_STEP_M = 5;
export const scoutAltitude = (baseM: number, index: number) =>
  baseM + index * SCOUT_ALT_STEP_M;

export function scoutPoint(
  c: Pick<SwarmConfig, "behaviour" | "target" | "area" | "leaderId">,
  position: (id: string) => LatLon | undefined,
): LatLon | undefined {
  if (c.behaviour === "coverage" && c.area.length)
    return [
      c.area.reduce((s, p) => s + p[0], 0) / c.area.length,
      c.area.reduce((s, p) => s + p[1], 0) / c.area.length,
    ];
  if (c.behaviour === "follow") return position(c.leaderId);
  return c.target;
}
