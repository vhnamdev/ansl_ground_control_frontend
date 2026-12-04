import assert from "node:assert/strict";
import { test } from "node:test";
import {
  angleDiffDeg,
  circularMeanDeg,
  evaluateDirection,
  foldDrive,
  emptyDrive,
} from "../src/lib/setup-checks.ts";

// 1e-5 deg latitude ~ 1.11 m
const at = (north, east, headingDeg, extra = {}) => ({
  lat: 10 + north * 1e-5,
  lon: 20 + (east * 1e-5) / Math.cos((10 * Math.PI) / 180),
  headingDeg,
  ...extra,
});

test("angle helpers wrap around north", () => {
  assert.equal(angleDiffDeg(359, 1), 2);
  assert.equal(angleDiffDeg(1, 359), -2);
  const m = circularMeanDeg([359, 1]);
  assert.ok(m < 0.001 || m > 359.999);
});

test("straight drive with matching heading passes", () => {
  const r = evaluateDirection([at(0, 0, 90), at(0, 3, 90)]);
  assert.equal(r.verdict, "pass");
  assert.ok(
    Math.abs(r.distanceM - 3.34) < 0.1 && Math.abs(r.trackDeg - 90) < 0.5,
  );
});

test("heading 359/1 vs track north passes across the wrap", () => {
  const r = evaluateDirection([at(0, 0, 359), at(3, 0, 1)]);
  assert.equal(r.verdict, "pass");
  assert.ok(Math.abs(r.diffDeg) < 1);
});

test("30 deg off warns, 90 deg off fails", () => {
  assert.equal(
    evaluateDirection([at(0, 0, 330), at(3, 0, 330)]).verdict,
    "warn",
  );
  assert.equal(
    evaluateDirection([at(0, 0, 270), at(3, 0, 270)]).verdict,
    "fail",
  );
});

test("short movement and missing fix fail", () => {
  assert.equal(evaluateDirection([at(0, 0, 0), at(1, 0, 0)]).reason, "short");
  assert.equal(evaluateDirection([]).reason, "no-fix");
  assert.equal(evaluateDirection([at(0, 0, 0)]).verdict, "fail");
});

test("reversing is flagged", () => {
  const r = evaluateDirection([
    at(0, 0, 0, { forwardMps: -0.5 }),
    at(-3, 0, 0, { forwardMps: -0.5 }),
  ]);
  assert.equal(r.reason, "reversing");
});

test("test drive detects forward, turn, stop and idle", () => {
  let d = emptyDrive;
  const s = (n, h, f, speed, armed = true) => ({
    ...at(n, 0, h),
    forwardMps: f,
    speed,
    armed,
  });
  d = foldDrive(d, s(0, 0, 0.5, 0.5));
  d = foldDrive(d, s(2, 0, 0.5, 0.5));
  assert.ok(d.moved && d.fwdM > 1.5);
  d = foldDrive(d, s(2, 40, 0, 0.5));
  assert.ok(d.rightDeg >= 30 && d.leftDeg === 0);
  d = foldDrive(d, s(2, 0, 0, 0));
  assert.ok(d.leftDeg >= 30 && d.stopped);
  d = foldDrive(d, s(2, 0, 0, 0, false));
  assert.ok(d.idle);
});
