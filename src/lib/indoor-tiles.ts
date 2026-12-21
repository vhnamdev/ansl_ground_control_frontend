// Pure layout and stream-scheduling rules for the indoor (SLAM) tile grid.

/** Live WatchLocalMap streams the tile grid may hold open at once (project limit is 5 streams per host on plain HTTP; 4 are base streams). */
export const TILE_STREAM_BUDGET = 1;
export const ROTATE_MS = 5000;

/** Columns for `count` tiles: 1 = full, 2 = side by side, 3-4 = 2x2, more = 3 columns. */
export function tileColumns(count: number) {
  return count <= 1 ? 1 : count <= 4 ? 2 : 3;
}

type R = { id: string; status: string; enabled?: boolean };

/** Map tile candidates: every online, enabled robot; a tile only shows once that robot sends a map.
 * shortcut: robots that never send a map still take a rotation slot, filter by capability if the fleet grows. */
export function activeRobots<T extends R>(robots: T[]) {
  return robots.filter((r) => r.status === "online" && r.enabled !== false);
}

/**
 * Robots whose stream is open this tick. Everyone fits: all live. Otherwise a window of
 * `budget` robots slides over the list every ROTATE_MS, the selected robot always included.
 */
export function liveIds(
  ids: string[],
  selectedId: string | undefined,
  tick: number,
  budget = TILE_STREAM_BUDGET,
) {
  if (ids.length <= budget) return ids;
  // With a single slot nothing can be pinned: every robot takes a turn.
  const pinned =
    budget > 1 && selectedId && ids.includes(selectedId) ? [selectedId] : [];
  const rest = ids.filter((id) => !pinned.includes(id));
  const slots = budget - pinned.length;
  const start = (tick * slots) % rest.length;
  const window = Array.from(
    { length: slots },
    (_, i) => rest[(start + i) % rest.length],
  );
  return [...pinned, ...window];
}
