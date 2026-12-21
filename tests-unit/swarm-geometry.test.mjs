import { test } from "node:test";
import assert from "node:assert/strict";
import * as g from "../src/lib/swarm-geometry.ts";
import { lawnmower } from "../src/lib/team-survey.ts";
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
test("ENU round trip, centroid, distances, bearings and along-track metres", () => {
  const ref = [37, 127],
    p = [37.0001, 127.0002];
  const xy = g.toENU(p, ref);
  near(g.fromENU(xy, ref)[0], p[0]);
  near(g.fromENU(xy, ref)[1], p[1]);
  near(xy[1], 11.132);
  near(g.distance([0, 0], [3, 4]), 5);
  assert.deepEqual(
    g.centroid([
      [0, 2],
      [2, 0],
    ]),
    [1, 1],
  );
  assert.throws(() => g.centroid([]));
  near(g.headingTo([0, 0], [5, 0]), Math.PI / 2);
  near(g.alongTrack([5, 3], [1, 1], Math.PI / 2), 4);
  near(
    g.routeLength([
      [0, 0],
      [3, 4],
      [3, 6],
    ]),
    7,
  );
});
test("formation slots: line-abreast and column, rotated headings, minimum spacing", () => {
  for (const shape of ["line", "column"])
    for (const heading of [0, Math.PI / 2, 0.7])
      for (let count = 2; count <= 8; count++) {
        const slots = g.formationSlots([10, 20], heading, count, 2, shape);
        assert.ok(g.separated(slots, 2));
        near(g.centroid(slots)[0], 10);
        near(g.centroid(slots)[1], 20);
        near(g.distance(slots[0], slots[1]), 2);
      }
  const line = g.formationSlots([0, 0], 0, 2, 2, "line");
  near(line[0][0], -1);
  near(line[0][1], 0);
  assert.deepEqual(g.formationSlots([0, 0], 0, 2, 2, "column"), [
    [0, -1],
    [0, 1],
  ]);
  assert.throws(() => g.formationSlots([0, 0], 0, 2, 1.4, "line"));
});
test("slot assignment minimizes distance, excludes crossings and unsafe approaches", () => {
  const starts = [
      [-3, 0],
      [3, 0],
    ],
    slots = [
      [3, 8],
      [-3, 8],
    ];
  assert.deepEqual(g.assignSlots(starts, slots, 2), [1, 0]);
  assert.equal(g.pathsCross(starts[0], slots[0], starts[1], slots[1]), true);
  assert.equal(g.pathsCross(starts[0], slots[1], starts[1], slots[0]), false);
  assert.throws(() =>
    g.assignSlots(
      [
        [0, 0],
        [0.8, 0],
      ],
      slots,
      1.5,
    ),
  );
  assert.throws(() =>
    g.assignSlots(
      starts,
      [
        [0, 5],
        [0, 5],
      ],
      2,
    ),
  );
  assert.throws(() => g.assignSlots([], []));
});
test("formation maintains separation throughout form-up and target phases", () => {
  for (const shape of ["line", "column"])
    for (let n = 2; n <= 6; n++) {
      const starts = g.formationSlots([0, 0], 0.4, n, 3, shape);
      const form = g.formationSlots([0, 0], 0.4, n, 2, shape);
      const target = g.formationSlots([8, 20], 0.4, n, 2, shape);
      const assignment = g.assignSlots(starts, form, 2, target);
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
          assert.ok(
            g.phaseSeparation(
              starts[i],
              form[assignment[i]],
              starts[j],
              form[assignment[j]],
            ) >=
              2 - 1e-6,
          );
          assert.ok(
            g.phaseSeparation(
              form[assignment[i]],
              target[assignment[i]],
              form[assignment[j]],
              target[assignment[j]],
            ) >=
              2 - 1e-6,
          );
        }
    }
  near(g.phaseSeparation([-2, 0], [2, 0], [2, 0], [-2, 0]), 0);
});
test("Sutherland–Hodgman, longer-axis strips partition the entire polygon", () => {
  for (const polygon of [
    [
      [0, 0],
      [24, 0],
      [24, 12],
      [0, 12],
    ],
    [
      [0, 0],
      [12, 0],
      [10, 30],
      [2, 30],
    ],
  ]) {
    const { strips, axis } = g.splitStrips(polygon, 3);
    assert.equal(axis, polygon[1][0] === 24 ? 0 : 1);
    near(
      strips.reduce((s, p) => s + g.polygonArea(p), 0),
      g.polygonArea(polygon),
    );
    assert.ok(strips.every((p) => p.length >= 3));
    // Every strip has a complete lawnmower with rows within half a lane of its edges.
    for (const strip of strips) {
      const survey = lawnmower(
        strip.map((p) => g.fromENU(p, [0, 0])),
        0,
        3,
      );
      const waypoints = survey
        .filter((p) => p.kind === "waypoint")
        .map((p) => g.toENU([p.lat, p.lon], [0, 0]));
      assert.ok(waypoints.length >= 2);
      const minY = Math.min(...strip.map((p) => p[1])),
        maxY = Math.max(...strip.map((p) => p[1]));
      assert.ok(Math.min(...waypoints.map((p) => p[1])) - minY <= 1.5 + 1e-6);
      assert.ok(maxY - Math.max(...waypoints.map((p) => p[1])) <= 3 + 1e-6);
    }
  }
  near(
    g.polygonArea(
      g.clipPolygon(
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
        0,
        5,
        true,
      ),
    ),
    50,
  );
  assert.deepEqual(g.clipPolygon([], 0, 5, false), []);
  assert.throws(() =>
    g.splitStrips(
      [
        [0, 0],
        [1, 0],
      ],
      2,
    ),
  );

  assert.throws(() =>
    g.splitStrips(
      [
        [0, 0],
        [8, 8],
        [0, 8],
        [8, 0],
      ],
      2,
    ),
  );
});
test("surround has equal angles, correct radius and minimum chord separation", () => {
  const slots = g.surroundSlots([2, 3], 6, 3, 2);
  slots.forEach((p) => near(g.distance(p, [2, 3]), 3));
  assert.ok(g.separated(slots, 3));
  assert.throws(() => g.surroundSlots([0, 0], 8, 2, 2));
  assert.throws(() => g.surroundSlots([0, 0], 2, 1.9));
});
test("follow goal uses north-clockwise heading and enforces following minimum", () => {
  assert.deepEqual(g.followGoal([1, 5], 0, 2.5), [1, 2.5]);
  near(g.followGoal([5, 1], Math.PI / 2, 2.5)[0], 2.5);
  assert.throws(() => g.followGoal([0, 0], 0, 1.99));
  assert.throws(() => g.followGoal([0, 0], NaN, 2));
});
test("sync pauses only ACTIVE missions beyond one spacing and resumes with hysteresis", () => {
  assert.deepEqual(g.syncPauseRule([3, 0], [false, false], [true, true], 2), [
    "pause",
    undefined,
  ]);
  assert.deepEqual(g.syncPauseRule([2, 0], [false, false], [true, true], 2), [
    undefined,
    undefined,
  ]);
  assert.deepEqual(g.syncPauseRule([0.9, 0], [true, false], [false, true], 2), [
    "resume",
    undefined,
  ]);
  assert.deepEqual(g.syncPauseRule([1.5, 0], [true, false], [false, true], 2), [
    undefined,
    undefined,
  ]);
  assert.deepEqual(g.syncPauseRule([5, 0], [false, false], [true, false], 2), [
    undefined,
    undefined,
  ]);
});
test("asynchronous route clearance includes endpoints and stationary slots", () => {
  near(g.segmentDistance([0, 0], [10, 0], [5, -5], [5, 5]), 0);
  near(g.segmentDistance([0, 0], [10, 0], [0, 3], [10, 3]), 3);
  near(g.segmentDistance([0, 0], [10, 0], [5, 0], [5, 0]), 0);
  assert.ok(
    g.routesSeparated(
      [
        [
          [0, 0],
          [10, 0],
        ],
        [
          [0, 3],
          [10, 3],
        ],
      ],
      3,
    ),
  );
  assert.equal(
    g.routesSeparated(
      [
        [
          [0, 0],
          [10, 0],
        ],
        [
          [5, 1],
          [5, 5],
        ],
      ],
      1.5,
    ),
    false,
  );
});
test("concave strips preserve area and segment containment rejects turns through a notch", () => {
  const polygon = [
    [0, 0],
    [10, 0],
    [10, 2],
    [2, 2],
    [2, 8],
    [10, 8],
    [10, 10],
    [0, 10],
  ];
  const { strips } = g.splitStrips(polygon, 2);
  near(g.polygonArea(polygon), 52);
  near(
    strips.reduce((sum, strip) => sum + g.polygonArea(strip), 0),
    52,
  );
  for (let x = 0.5; x < 10; x++)
    for (let y = 0.5; y < 10; y++)
      assert.equal(
        strips.some((strip) => g.pointInPolygon([x, y], strip)),
        g.pointInPolygon([x, y], polygon),
      );
  assert.equal(g.pointInPolygon([0, 5], polygon), true);
  assert.equal(g.pointInPolygon([5, 5], polygon), false);
  assert.equal(g.pointInPolygon([1, 5], polygon), true);
  assert.equal(g.pointInPolygon([1, 1], []), false);
  assert.equal(g.segmentInPolygon([1, 1], [9, 1], polygon), true);
  assert.equal(g.segmentInPolygon([1, 1], [1, 9], polygon), true);
  assert.equal(g.segmentInPolygon([9, 1], [9, 9], polygon), false);
  assert.equal(g.segmentInPolygon([-1, 1], [1, 1], polygon), false);
  assert.equal(g.segmentInPolygon([2, 2], [2, 8], polygon), true);
  assert.equal(g.segmentInPolygon([1, 1], [1, 1], polygon), true);
});

