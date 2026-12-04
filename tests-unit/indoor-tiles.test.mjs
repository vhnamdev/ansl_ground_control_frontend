import test from "node:test";
import assert from "node:assert/strict";
import { activeRobots, liveIds, tileColumns } from "../src/lib/indoor-tiles.ts";

test("columns per tile count", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 9].map(tileColumns),
    [1, 1, 2, 2, 2, 3, 3, 3],
  );
});

test("indoor robots are online, enabled, and have fewer than four GPS satellites", () => {
  const robots = [
    { id: "a", status: "online" },
    { id: "b", status: "stale" },
    { id: "c", status: "offline" },
    { id: "d", status: "online", enabled: false },
    { id: "e", status: "online" },
    { id: "f", status: "online" },
    { id: "g", status: "online" },
  ];
  const snapshots = {
    a: { state: { satellites: 3, positionValid: true } },
    b: { state: { satellites: 0 } },
    d: { state: { satellites: 0 } },
    e: { state: { satellites: 4, positionValid: false } },
    f: { state: { satellites: 12 } },
    g: { state: { positionValid: true } },
  };
  assert.deepEqual(
    activeRobots(robots, snapshots).map((r) => r.id),
    ["a", "g"],
  );
  assert.deepEqual(activeRobots([{ id: "new", status: "online" }], {}), [
    { id: "new", status: "online" },
  ]);
});

test("everyone streams within budget; beyond it the selected robot stays and others rotate", () => {
  assert.deepEqual(liveIds(["a", "b"], "a", 0), ["a", "b"]);
  const ids = ["a", "b", "c", "d", "e"];
  const seen = new Set();
  for (let t = 0; t < 6; t++) {
    const live = liveIds(ids, "c", t);
    assert.equal(live.length, 2);
    assert.ok(live.includes("c"));
    live.forEach((id) => seen.add(id));
  }
  assert.deepEqual([...seen].sort(), ids);
});

test("navigation source overrides satellite and frame alignment hints", () => {
  const robots = ["slam", "gps"].map((id) => ({ id, status: "online" }));
  const health = Object.fromEntries(robots.map(({ id }) => [id, { health: {
    adapters: [{ name: "nav_source", message: id }, { name: "frame_alignment", message: "own" }],
  } }]));
  assert.deepEqual(activeRobots(robots, {
    slam: { state: { satellites: 14 } }, gps: { state: { satellites: 0 } },
  }, health).map((r) => r.id), ["slam"]);
});
