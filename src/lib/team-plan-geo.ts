// GUI review H/M: what a proposal looks like on the map: route, scan area, goal point, step number.
import { pointTarget } from "./team-explain";
import { routeOf } from "./backend/team-route";

type P = {
  tool: string;
  robotId: string;
  args: Record<string, unknown>;
  pid?: string;
  after?: string[];
};
type LL = [number, number];
const num = (v: unknown) => (typeof v === "number" ? v : NaN);

export function areaOf(args: Record<string, unknown>): LL[] {
  const a = Array.isArray(args.area) ? (args.area as unknown[]) : [];
  const pts = a.map((v) =>
    Array.isArray(v)
      ? [num(v[0]), num(v[1])]
      : [
          num((v as { lat?: unknown })?.lat),
          num((v as { lon?: unknown })?.lon),
        ],
  );
  return pts.length >= 3 && pts.every((q) => q.every(Number.isFinite))
    ? (pts as LL[])
    : [];
}

/** go_to target as [lat, lon]: a point, a known detection, or explicit lat/lon. */
export function goalOf(
  args: Record<string, unknown>,
  detections: { id: string; lat: number; lon: number }[],
): LL | undefined {
  const pt = pointTarget(args.target);
  if (pt) return pt;
  const m = /^detection:(.+)$/.exec(String(args.target ?? ""));
  const det = detections.find((d) => d.id === (m?.[1] ?? args.target_id));
  if (det) return [det.lat, det.lon];
  return Number.isFinite(num(args.lat)) && Number.isFinite(num(args.lon))
    ? [num(args.lat), num(args.lon)]
    : undefined;
}

export function geoOf(
  p: P,
  at: LL | undefined,
  detections: { id: string; lat: number; lon: number }[],
) {
  const r = routeOf(p.args);
  return {
    route: r.length && at ? ([at, ...r] as LL[]) : r,
    area:
      p.tool === "scout_area" || p.tool === "survey_area" ? areaOf(p.args) : [],
    goal: p.tool === "go_to" ? goalOf(p.args, detections) : undefined,
  };
}

/** 1, 2, ... following `after`: a step is one later than the latest step it waits for. */
export function stepNumbers(ps: P[]): Map<P, number> {
  const out = new Map<P, number>();
  const of = (p: P, seen = new Set<P>()): number => {
    if (out.has(p)) return out.get(p)!;
    if (seen.has(p)) return 1;
    seen.add(p);
    const deps = (p.after ?? [])
      .map((pid) => ps.find((q) => q.pid === pid))
      .filter((q): q is P => !!q);
    const n = 1 + Math.max(0, ...deps.map((q) => of(q, seen)));
    out.set(p, n);
    return n;
  };
  ps.forEach((p) => of(p));
  return out;
}
