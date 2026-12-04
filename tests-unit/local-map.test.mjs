import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import {
  decodeCells,
  cellsToRgba,
  parseHex,
  worldToScreen,
  screenToWorld,
  fitBounds,
  zoomAt,
  panBy,
  niceStep,
  pushTrail,
  TRAIL_MS,
} from "../src/lib/local-map.ts";

const palette = { free: [200, 210, 220, 255], occupied: [10, 20, 30, 255] };
const size = { width: 400, height: 200 };

test("decodeCells inflates a zlib payload and checks its length", async () => {
  const cells = Uint8Array.from([0, 1, 2, 1, 0, 2]);
  assert.deepEqual(
    [...(await decodeCells(deflateSync(cells), 3, 2))],
    [...cells],
  );
  await assert.rejects(decodeCells(deflateSync(cells), 4, 2));
});

test("cellsToRgba: unknown transparent, free/occupied coloured, row 0 at the bottom", () => {
  // 2x2 grid; row 0 (bottom): unknown, free. row 1 (top): occupied, unknown.
  const rgba = cellsToRgba(Uint8Array.from([0, 1, 2, 0]), 2, 2, palette);
  const px = (i) => [...rgba.slice(i * 4, i * 4 + 4)];
  assert.deepEqual(px(0), [10, 20, 30, 255]); // image top-left = row 1 col 0
  assert.deepEqual(px(1), [0, 0, 0, 0]);
  assert.deepEqual(px(2), [0, 0, 0, 0]); // image bottom-left = row 0 col 0
  assert.deepEqual(px(3), [200, 210, 220, 255]);
});

test("parseHex", () => {
  assert.deepEqual(parseHex(" #0a141e "), [10, 20, 30, 255]);
  assert.deepEqual(parseHex("#0a141e80"), [10, 20, 30, 128]);
});

test("world <-> screen round trip, y up on the world side", () => {
  const v = { cx: 5, cy: -2, scale: 20 };
  assert.deepEqual(worldToScreen(v, size, 5, -2), { x: 200, y: 100 });
  assert.ok(worldToScreen(v, size, 5, -1).y < 100);
  const s = worldToScreen(v, size, 7.5, 3);
  const w = screenToWorld(v, size, s.x, s.y);
  assert.ok(Math.abs(w.x - 7.5) < 1e-9 && Math.abs(w.y - 3) < 1e-9);
});

test("fitBounds contains the bounds with padding", () => {
  const b = { minX: -5, minY: -2, maxX: 15, maxY: 8 };
  const v = fitBounds(b, size, 20);
  assert.deepEqual([v.cx, v.cy], [5, 3]);
  const tl = worldToScreen(v, size, b.minX, b.maxY);
  const br = worldToScreen(v, size, b.maxX, b.minY);
  assert.ok(tl.x >= 20 - 1e-9 && tl.y >= 20 - 1e-9);
  assert.ok(br.x <= size.width - 20 + 1e-9 && br.y <= size.height - 20 + 1e-9);
  assert.ok(
    fitBounds({ minX: 0, minY: 0, maxX: 0, maxY: 0 }, size).scale <= 200,
  );
});

test("zoomAt keeps the point under the cursor; panBy drags the map with the pointer", () => {
  const v = { cx: 1, cy: 2, scale: 10 };
  const before = screenToWorld(v, size, 300, 40);
  const z = zoomAt(v, size, 300, 40, 2);
  assert.equal(z.scale, 20);
  const after = screenToWorld(z, size, 300, 40);
  assert.ok(
    Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9,
  );
  const p = panBy(v, 30, 10);
  const moved = worldToScreen(p, size, 1, 2);
  assert.deepEqual(moved, { x: 230, y: 110 });
});

test("niceStep and trail pruning", () => {
  assert.equal(niceStep(0.7), 0.5);
  assert.equal(niceStep(3), 2);
  assert.equal(niceStep(12), 10);
  let t = pushTrail([], { x: 0, y: 0, t: 0 });
  t = pushTrail(t, { x: 0.01, y: 0, t: 1 }); // too close: skipped
  assert.equal(t.length, 1);
  t = pushTrail(t, { x: 1, y: 0, t: TRAIL_MS + 5 }); // first point expired
  assert.deepEqual(
    t.map((p) => p.x),
    [1],
  );
});
