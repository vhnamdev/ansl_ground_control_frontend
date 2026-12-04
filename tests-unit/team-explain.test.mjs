// Pure data shaping of the team explanation view.
import { test } from "node:test";
import assert from "node:assert/strict";

const { segments, stages, topActs, pointTarget, nextPinId, routeLengthM } =
  await import("../src/lib/team-explain.ts");

test("slot spans are highlighted once each, in sentence order", () => {
  assert.deepEqual(
    segments("Rescue the victim at 21.0277, 105.8558", [
      { text: "21.0277, 105.8558", label: "coord" },
      { text: "victim", label: "target" },
      { text: "missing", label: "x" },
    ]),
    [
      { text: "Rescue the " },
      { text: "victim", label: "target" },
      { text: " at " },
      { text: "21.0277, 105.8558", label: "coord" },
    ],
  );
  // Two slots with the same text take two different occurrences.
  assert.equal(
    segments("go go", [
      { text: "go", label: "a" },
      { text: "go", label: "b" },
    ]).length,
    3,
  );
});

test("playback stages: input, nlu, goal, one per step, proposals, done", () => {
  const at = (t) => t.map((x) => `${x.stage}.${x.k}`);
  assert.deepEqual(at(stages(2, true)), [
    "input.0",
    "nlu.0",
    "goal.0",
    "step.1",
    "step.2",
    "proposals.2",
    "done.2",
  ]);
  // Events carry no NLU and may carry no steps.
  assert.deepEqual(at(stages(0, false)), [
    "input.0",
    "goal.0",
    "proposals.0",
    "done.0",
  ]);
});

test("top acts are the best scored, highest first", () => {
  const acts = [
    { name: "a", score: 0.1 },
    { name: "b", score: 0.9 },
    { name: "c", score: 0.5 },
    { name: "d", score: 0.3 },
  ];
  assert.deepEqual(
    topActs(acts).map((a) => a.name),
    ["b", "c", "d"],
  );
  assert.equal(acts[0].name, "a", "input is not reordered");
  assert.deepEqual(topActs([]), []);
});

test("pins, point targets and route length", () => {
  assert.equal(nextPinId([]), "pin-1");
  assert.equal(
    nextPinId([{ id: "pin-1" }, { id: "det-9" }, { id: "pin-4" }]),
    "pin-5",
  );
  assert.deepEqual(pointTarget("point:21.0277,105.8558"), [21.0277, 105.8558]);
  assert.equal(pointTarget("detection:pin-1"), undefined);
  assert.equal(pointTarget(undefined), undefined);
  const m = routeLengthM([
    [21, 105],
    [21.001, 105],
  ]);
  assert.ok(m >= 110 && m <= 112, String(m));
});
