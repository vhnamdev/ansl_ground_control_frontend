import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyTf,
  defaultPair,
  nudge,
  pairKey,
  poseInMerged,
  rotateAbout,
  shouldRefresh,
} from "../src/lib/merged-map.ts";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("applyTf rotates then translates", () => {
  const p = applyTf({ xM: 1, yM: 2, yawRad: Math.PI / 2 }, { x: 1, y: 0 });
  close(p.x, 1);
  close(p.y, 3);
});

test("poseInMerged adds yaw and wraps", () => {
  const p = poseInMerged(
    { xM: 0, yM: 0, yawRad: Math.PI * 0.75 },
    { x: 0, y: 0, yaw: Math.PI * 0.5 },
  );
  close(p.yaw, -Math.PI * 0.75);
});

test("nudge translates 0.1 m and rotates 1 degree about the pivot", () => {
  const t = { xM: 1, yM: 1, yawRad: 0 };
  close(nudge(t, "right").xM, 1.1);
  close(nudge(t, "down").yM, 0.9);
  const r = nudge(t, "ccw", { x: 0, y: 0 });
  close(r.yawRad, Math.PI / 180);
  close(Math.hypot(r.xM, r.yM), Math.SQRT2);
});

test("rotating about the robot keeps the robot fixed in the merged frame", () => {
  const t = { xM: 2, yM: -1, yawRad: 0.3 };
  const pose = { x: 1.5, y: 0.5, yaw: 0 };
  const before = poseInMerged(t, pose);
  const after = poseInMerged(rotateAbout(t, 0.2, before), pose);
  close(after.x, before.x);
  close(after.y, before.y);
});

test("shouldRefresh waits 5 s and respects busy / nudge / alignment", () => {
  const base = { aligned: true, busy: false, nudging: false, lastMs: 0 };
  assert.equal(shouldRefresh({ ...base, nowMs: 4999 }), false);
  assert.equal(shouldRefresh({ ...base, nowMs: 5000 }), true);
  assert.equal(shouldRefresh({ ...base, nowMs: 9000, busy: true }), false);
  assert.equal(shouldRefresh({ ...base, nowMs: 9000, nudging: true }), false);
  assert.equal(shouldRefresh({ ...base, nowMs: 9000, aligned: false }), false);
});

test("defaultPair prefers real robots; pairKey is ordered", () => {
  const robots = [
    { id: "sim", simulated: true },
    { id: "a", simulated: false },
    { id: "b", simulated: false },
  ];
  assert.deepEqual(defaultPair(robots), ["a", "b"]);
  assert.deepEqual(defaultPair(robots.slice(0, 2)), ["a", "sim"]);
  assert.notEqual(pairKey("a", "b"), pairKey("b", "a"));
});
