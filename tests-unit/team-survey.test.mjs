import assert from "node:assert/strict";
import { test } from "node:test";
import { lawnmower } from "../src/lib/team-survey.ts";

// ~100 m x 60 m rectangle near the equator-ish (lat 21).
const area = [
  [21.0, 105.0],
  [21.0, 105.00096],
  [21.00054, 105.00096],
  [21.00054, 105.0],
];

test("lawnmower: takeoff, zig-zag waypoints, return home", () => {
  const items = lawnmower(area, 30, 20);
  assert.equal(items[0].kind, "takeoff");
  assert.equal(items.at(-1).kind, "return_home");
  const wps = items.filter((i) => i.kind === "waypoint");
  assert.equal(wps.length, 6); // 3 scan lines x 2 ends
  assert.ok(items.every((i) => i.altM === 30));
  // Alternating direction: line 1 west->east, line 2 east->west.
  assert.ok(wps[1].lon > wps[0].lon);
  assert.ok(wps[3].lon < wps[2].lon);
  // All inside the bounding box.
  for (const w of wps) {
    assert.ok(w.lat >= 21.0 && w.lat <= 21.00054);
    assert.ok(w.lon >= 105.0 - 1e-9 && w.lon <= 105.00096 + 1e-9);
  }
});

test("lawnmower: rejects bad input and oversized surveys", () => {
  assert.throws(() => lawnmower(area.slice(0, 2), 30, 20));
  assert.throws(() => lawnmower(area, 30, 0));
  assert.throws(() => lawnmower(area, 30, 1), /max/);
});

test("lawnmower: concave area does not cross the notch", () => {
  const u = [
    [21.0, 105.0],
    [21.0, 105.0009],
    [21.0009, 105.0009],
    [21.0009, 105.0006],
    [21.0004, 105.0006],
    [21.0004, 105.0003],
    [21.0009, 105.0003],
    [21.0009, 105.0],
  ];
  const wps = lawnmower(u, 20, 25).filter((i) => i.kind === "waypoint");
  const upper = wps.filter((w) => w.lat > 21.0004);
  assert.ok(
    upper.every((w) => w.lon <= 105.0003 + 1e-9 || w.lon >= 105.0006 - 1e-9),
  );
});
