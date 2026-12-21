import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import { planArc } from "../src/lib/arc-planner.ts";
import { planFrontier, planTo } from "../src/lib/frontier.ts";

const R = 0.9;
const start = { x: 0, y: 0, yaw: 0 };
function room(cell = () => 1) {
  const g = {
    width: 120,
    height: 120,
    resolution: 0.1,
    originX: -6,
    originY: -6,
    cells: new Uint8Array(14400),
  };
  for (let j = 0; j < g.height; j++)
    for (let i = 0; i < g.width; i++)
      g.cells[j * g.width + i] = cell(
        g.originX + (i + 0.5) * g.resolution,
        g.originY + (j + 0.5) * g.resolution,
      );
  return g;
}

// Independent dense integration and separating-axis check of the inflated body against cell squares.
function assertSafe(g, pose, plan) {
  assert.equal(plan.kind, "forward");
  assert.ok(plan.clearanceM >= 0);
  assert.ok(plan.pathM <= 2.5 + 1e-9);
  const total = plan.segments.reduce((s, p) => s + p.lengthM, 0);
  assert.ok(Math.abs(total - plan.pathM) < 1e-9);
  let p = { ...pose },
    travelled = 0;
  function footprint() {
    const c = Math.cos(p.yaw),
      s = Math.sin(p.yaw);
    // Leaving the start pose needs only 0.05 m (planner LEAVE_M 0.4 plus half a sample step).
    const clearance =
      travelled <= 0.425 ? Math.min(plan.clearanceM, 0.05) : plan.clearanceM;
    const hl = 0.35 + clearance,
      hw = 0.225 + clearance;
    const corners = [
      [-hl, -hw],
      [-hl, hw],
      [hl, -hw],
      [hl, hw],
    ].map(([x, y]) => [p.x + x * c - y * s, p.y + x * s + y * c]);
    assert.ok(
      corners.every(
        ([x, y]) =>
          x > g.originX &&
          y > g.originY &&
          x < g.originX + g.width * g.resolution &&
          y < g.originY + g.height * g.resolution,
      ),
      "footprint left map",
    );
    const loX = Math.floor(
      (Math.min(...corners.map((v) => v[0])) - g.originX) / g.resolution,
    );
    const hiX = Math.floor(
      (Math.max(...corners.map((v) => v[0])) - g.originX) / g.resolution,
    );
    const loY = Math.floor(
      (Math.min(...corners.map((v) => v[1])) - g.originY) / g.resolution,
    );
    const hiY = Math.floor(
      (Math.max(...corners.map((v) => v[1])) - g.originY) / g.resolution,
    );
    for (let j = loY; j <= hiY; j++)
      for (let i = loX; i <= hiX; i++) {
        const value = g.cells[j * g.width + i];
        if (value === 1) continue;
        const x = g.originX + i * g.resolution,
          y = g.originY + j * g.resolution;
        const box = [
          [x, y],
          [x + g.resolution, y],
          [x, y + g.resolution],
          [x + g.resolution, y + g.resolution],
        ];
        const overlaps = [
          [1, 0],
          [0, 1],
          [c, s],
          [-s, c],
        ].every(([ax, ay]) => {
          const a = corners.map(([x, y]) => x * ax + y * ay),
            b = box.map(([x, y]) => x * ax + y * ay);
          return (
            Math.max(...a) >= Math.min(...b) && Math.max(...b) >= Math.min(...a)
          );
        });
        if (overlaps)
          assert.ok(
            value === 0 && total - travelled <= 0.3 + 1e-8,
            `non-free footprint cell ${i},${j}, ${total - travelled} m remaining`,
          );
      }
  }
  footprint();
  for (const seg of plan.segments) {
    assert.ok(Math.abs(seg.curvature) <= 1 / R + 1e-9, "turn radius below R");
    const n = Math.ceil(seg.lengthM / 0.005),
      ds = seg.lengthM / n;
    for (let k = 0; k < n; k++) {
      // Midpoint integration is deliberately different from the planner's exact circle formula.
      const yaw = p.yaw + (seg.curvature * ds) / 2;
      p.x += ds * Math.cos(yaw);
      p.y += ds * Math.sin(yaw);
      p.yaw += ds * seg.curvature;
      travelled += ds;
      footprint();
    }
  }
  assert.ok(Math.hypot(p.x - plan.target[0], p.y - plan.target[1]) < 1e-5);
  assert.ok(Math.abs(p.yaw - plan.endPose.yaw) < 1e-8);
  let at = [pose.x, pose.y];
  for (const point of plan.route) {
    assert.ok(Math.hypot(point[0] - at[0], point[1] - at[1]) <= 0.3 + 1e-8);
    at = point;
  }
  assert.deepEqual(at, plan.target);
  const points = [[pose.x, pose.y], ...plan.route];
  for (let i = 2; i < points.length; i++) {
    const [a, b, c] = points.slice(i - 2, i + 1);
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const ac = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const cross = Math.abs(
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
    );
    assert.ok(
      (2 * cross) / (ab * bc * ac) <= 1 / R + 1e-8,
      "waypoint circumradius below R",
    );
  }
}

