// Pure helpers for the Team page (no imports: unit-tested with node).
export type SurveyItem = {
  kind: "takeoff" | "waypoint" | "loiter" | "return_home";
  lat: number;
  lon: number;
  altM: number;
};

const M_PER_DEG = 111_320;

/**
 * Lawnmower survey over `area` ([lat, lon] vertices): TAKEOFF, zig-zag
 * WAYPOINTs spaced `spacingM` apart at a fixed altitude, RETURN_HOME.
 * Scan lines run east-west; concave areas are handled by pairing crossings.
 */
export function lawnmower(
  area: [number, number][],
  altM: number,
  spacingM: number,
  maxItems = 90,
): SurveyItem[] {
  if (area.length < 3)
    throw new Error("The search area needs 3 or more points.");
  if (!(spacingM > 0)) throw new Error("Spacing must be positive.");
  const lat0 = area.reduce((s, p) => s + p[0], 0) / area.length;
  const lon0 = area.reduce((s, p) => s + p[1], 0) / area.length;
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  const pts = area.map(([la, lo]) => [
    (lo - lon0) * kx,
    (la - lat0) * M_PER_DEG,
  ]);
  const ys = pts.map((p) => p[1]);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const out: SurveyItem[] = [];
  const add = (kind: SurveyItem["kind"], x: number, y: number) =>
    out.push({
      kind,
      lat: lat0 + y / M_PER_DEG,
      lon: lon0 + x / kx,
      altM,
    });
  let flip = false;
  // Start half a spacing in, and always cover the last strip.
  const lines: number[] = [];
  for (let y = minY + spacingM / 2; y < maxY; y += spacingM) lines.push(y);
  if (!lines.length) lines.push((minY + maxY) / 2);
  for (const y of lines) {
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      if (y1 === y2 || y < Math.min(y1, y2) || y >= Math.max(y1, y2)) continue;
      xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    }
    xs.sort((a, b) => a - b);
    const segs: [number, number][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) segs.push([xs[i], xs[i + 1]]);
    if (flip) segs.reverse();
    for (const [a, b] of segs) {
      const [from, to] = flip ? [b, a] : [a, b];
      add("waypoint", from, y);
      add("waypoint", to, y);
    }
    flip = !flip;
  }
  if (!out.length) throw new Error("The search area is too small to survey.");
  if (out.length + 2 > maxItems)
    throw new Error(
      `The survey would need ${out.length + 2} items (max ${maxItems}): use a larger spacing or a smaller area.`,
    );
  const first = out[0];
  return [
    { kind: "takeoff", lat: first.lat, lon: first.lon, altM },
    ...out,
    { kind: "return_home", lat: first.lat, lon: first.lon, altM },
  ];
}
