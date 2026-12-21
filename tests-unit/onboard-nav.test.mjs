import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseOnboardNav,
  selectExploreMode,
  decideOnboardRequest,
  currentNavProgress,
  onboardPath,
  homeMarker,
  navRequestAttributes,
} from "../src/lib/onboard-nav.ts";
const health = (message) => ({ adapters: [{ name: "onboard_nav", message }] });
const task = { taskId: "current", kind: "explore" };
const request = (kind, extra = {}) => ({
  requestId: "request-1",
  taskId: "current",
  kind,
  reason: "",
  options: [],
  ...extra,
});

test("onboard health strictly parses the named bridge line", () => {
  for (const state of [
    "idle",
    "planning",
    "driving",
    "recovering",
    "waiting",
    "returning",
    "holding",
    "stalled",
    "junction",
  ])
    assert.deepEqual(parseOnboardNav(health(`ok ${state}`)), {
      status: "ok",
      state,
    });
  for (const status of ["not installed", "stale"])
    assert.deepEqual(parseOnboardNav(health(status)), { status });
  for (const h of [
    undefined,
    null,
    { adapters: [] },
    { adapters: [{ name: "other", message: "ok driving" }] },
    ...["ok", "ok other", "ok driving extra", "OK driving", ""].map(health),
  ])
    assert.equal(parseOnboardNav(h).status, "unknown");
});

test("only two healthy onboard robots select onboard mode", () => {
  assert.equal(
    selectExploreMode([health("ok idle"), health("ok driving")]),
    "onboard",
  );
  for (const h of [
    undefined,
    health("stale"),
    health("not installed"),
    health("unknown"),
  ]) {
    assert.equal(selectExploreMode([health("ok idle"), h]), "web");
    assert.equal(selectExploreMode([h, health("ok idle")]), "web");
  }
  for (const hs of [[], [health("ok idle")], Array(3).fill(health("ok idle"))])
    assert.equal(selectExploreMode(hs), "web");
});

for (const kind of ["done", "decide", "battery"])
  test(`${kind} proposes return home with confirmation for real robots`, () => {
    const d = decideOnboardRequest(request(kind), task);
    assert.equal(d.outcome, "propose");
    assert.equal(d.suggested, "return_home");
    assert.equal(d.requiresConfirmation, true);
    assert.ok(d.reason.length > 10);
  });

test("done after return_home finishes; hold cannot finish exploration", () => {
  assert.equal(
    decideOnboardRequest(request("done"), { ...task, kind: "return_home" })
      .outcome,
    "finished",
  );
  assert.equal(
    decideOnboardRequest(request("done"), { ...task, kind: "hold" }).outcome,
    "ignore",
  );
});

test("stuck preserves offered options and reason, never silently executes an unsupported skip", () => {
  const d = decideOnboardRequest(
    request("stuck", {
      reason: "Blocked after three recoveries",
      options: [
        { id: "skip_area", label: "Skip area", cost: 1 },
        { id: "return_home", label: "Return home", cost: 2 },
        { id: "hold", label: "Hold", cost: 0 },
      ],
    }),
    task,
  );
  assert.equal(d.outcome, "propose");
  assert.equal(d.requiresConfirmation, true);
  assert.equal(d.reason, "Blocked after three recoveries");
  assert.deepEqual(
    d.choices.map((o) => o.id),
    ["skip_area", "return_home", "hold"],
  );
  assert.equal(d.choices[0].task, undefined);
  assert.ok(d.choices[0].unavailable);
  assert.equal(d.suggested, "return_home");
  assert.deepEqual(
    decideOnboardRequest(request("stuck"), task).choices.map((o) => o.task),
    ["return_home", "hold"],
  );
});

test("link loss warns without a command; error proposes hold", () => {
  const d = decideOnboardRequest(request("link_lost_returning"), task);
  assert.equal(d.outcome, "warning");
  assert.deepEqual(d.choices, []);
  assert.equal(decideOnboardRequest(request("error"), task).suggested, "hold");
});

test("unknown, empty and old-task requests are ignored; simulation never relaxes real confirmation", () => {
  for (const r of [
    request("unknown"),
    request("done", { taskId: "old" }),
    request("done", { requestId: "" }),
  ])
    assert.equal(decideOnboardRequest(r, task).outcome, "ignore");
  assert.equal(
    decideOnboardRequest(request("stuck"), task, true).requiresConfirmation,
    false,
  );
  assert.equal(
    decideOnboardRequest(request("stuck"), task, false).requiresConfirmation,
    true,
  );
});

test("progress stays tied to task, finite path and SLAM session", () => {
  const p = {
    taskId: "current",
    slamSession: 2,
    path: [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ],
  };
  assert.equal(currentNavProgress(p, "old"), undefined);
  assert.equal(currentNavProgress(p, "current"), p);
  assert.deepEqual(onboardPath(p, 2), p.path);
  assert.deepEqual(onboardPath(p, 3), []);
  assert.deepEqual(onboardPath({ ...p, path: [{ x: NaN, y: 0 }] }), []);
  assert.deepEqual(
    onboardPath({ ...p, path: Array(51).fill({ x: 0, y: 0 }) }),
    [],
  );
});

test("homeMarker only returns the home of the current SLAM session", () => {
  const progress = { home: { x: 1, y: 2, yaw: 0.5 }, slamSession: 3 };
  assert.equal(homeMarker(progress, 4), null);
  assert.equal(homeMarker(progress, undefined), null);
  assert.equal(homeMarker({ slamSession: 3 }, 3), null);
  assert.deepEqual(homeMarker(progress, 3), { x: 1, y: 2, yaw: 0.5 });
});

test("done on a goto proposes exploring again first", () => {
  const d = decideOnboardRequest(request("done"), {
    taskId: "current",
    kind: "goto",
  });
  assert.equal(d.outcome, "propose");
  assert.equal(d.suggested, "explore");
});

test("nav request attributes carry at most 8 gaps, the map and the gap id", () => {
  const gaps = Array.from({ length: 10 }, (_, i) => ({
    id: `g${i + 1}`,
    x: i,
    y: 1,
    widthM: 0.5,
    distM: i,
    reason: "narrow",
  }));
  const map = { freeM2: 9, frontierM: 2, minX: -1, minY: -2, maxX: 3, maxY: 4 };
  const a = navRequestAttributes(request("done", { gaps, map }), {
    kind: "goto",
    gapId: "g2",
  });
  assert.equal(a.kind, "done");
  assert.equal(a.task_kind, "goto");
  assert.equal(a.gap_id, "g2");
  const sent = JSON.parse(a.gaps);
  assert.equal(sent.length, 8);
  assert.deepEqual(sent[0], {
    id: "g1",
    x: 0,
    y: 1,
    width_m: 0.5,
    dist_m: 0,
    reason: "narrow",
  });
  assert.deepEqual(JSON.parse(a.map), {
    free_m2: 9,
    frontier_m: 2,
    min_x: -1,
    min_y: -2,
    max_x: 3,
    max_y: 4,
  });
  const b = navRequestAttributes(request("done", { gaps: [] }), {
    kind: "explore",
  });
  assert.equal("gaps" in b || "map" in b || "gap_id" in b, false);
});
