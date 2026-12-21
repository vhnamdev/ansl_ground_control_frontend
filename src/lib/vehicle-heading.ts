/** Glyph rotation in degrees (CSS, clockwise from screen-up) for a robot on a map rotated by `bearing`.
 *  Unknown heading draws the glyph unrotated (never a made-up 0 = north). */
export function glyphRotation(
  heading: number,
  bearing: number,
  known = true,
): number {
  if (!known || !Number.isFinite(heading)) return 0;
  return (((heading - bearing) % 360) + 360) % 360;
}

export type GoalInput = {
  /** Mission run state of the robot's current mission, if it has one. */
  run?: "active" | "uploaded" | "idle" | "other";
  planning?: boolean;
  /** Current mission item: its position [lng, lat], or return-home. */
  item?: { returnHome?: boolean; pos?: [number, number] };
  home?: [number, number];
  /** Swarm only: the robot's next slot [lng, lat] while a swarm runs. */
  swarmSlot?: [number, number];
};
/** The point the dashed forward line points at: the mission's current item
 *  (active, or uploaded/idle outside planning; the onboard rolling mission is
 *  a normal mission), else the swarm slot; none otherwise. */
export function chooseGoal(
  g: GoalInput,
): { pos: [number, number]; source: "mission" | "swarm" } | undefined {
  const show =
    g.run === "active" ||
    (!g.planning && (g.run === "uploaded" || g.run === "idle"));
  const pos = g.item?.returnHome ? g.home : g.item?.pos;
  if (show && pos) return { pos, source: "mission" };
  if (g.swarmSlot) return { pos: g.swarmSlot, source: "swarm" };
  return undefined;
}
