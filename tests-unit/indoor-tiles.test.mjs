import test from "node:test";
import assert from "node:assert/strict";
import {
  TILE_STREAM_BUDGET,
  activeRobots,
  liveIds,
  tileColumns,
} from "../src/lib/indoor-tiles.ts";

test("columns per tile count", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 9].map(tileColumns),
    [1, 1, 2, 2, 2, 3, 3, 3],
  );
});

test("map tile robots are online and enabled, whatever their GPS or nav source", () => {
  const robots = [
    { id: "a", status: "online" },
    { id: "b", status: "stale" },
    { id: "c", status: "offline" },
    { id: "d", status: "online", enabled: false },
    { id: "gps", status: "online" },
  ];
  assert.deepEqual(
    activeRobots(robots).map((r) => r.id),
    ["a", "gps"],
  );
});

test("everyone streams within budget; beyond it the selected robot stays and others rotate", () => {
  assert.deepEqual(liveIds(["a", "b"], "a", 0, 2), ["a", "b"]);
  const ids = ["a", "b", "c", "d", "e"];
  const seen = new Set();
  for (let t = 0; t < 6; t++) {
    const live = liveIds(ids, "c", t, 2);
    assert.equal(live.length, 2);
    assert.ok(live.includes("c"));
    live.forEach((id) => seen.add(id));
  }
  assert.deepEqual([...seen].sort(), ids);
});

test("default budget keeps the whole page within 5 streams (4 base + tiles)", () => {
  assert.ok(4 + TILE_STREAM_BUDGET <= 5);
  const ids = ["a", "b"];
  const seen = new Set();
  for (let t = 0; t < 4; t++) {
    const live = liveIds(ids, "a", t);
    assert.ok(live.length <= TILE_STREAM_BUDGET);
    live.forEach((id) => seen.add(id));
  }
  assert.deepEqual([...seen].sort(), ids);
});
