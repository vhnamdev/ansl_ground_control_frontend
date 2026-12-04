// Pure helpers for team routes (no imports, so node unit tests can load it).
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : NaN;

/** A* waypoints from a go_to proposal ([lat, lon] pairs), or [] when absent or malformed. */
export function routeOf(args: Record<string, unknown>): [number, number][] {
  const path = Array.isArray(args.path) ? (args.path as unknown[]) : [];
  const pts = path.map((v) =>
    Array.isArray(v) ? [num(v[0]), num(v[1])] : [NaN, NaN],
  );
  return pts.every((q) => q.every(Number.isFinite))
    ? (pts as [number, number][])
    : [];
}
