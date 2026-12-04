// Pure helpers for the indoor (SLAM) map view: grid decode, colours, view maths.
export type Size = { width: number; height: number };
export type View = { cx: number; cy: number; scale: number }; // scale = px per metre
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
export type Rgba = [number, number, number, number];
export type Palette = { free: Rgba; occupied: Rgba };

export const CELL_UNKNOWN = 0;
export const CELL_FREE = 1;
export const CELL_OCCUPIED = 2;
export const TRAIL_MS = 120_000;
export const STALE_MS = 3000;

/** Inflate the zlib cell payload (DecompressionStream "deflate" = zlib format). */
export async function decodeCells(
  zlib: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const stream = new Blob([zlib as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const cells = new Uint8Array(await new Response(stream).arrayBuffer());
  if (cells.length !== width * height)
    throw new Error(
      `local map has ${cells.length} cells, expected ${width * height}`,
    );
  return cells;
}

/** "#rrggbb" or "#rrggbbaa" to RGBA bytes. */
export function parseHex(hex: string): Rgba {
  const value = hex.trim().replace(/^#/, "");
  const n = (i: number) => parseInt(value.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), value.length >= 8 ? n(6) : 255];
}

/** Cell grid (row 0 = lowest y) to an upright RGBA image (image row 0 = highest y). */
export function cellsToRgba(
  cells: Uint8Array,
  width: number,
  height: number,
  palette: Palette,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    const imageRow = height - 1 - row;
    for (let col = 0; col < width; col++) {
      const cell = cells[row * width + col];
      const colour =
        cell === CELL_FREE
          ? palette.free
          : cell === CELL_OCCUPIED
            ? palette.occupied
            : undefined;
      if (colour) out.set(colour, (imageRow * width + col) * 4); // unknown stays transparent
    }
  }
  return out;
}

export const worldToScreen = (v: View, s: Size, x: number, y: number) => ({
  x: s.width / 2 + (x - v.cx) * v.scale,
  y: s.height / 2 - (y - v.cy) * v.scale,
});
export const screenToWorld = (v: View, s: Size, px: number, py: number) => ({
  x: v.cx + (px - s.width / 2) / v.scale,
  y: v.cy - (py - s.height / 2) / v.scale,
});

export function fitBounds(
  b: Bounds,
  s: Size,
  padding = 24,
  maxScale = 200,
): View {
  const w = Math.max(b.maxX - b.minX, 0.5);
  const h = Math.max(b.maxY - b.minY, 0.5);
  const scale = Math.min(
    maxScale,
    Math.max(
      1e-3,
      Math.min((s.width - 2 * padding) / w, (s.height - 2 * padding) / h),
    ),
  );
  return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, scale };
}

/** Zoom keeping the world point under the cursor fixed. */
export function zoomAt(
  v: View,
  s: Size,
  px: number,
  py: number,
  factor: number,
): View {
  const scale = Math.min(500, Math.max(0.5, v.scale * factor));
  const before = screenToWorld(v, s, px, py);
  const next = { ...v, scale };
  const after = screenToWorld(next, s, px, py);
  return {
    cx: v.cx + before.x - after.x,
    cy: v.cy + before.y - after.y,
    scale,
  };
}

export const panBy = (v: View, dx: number, dy: number): View => ({
  ...v,
  cx: v.cx - dx / v.scale,
  cy: v.cy + dy / v.scale,
});

/** Round a metre length to 1, 2 or 5 x 10^n at or below `metres`. */
export function niceStep(metres: number) {
  const pow = 10 ** Math.floor(Math.log10(metres));
  const m = metres / pow;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * pow;
}

export type TrailPoint = { x: number; y: number; t: number };
export function pushTrail(
  trail: TrailPoint[],
  p: TrailPoint,
  minStepM = 0.05,
): TrailPoint[] {
  const last = trail.at(-1);
  const keep = trail.filter((q) => p.t - q.t <= TRAIL_MS);
  return last && Math.hypot(p.x - last.x, p.y - last.y) < minStepM
    ? keep
    : [...keep, p];
}