test("straight corridor chooses zero curvature", () => {
  const g = room((_x, y) => (Math.abs(y) > 1 ? 2 : 1));
  const p = planArc(g, start, [[4, 0]]);
  assertSafe(g, start, p);
  assert.ok(p.segments.every((s) => s.curvature === 0));
});

test("a short straight hop into a wall has lower priority than a turn with room to continue", () => {
  const g = room();
  const pose = { x: 4.2, y: 0, yaw: 0 };
  const p = planArc(g, pose, [[5.4, 0]]);
  assertSafe(g, pose, p);
  assert.notEqual(p.segments[0].curvature, 0);
});

test("an arc stops on entering goal tolerance instead of continuing past home", () => {
  const g = room();
  const p = planArc(g, start, [[1.15, 0]], { goalToleranceM: 0.35 });
  assertSafe(g, start, p);
  assert.ok(Math.hypot(p.target[0] - 1.15, p.target[1]) <= 0.35);
  assert.ok(p.pathM < 1);
});

for (const side of [1, -1])
  test(`obstacle ahead, open ${side === 1 ? "left" : "right"}: turns into the open side`, () => {
    const g = room((x, y) => (x >= 1.7 && side * y < 0.2 ? 2 : 1));
    const p = planArc(g, start, [[4, 0]]);
    assertSafe(g, start, p);
    assert.ok(p.segments[0].curvature * side > 0);
    assert.ok(
      p.route.every(([, y]) => side * y >= 0),
      "never steers into the blocked side",
    );
    assert.equal(
      p.segments.length,
      2,
      "two arcs can go around clutter and straighten out",
    );
  });

for (const side of [1, -1])
  test(`target behind uses a forward turn on the open ${side === 1 ? "left" : "right"}`, () => {
    const g = room((_x, y) => (side * y < -0.9 ? 2 : 1));
    const p = planArc(g, start, [[-3, 0]]);
    assertSafe(g, start, p);
    assert.ok(p.segments[0].curvature * side > 0);
    assert.ok(Math.abs(p.endPose.yaw) > Math.PI / 2);
    assert.ok(p.route[0][0] > 0, "initial waypoint must be ahead");
  });

test("all arcs blocked, occupied start, unknown start, or off-map footprint requests reverse", () => {
  for (const value of [0, 2])
    assert.equal(
      planArc(
        room(() => value),
        start,
        [[4, 0]],
      ).kind,
      "reverse",
    );
  assert.equal(
    planArc(room(), { x: 5.8, y: 0, yaw: 0 }, [[4, 0]]).kind,
    "reverse",
  );
  const g = room((x) => (x >= 0.8 ? 2 : 1));
  assert.equal(planArc(g, start, [[4, 0]]).kind, "reverse");
});

test("fallback clearance is explicit and used only when the wider envelope cannot fit", () => {
  const g = room((_x, y) => (Math.abs(y) >= 0.6 ? 2 : 1));
  const p = planArc(g, start, [[3, 0]]);
  assertSafe(g, start, p);
  assert.equal(p.clearanceM, 0.25);
  assert.match(p.reason, /curvature .*length .*clearance 0.25/);
  assert.equal(
    planArc(g, start, [[3, 0]], {
      fallbackClearanceM: 0.35,
      minClearanceM: 0.35,
    }).kind,
    "reverse",
  );
});

