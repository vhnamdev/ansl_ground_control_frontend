/**
 * Ten hues that stay distinct on satellite imagery, on street maps and on
 * white or navy panels (light and dark themes). Each robot keeps the same color everywhere
 * (marker, trail, home/goal, card) for the whole session and across reloads.
 */
export const ROBOT_PALETTE = [
  "#ff5d5d", // red
  "#ffb23e", // amber
  "#d9b600", // mustard (pale yellow vanished on white)
  "#7be36a", // green
  "#3fe0c5", // teal
  "#4cb8ff", // sky
  "#7f8cff", // indigo
  "#c77dff", // violet
  "#ff7bd0", // pink
  "#c27c3e", // brown (white vanished on the light theme)
] as const;

/** Stable color for a robot id (FNV-1a hash into the palette). */
export function robotColor(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ROBOT_PALETTE[(h >>> 0) % ROBOT_PALETTE.length];
}
