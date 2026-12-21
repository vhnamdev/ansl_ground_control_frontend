import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { clearBehind, planFrontier, planTo } from "../src/lib/frontier.ts";

// 10 m x 6 m room at 0.1 m: walls around, known-free on the left 4 m, unknown on the right.
function room() {
  const w = 100,
    h = 60,
    cells = new Uint8Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const wall = i === 0 || j === 0 || j === h - 1 || i === w - 1;
      cells[j * w + i] = wall ? 2 : i < 40 ? 1 : 0;
    }
  return {
    width: w,
    height: h,
    resolution: 0.1,
    originX: 0,
    originY: 0,
    cells,
  };
}

test("one robot heads for the unknown side and the route is cut at maxStep", () => {
  const { plans, done } = planFrontier(room(), [{ id: "a", x: 1, y: 3 }], {
    maxStepM: 2,
  });
  assert.equal(done, false);
  assert.equal(plans.length, 1);
  const [x, y] = plans[0].target;
  assert.ok(x > 2.5 && x < 3.2, `target x ${x}`); // 2 m step from x=1
  assert.ok(Math.abs(y - 3) < 0.3);
  assert.ok(plans[0].route.length >= 1);
});

test("nothing unknown reachable: cover free space until visited", () => {
  const g = room();
  g.cells.forEach((c, k) => {
    if (c === 0) g.cells[k] = 1;
  });
  // With coverage fallback a known room is finished only after its free space has been visited.
  const avoid = [];
  for (let round = 0; round < 100; round++) {
    const r = planFrontier(g, [{ id: "a", x: 1, y: 3 }], {
      avoid,
      maxStepM: 50,
    });
    if (r.done) {
      assert.ok(avoid.length > 0);
      assert.ok(r.reason);
      return;
    }
    const p = r.plans[0];
    assert.equal(p.kind, "cover");
    for (const q of [[1, 3], ...avoid])
      assert.ok(Math.hypot(p.target[0] - q[0], p.target[1] - q[1]) >= 1.2);
    avoid.push(p.target);
  }
  assert.fail("coverage must finish in a finite room");
});

test("a wall between robot and frontier is never crossed", () => {
  const g = room();
  for (let j = 0; j < 60; j++) g.cells[j * 100 + 20] = 2; // full wall at x=2 m
  const r = planFrontier(g, [{ id: "a", x: 1, y: 3 }], { maxStepM: 50 });
  // Coverage may move on this side of the wall; it must still never cross it.
  assert.ok(r.plans.length);
  assert.equal(r.plans[0].kind, "cover");
  assert.ok(r.plans[0].route.every(([x]) => x < 2));
});

test("two robots get different frontiers, spread apart", () => {
  const g = room();
  // Second unknown pocket at the top-left so there are two clusters.
  for (let j = 50; j < 59; j++)
    for (let i = 5; i < 15; i++) g.cells[j * 100 + i] = 0;
  const { plans } = planFrontier(
    g,
    [
      { id: "a", x: 1, y: 2 },
      { id: "b", x: 3, y: 2 },
    ],
    { maxStepM: 50 },
  );
  assert.equal(plans.length, 2);
  const [pa, pb] = plans.map((p) => p.target);
  assert.ok(Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) > 1.5, `${pa} ${pb}`);
});

test("visited targets are skipped", () => {
  const g = room();
  const first = planFrontier(g, [{ id: "a", x: 2, y: 3 }], { maxStepM: 50 })
    .plans[0].target;
  const again = planFrontier(g, [{ id: "a", x: 2, y: 3 }], {
    maxStepM: 50,
    avoid: [first],
    avoidM: 10,
  });
  // A visited frontier now falls back to coverage, without choosing that frontier again.
  assert.ok(again.plans.every((p) => p.kind === "cover"));
  assert.equal(
    planFrontier(g, [{ id: "a", x: 2, y: 3 }], {
      maxStepM: 50,
      avoid: [first],
      avoidM: 10,
      coverM: 10,
    }).done,
    true,
  );
});