test("unknown is permitted only in the last 0.3 m, while occupied remains forbidden", () => {
  const o = {
    lengthsM: [1.4],
    curvatures: [0],
    allowTwoSegment: false,
    minClearanceM: 0.25,
  };
  const g = room((x) => (x >= 1.9 ? 0 : 1));
  const p = planArc(g, start, [[3, 0]], o);
  assertSafe(g, start, p);
  assert.equal(
    planArc(
      room((x) => (x >= 1.5 ? 0 : 1)),
      start,
      [[3, 0]],
      o,
    ).kind,
    "reverse",
  );
  assert.equal(
    planArc(
      room((x) => (x >= 1.9 ? 2 : 1)),
      start,
      [[3, 0]],
      o,
    ).kind,
    "reverse",
  );
});

test("leaving the start pose tolerates clutter or a parked robot beside the body", () => {
  const g = room((_x, y) => (y >= 0.3 && y <= 0.4 && _x < 0.3 ? 2 : 1));
  const p = planArc(g, start, [[3, 0]]);
  assertSafe(g, start, p);
});

test("swept body catches a chair leg off the centreline and a standing robot", () => {
  const o = {
    lengthsM: [1.4],
    curvatures: [0],
    allowTwoSegment: false,
    minClearanceM: 0.25,
  };
  const g = room((x, y) => (x > 0.7 && x < 0.8 && y > 0.4 && y < 0.5 ? 2 : 1));
  assert.equal(planArc(g, start, [[3, 0]], o).kind, "reverse");
  assert.equal(
    planArc(room(), start, [[3, 0]], { ...o, standing: [[1.3, 0]] }).kind,
    "reverse",
  );
});

test("invalid geometry or tighter-than-R samples are rejected", () => {
  assert.throws(
    () => planArc(room(), { ...start, yaw: NaN }, [[3, 0]]),
    /Invalid/,
  );
  assert.throws(
    () => planArc(room(), start, [[3, 0]], { curvatures: [2] }),
    /Invalid/,
  );
});

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/lab-maps-20261204.json", import.meta.url),
    "utf8",
  ),
);
for (const m of fixture.maps)
  test(`real lab ${m.robot_id}: every accepted explore/cover and home hop respects R and clearance`, () => {
    const g = {
      width: m.width,
      height: m.height,
      resolution: m.resolution_m,
      originX: m.origin_x_m,
      originY: m.origin_y_m,
      cells: new Uint8Array(
        inflateSync(Buffer.from(m.cells_zlib_b64, "base64")),
      ),
    };
    const before = g.cells.slice();
    const home = { x: m.pose.x_m, y: m.pose.y_m, yaw: m.pose.yaw_rad };
    const poses = [
      home,
      ...[
        [0.35, -3.75],
        [0.75, -3.75],
        [2.75, -4.15],
        [-0.45, -2.95],
      ].flatMap(([x, y]) =>
        [0, Math.PI / 2, Math.PI, -Math.PI / 2].map((yaw) => ({ x, y, yaw })),
      ),
    ];
    let accepted = 0,
      reversed = 0;
    for (const pose of poses) {
      const robot = { id: m.robot_id, ...pose };
      const frontier = planFrontier(g, [robot], {
        avoid: [[pose.x, pose.y]],
        sector: home,
      }).plans[0];
      const back = planTo(g, robot, [home.x, home.y]);
      for (const target of [frontier?.target, back?.target].filter(Boolean)) {
        const p = planArc(g, pose, [target]);
        if (p.kind === "reverse") {
          reversed++;
          continue;
        }
        assertSafe(g, pose, p);
        accepted++;
      }
    }
    // Both recorded start poses sit beside clutter; they must still leave forward.
    assert.ok(accepted >= 2, "fixture must exercise accepted arcs");
    for (const target of [
      planFrontier(g, [{ id: m.robot_id, ...home }], { sector: home }).plans[0]
        ?.target,
    ].filter(Boolean))
      assert.equal(
        planArc(g, home, [target]).kind,
        "forward",
        "start pose must leave forward",
      );
    assert.deepEqual(g.cells, before);
    console.log(
      `${m.robot_id}: ${accepted} accepted arcs checked, ${reversed} reverse requests`,
    );
  });
