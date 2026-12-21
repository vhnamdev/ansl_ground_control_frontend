/**
 * One colour per robot, used everywhere (marker, label, planned route, driven path, coverage,
 * goal/home pin, card). GUI review 2026-12 change C: the old id-hash gave ugv-201 brown and
 * ugv-202 mustard. Colours are now assigned by the robot's rank in the sorted fleet, so robots
 * never share a colour until there are more than eight.
 * Validated (dataviz validate_palette): the first four are colour-blind distinct as all pairs,
 * all eight as neighbours, on the dark and the light map. Red is kept for STOP and danger.
 */
export const ROBOT_PALETTE = [
  "#3d9bff", // blue
  "#ff9a1f", // orange
  "#1fc99a", // green-teal
  "#e45cd2", // magenta
  "#f2dc3c", // yellow
  "#9a6bff", // violet
  "#b8e05a", // lime
  "#2ad4f0", // cyan
] as const;

/** Colour for a robot: its rank in `order` (all fleet ids) when known, else a stable id hash. */
export function robotColor(id: string, order?: readonly string[]): string {
  const rank = order ? [...order].sort().indexOf(id) : -1;
  if (rank >= 0) return ROBOT_PALETTE[rank % ROBOT_PALETTE.length];
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ROBOT_PALETTE[(h >>> 0) % ROBOT_PALETTE.length];
}