test("the other robot blocks its surroundings", () => {
  // 1.2 m wide corridor (y 2.4..3.6) to the unknown side; robot b stands in it.
  const g = room();
  for (let j = 1; j < 59; j++)
    for (let i = 1; i < 40; i++) if (j < 24 || j > 36) g.cells[j * 100 + i] = 2;
  const r = planFrontier(
    g,
    [
      { id: "a", x: 1, y: 3 },
      { id: "b", x: 2.5, y: 3 },
    ],
    { maxStepM: 50, clearanceM: 0.1 },
  );
  assert.equal(
    r.plans.find((p) => p.id === "a"),
    undefined,
    "a must not drive through b",
  );
});

test("robots starting closer than robotM can still leave each other", () => {
  // One frontier line: only one robot is served; each must be able to get out when alone in turn.
  for (const [me, other] of [
    [2, 2.45],
    [2.45, 2],
  ]) {
    const { plans } = planFrontier(
      room(),
      [
        { id: "a", x: me, y: 3 },
        { id: "b", x: other, y: 3 },
      ],
      { maxStepM: 1.5 },
    );
    assert.equal(plans.length, 1);
    assert.ok(plans[0].route.length > 0);
  }
  // Behind the other robot (it stands between me and the frontier): still finds a way around.
  const { plans } = planFrontier(
    room(),
    [
      { id: "a", x: 2, y: 3 },
      { id: "b", x: 2.45, y: 3 },
    ],
    { maxStepM: 50, spreadM: 0 },
  );
  assert.ok(plans.length >= 1);
});

test("heading: a target ahead beats a nearer one behind", () => {
  // Unknown on both ends of a free strip; robot at x=4 facing +x, the left end is nearer.
  const w = 100,
    h = 30,
    cells = new Uint8Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++)
      cells[j * w + i] = j === 0 || j === h - 1 ? 2 : i < 10 || i > 80 ? 0 : 1;
  const g = {
    width: w,
    height: h,
    resolution: 0.1,
    originX: 0,
    originY: 0,
    cells,
  };
  const ahead = planFrontier(g, [{ id: "a", x: 4, y: 1.5, yaw: 0 }], {
    maxStepM: 50,
    clearanceM: 0.2,
  }).plans[0];
  assert.ok(ahead.target[0] > 4, `went to ${ahead.target}`);
  const back = planFrontier(g, [{ id: "a", x: 4, y: 1.5, yaw: Math.PI }], {
    maxStepM: 50,
    clearanceM: 0.2,
  }).plans[0];
  assert.ok(back.target[0] < 4);
});

test("clearBehind: free band yes, wall or unknown behind no", () => {
  const g = room(); // free x<4, wall at x=0
  assert.equal(clearBehind(g, 2, 3, 0, 0.3, 1.0, 0.3), true);
  assert.equal(clearBehind(g, 0.8, 3, 0, 0.3, 1.0, 0.3), false); // wall behind
  assert.equal(clearBehind(g, 3, 3, Math.PI, 0.3, 1.5, 0.3), false); // unknown behind (x>4)
  // allowUnknown: unknown (and off-map) is fine, a mapped wall still blocks.
  assert.equal(clearBehind(g, 3, 3, Math.PI, 0.3, 1.5, 0.3, 0, true), true);
  assert.equal(clearBehind(g, 0.8, 3, 0, 0.3, 1.0, 0.3, 0, true), false);
});