test("surround accepts robots that start 1.7 m apart and keeps routes separated", () => {
  // Owner field case: GPS starts 1.7 m apart, spacing 2 m, surround radius 3 m.
  const starts = [
      [0, -0.85],
      [0, 0.85],
    ],
    slots = g.surroundSlots([10, 0], 2, 3, 2);
  const order = g.assignSlots(starts, slots, 2);
  assert.equal(new Set(order).size, 2);
  const routes = starts.map((p, i) => [p, slots[order[i]]]);
  assert.equal(g.routesSeparated(routes, 1.5 - 0.4), true);
  for (const k of [0, 0.25, 0.5, 0.75, 1]) {
    const at = routes.map(([a, b]) => [
      a[0] + (b[0] - a[0]) * k,
      a[1] + (b[1] - a[1]) * k,
    ]);
    assert.ok(g.distance(at[0], at[1]) >= 1.7 - 1e-6);
  }
  // Starts that converge below their own initial gap are still refused.
  assert.throws(
    () =>
      g.assignSlots(
        starts,
        [
          [6, 0.3],
          [6, -0.3],
        ],
        2,
      ),
    /separated|Planned/,
  );
  // Slots themselves must stay separated.
  assert.throws(() =>
    g.assignSlots(
      starts,
      [
        [8, 0],
        [8.5, 0],
      ],
      2,
    ),
  );
});

