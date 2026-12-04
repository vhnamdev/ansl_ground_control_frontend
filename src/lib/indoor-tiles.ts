// Pure layout and stream-scheduling rules for the indoor (SLAM) tile grid.

/** Live WatchLocalMap streams the tile grid may hold open at once (browser limit is 6 per host; 4 are base streams). */
export const TILE_STREAM_BUDGET = 2;
export const ROTATE_MS = 5000;

/** Columns for `count` tiles: 1 = full, 2 = side by side, 3-4 = 2x2, more = 3 columns. */
export function tileColumns(count: number) {
  return count <= 1 ? 1 : count <= 4 ? 2 : 3;
}

type R = { id: string; status: string; enabled?: boolean };

/** Indoor candidates: online, enabled, and either no GPS fix or navigating on SLAM (its edge
 * reports a frame_alignment line), even when SLAM makes position valid or a window gives sats. */
export function activeRobots<T extends R>(
  robots: T[],
  snapshots: Record<string, { state?: { satellites?: number } } | undefined>,
  health: Record<string, { health?: { adapters: { name: string; message?: string }[] } } | undefined> = {},
) {
  return robots.filter((r) => {
    if (r.status !== "online" || r.enabled === false) return false;
    const h = health[r.id]?.health;
    const source = h?.adapters.find((a) => a.name === "nav_source")?.message;
    if (source === "gps") return false;
    if (source === "slam") return true;
    return (
      (snapshots[r.id]?.state?.satellites ?? 0) < 4 ||
      !!h?.adapters.some((a) => a.name === "frame_alignment")
    );
  });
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
  const pinned = selectedId && ids.includes(selectedId) ? [selectedId] : [];
  const rest = ids.filter((id) => !pinned.includes(id));
  const slots = budget - pinned.length;
  const start = (tick * slots) % rest.length;
  const window = Array.from(
    { length: slots },
    (_, i) => rest[(start + i) % rest.length],
  );
  return [...pinned, ...window];
}