test("clearBehind ignores only footprint cells; the rest of the entire rear band must be free", () => {
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 4]) {
    for (const value of [0, 2]) {
      const g = room();
      g.cells.fill(1);
      const x = 2.05,
        y = 3.05;
      // Model the unknown blind spot or occupied body using cell centres, like the planners.
      for (let j = 0; j < g.height; j++)
        for (let i = 0; i < g.width; i++)
          if (
            Math.hypot(
              (i + 0.5) * g.resolution - x,
              (j + 0.5) * g.resolution - y,
            ) <= 0.45
          )
            g.cells[j * g.width + i] = value;
      const before = g.cells.slice();
      assert.equal(clearBehind(g, x, y, yaw, 0.1, 1.05, 0.35), false);
      assert.equal(clearBehind(g, x, y, yaw, 0.1, 1.05, 0.35, 0.45), true);
      assert.equal(clearBehind(g, x, y, yaw, 0.45, 1.05, 0.35, 0.45), true);
      assert.deepEqual(g.cells, before);
      const px = x - 0.8 * Math.cos(yaw) - 0.25 * Math.sin(yaw);
      const py = y - 0.8 * Math.sin(yaw) + 0.25 * Math.cos(yaw);
      g.cells[
        Math.floor(py / g.resolution) * g.width + Math.floor(px / g.resolution)
      ] = value;
      assert.equal(clearBehind(g, x, y, yaw, 0.45, 1.05, 0.35, 0.45), false);
    }
  }
  assert.equal(clearBehind(room(), 0.5, 3, 0, 0.45, 1.05, 0.35, 0.45), false);
});

test("a robot's occupied footprint is cleared without modifying the caller's map", () => {
  const g = room();
  g.cells[30 * g.width + 10] = 2;
  const before = g.cells.slice();
  const { plans } = planFrontier(g, [{ id: "a", x: 1.05, y: 3.05 }]);
  assert.equal(plans.length, 1);
  assert.ok(plans[0].route.length);
  assert.deepEqual(g.cells, before);
});

function assertFreeRoute(g, at, route) {
  for (const q of route) {
    const steps = Math.max(
      1,
      Math.ceil(Math.hypot(q[0] - at[0], q[1] - at[1]) / (g.resolution / 4)),
    );
    for (let k = 1; k <= steps; k++) {
      const x = at[0] + ((q[0] - at[0]) * k) / steps;
      const y = at[1] + ((q[1] - at[1]) * k) / steps;
      const i = Math.floor((x - g.originX) / g.resolution);
      const j = Math.floor((y - g.originY) / g.resolution);
      assert.equal(
        g.cells[j * g.width + i],
        1,
        `route crossed non-free cell ${i},${j}`,
      );
    }
    at = q;
  }
}

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/lab-maps-20261204.json", import.meta.url),
    "utf8",
  ),
);
for (const m of fixture.maps) {
  test(`own lab fixture: ${m.robot_id} explores its start sector and can return home`, () => {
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
    const robot = { id: m.robot_id, ...home };
    const avoid = [[robot.x, robot.y]];
    let first,
      hops = 0,
      done = false;
    for (; hops <= 30; hops++) {
      const r = planFrontier(g, [robot], {
        avoid,
        sector: home,
        maxStepM: 1.5,
      });
      if (r.done) {
        assert.ok(r.reason);
        done = true;
        break;
      }
      assert.ok(
        hops < 30,
        "must exhaust this finite lab sector within 30 hops",
      );
      const p = r.plans[0];
      first ??= p;
      assert.ok(["frontier", "cover"].includes(p.kind));
      assert.ok(p.why);
      assert.ok(p.pathM > 0 && p.pathM <= 1.5);
      assert.ok(
        Math.hypot(p.route[0][0] - robot.x, p.route[0][1] - robot.y) <= 1.5,
      );
      assert.ok(
        (p.target[0] - home.x) * Math.cos(home.yaw) +
          (p.target[1] - home.y) * Math.sin(home.yaw) >=
          0.3,
      );
      assertFreeRoute(g, [robot.x, robot.y], p.route);
      avoid.push(p.target);
      robot.yaw = Math.atan2(p.target[1] - robot.y, p.target[0] - robot.x);
      [robot.x, robot.y] = p.target;
      avoid.push([robot.x, robot.y]);
    }
    assert.ok(first, "must get a plan on the first hop");
    assert.ok(done);
    const back = planTo(g, robot, [home.x, home.y], { maxStepM: 50 });
    assert.ok(back, "home must remain reachable");
    assertFreeRoute(g, [robot.x, robot.y], back.route);
    assert.ok(
      Math.hypot(back.target[0] - home.x, back.target[1] - home.y) < 0.4,
    );
    assert.deepEqual(g.cells, before);
    console.log(
      `${m.robot_id}: ${first.kind}, ${first.pathM.toFixed(3)} m, ${hops} hops until done, return ${back.pathM.toFixed(3)} m (${back.route.length} waypoints)`,
    );
  });
}

