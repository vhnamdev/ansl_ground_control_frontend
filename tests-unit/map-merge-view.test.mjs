import assert from "node:assert/strict";
import { test } from "node:test";
import {
  edgePoints,
  matches,
  share,
  lerpTf,
  mergeBlocked,
  IDENTITY,
} from "../src/lib/map-merge-view.ts";

// 20x20 cells at 0.1 m with an L-shaped wall.
function grid(dx = 0) {
  const width = 20,
    height = 20,
    cells = new Uint8Array(width * height).fill(1);
  for (let i = 2; i < 18; i++) cells[5 * width + i] = 2;
  for (let j = 5; j < 18; j++) cells[j * width + 2] = 2;
  return { cells, width, height, res: 0.1, ox: dx, oy: 0 };
}

test("edge points are wall cell centres in world coordinates", () => {
  const pts = edgePoints(grid());
  assert.equal(pts.length, 16 + 12);
  assert.ok(pts.every((p) => p.x > 0 && p.y > 0));
  assert.ok(edgePoints(grid(), 10).length <= 10);
});

test("match share is 1 at the right placement and low at a wrong one", () => {
  const a = grid();
  const b = grid(0.6); // same walls, B's frame shifted +0.6 m in x
  const pts = edgePoints(b);
  assert.equal(share(matches(a, pts, { x: -0.6, y: 0, yaw: 0 })), 1);
  assert.ok(share(matches(a, pts, IDENTITY)) < 0.7);
});

test("interpolation runs start to end along the short yaw way", () => {
  const a = { x: 0, y: 0, yaw: 3.0 },
    b = { x: 1, y: 2, yaw: -3.0 };
  assert.deepEqual(lerpTf(a, b, 0), a);
  const end = lerpTf(a, b, 1);
  assert.ok(Math.abs(end.x - 1) < 1e-9 && Math.abs(end.y - 2) < 1e-9);
  assert.ok(Math.abs(Math.sin(end.yaw - b.yaw)) < 1e-9);
  assert.ok(Math.abs(lerpTf(a, b, 0.5).yaw) > 3); // through pi, not through 0
});

test("merge only after a team run was stopped, with two maps", () => {
  assert.ok(mergeBlocked(false, false, false, 2)); // never ran
  assert.ok(mergeBlocked(true, true, false, 2)); // running
  assert.ok(mergeBlocked(true, false, true, 2)); // exploring
  assert.ok(mergeBlocked(true, false, false, 1)); // one map
  assert.equal(mergeBlocked(true, false, false, 2), undefined);
});

test("merged-frame metres and PX4 lat/lon round-trip with north=+x, east=-y", async () => {
  const { xyToLatLon, latLonToXy } =
    await import("../src/lib/map-merge-view.ts");
  const refXy = { x: 2, y: 3 },
    ref = [36.3652, 127.3458];
  const north = xyToLatLon({ x: 3, y: 3 }, refXy, ref); // +1 m x = 1 m north
  assert.ok(north[0] > ref[0] && Math.abs(north[1] - ref[1]) < 1e-12);
  const west = xyToLatLon({ x: 2, y: 4 }, refXy, ref); // +1 m y = 1 m west
  assert.ok(west[1] < ref[1] && Math.abs(west[0] - ref[0]) < 1e-12);
  const back = latLonToXy(
    xyToLatLon({ x: -4.5, y: 7.25 }, refXy, ref),
    refXy,
    ref,
  );
  assert.ok(Math.abs(back.x + 4.5) < 1e-6 && Math.abs(back.y - 7.25) < 1e-6);
});