test("coverage lanes: field polygons give lanes inside the area, count grows as spacing shrinks", () => {
  const lanes = (w, h, spacing, robots = 2) => {
    const area = [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ];
    const { strips, axis } = g.splitStrips(area, robots);
    const rot = (p) => (axis === 0 ? [p[1], p[0]] : p);
    return strips.map((strip) =>
      lawnmower(
        strip.map((p) => g.fromENU(rot(p), [0, 0])),
        0,
        spacing,
      )
        .filter((p) => p.kind === "waypoint")
        .map((p) => rot(g.toENU([p.lat, p.lon], [0, 0]))),
    );
  };
  const area = [
    [0, 0],
    [20, 0],
    [20, 15],
    [0, 15],
  ];
  const big = lanes(20, 15, 2);
  assert.deepEqual(
    big.map((r) => r.length / 2),
    [5, 5],
  );
  assert.ok(big.flat().every((p) => g.pointInPolygon(p, area)));
  assert.ok(big.every((r) => g.routeLength(r) > 5 * 14));
  assert.deepEqual(
    lanes(20, 15, 3).map((r) => r.length / 2),
    [3, 3],
  );
  // A few metres across: coarse spacing leaves a single lane, finer spacing sweeps more.
  assert.deepEqual(
    lanes(6, 5, 3).map((r) => r.length / 2),
    [1, 1],
  );
  assert.deepEqual(
    lanes(6, 5, 1.5).map((r) => r.length / 2),
    [2, 2],
  );
});