test("sector rejects frontier and coverage targets behind the start", () => {
  const g = room();
  const robot = { id: "a", x: 2, y: 3, yaw: Math.PI };
  const r = planFrontier(g, [robot], { sector: robot, maxStepM: 50 });
  assert.ok(r.plans.length);
  assert.equal(r.plans[0].kind, "cover");
  assert.ok(r.plans[0].target[0] <= 1.7);
  assert.equal(
    planFrontier(g, [robot], { sector: { x: -1, y: 3, yaw: Math.PI } }).done,
    true,
  );
});

test("planTo goes around a wall, cuts hops, and cannot cross a sealed wall", () => {
  const g = room();
  g.cells.forEach((c, k) => {
    if (c === 0) g.cells[k] = 1;
  });
  for (let j = 0; j < 40; j++) g.cells[j * g.width + 40] = 2;
  const robot = { id: "a", x: 2, y: 2 };
  const full = planTo(g, robot, [6, 2], { maxStepM: 50 });
  assert.ok(full);
  assert.ok(full.route.some((p) => p[1] > 4));
  assert.ok(Math.hypot(full.target[0] - 6, full.target[1] - 2) < 0.15);
  assertFreeRoute(g, [robot.x, robot.y], full.route);
  const hop = planTo(g, robot, [6, 2], { maxStepM: 1.5 });
  assert.ok(hop.pathM <= 1.5);
  for (let j = 40; j < 60; j++) g.cells[j * g.width + 40] = 2;
  assert.equal(planTo(g, robot, [6, 2], { maxStepM: 50 }), undefined);
});

test("unknown footprint is cleared for both planners, only within the configured disk", () => {
  const g = room();
  for (let j = 28; j <= 32; j++)
    for (let i = 8; i <= 12; i++) g.cells[j * g.width + i] = 0;
  const robot = { id: "a", x: 1.05, y: 3.05 };
  const before = g.cells.slice();
  assert.ok(planFrontier(g, [robot]).plans.length);
  assert.ok(planTo(g, robot, [3, 3], { maxStepM: 50 }));
  assert.equal(planTo(g, robot, [3, 3], { selfClearM: 0 }), undefined);
  assert.deepEqual(g.cells, before);
});

test("isolated speckles keep a 0.2 m halo and stay impassable; connected obstacles use full clearance", () => {
  const g = room();
  g.cells.forEach((c, k) => {
    if (c === 0) g.cells[k] = 1;
  });
  g.cells[30 * g.width + 30] = 2;
  const robot = { id: "a", x: 1, y: 3.05 };
  const goal = [3.05, 3.05];
  const isolated = planTo(g, robot, goal, { maxStepM: 50, clearanceM: 0.6 });
  assert.ok(isolated);
  const d = Math.hypot(
    isolated.target[0] - goal[0],
    isolated.target[1] - goal[1],
  );
  assert.ok(d > 0.19 && d < 0.4, `speckle halo ${d}`);
  assertFreeRoute(g, [robot.x, robot.y], isolated.route);
  g.cells[31 * g.width + 30] = 2;
  const connected = planTo(g, robot, goal, { maxStepM: 50, clearanceM: 0.6 });
  assert.ok(
    Math.hypot(connected.target[0] - goal[0], connected.target[1] - goal[1]) >=
      0.6 - 1e-8,
  );
  assertFreeRoute(g, [robot.x, robot.y], connected.route);
});
