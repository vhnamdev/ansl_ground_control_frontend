import { test } from "node:test";
import assert from "node:assert/strict";
import {
  gamepadReading,
  keyboardVelocity,
  constrainManualVelocity,
} from "../src/lib/manual-input.ts";
const pad = () => ({
  connected: true,
  mapping: "standard",
  axes: [0, 0],
  buttons: Array.from({ length: 5 }, () => ({ pressed: false, value: 0 })),
});
test("standard gamepad uses FLU signs, deadzone and held LB", () => {
  const p = pad();
  assert.deepEqual(gamepadReading(p), {
    x: -0,
    yaw: -0,
    neutral: true,
    deadman: false,
  });
  p.axes = [-1, -1];
  p.buttons[4] = { pressed: true, value: 1 };
  assert.deepEqual(gamepadReading(p), {
    x: 1,
    yaw: 1,
    neutral: false,
    deadman: true,
  });
  p.axes = [0.1, -0.15];
  assert.equal(gamepadReading(p).neutral, true);
  p.axes = [0.575, 0];
  assert.ok(Math.abs(gamepadReading(p).yaw + 0.5) < 1e-10);
});
test("invalid, disconnected and nonstandard gamepad samples cannot drive", () => {
  assert.equal(gamepadReading(null), null);
  for (const mutation of [
    (p) => (p.connected = false),
    (p) => (p.mapping = ""),
    (p) => (p.axes = [0]),
    (p) => (p.axes = [NaN, 0]),
    (p) => (p.axes = [Infinity, 0]),
    (p) => (p.axes = [1.01, 0]),
    (p) => (p.buttons = []),
    (p) => (p.buttons[4].value = NaN),
    (p) => (p.buttons[4].value = 2),
  ]) {
    const p = pad();
    mutation(p);
    assert.equal(gamepadReading(p), null);
  }
});

test("rolling profile shapes forward-only keys and controller input without pretending to pivot", async () => {
  const { keyboardVelocity, constrainManualVelocity } =
    await import("../src/lib/manual-input.ts");
  const l = {
    maxLinearXMps: 0.1,
    maxAngularZRadps: 0.3,
    forwardOnly: true,
    minTurnRadiusM: 0.86,
  };
  assert.equal(keyboardVelocity(l, new Set(["a"])).yaw, 0);
  assert.equal(keyboardVelocity(l, new Set(["s"])).x, 0);
  const v = keyboardVelocity(l, new Set(["w", "a"]));
  assert.equal(v.x, 0.1);
  assert.ok(Math.abs(v.yaw - 0.1 / 0.86) < 1e-10);
  assert.equal(constrainManualVelocity(l, { x: -1, yaw: 0.3 }).x, 0);
  assert.equal(constrainManualVelocity(l, { x: -1, yaw: 0.3 }).yaw, 0);
});

for (const forwardOnly of [true, false]) {
  test(`keyboard forward/reverse, arrows, opposing keys and steering (forwardOnly=${forwardOnly})`, () => {
    const limits = { maxLinearXMps: 1, maxAngularZRadps: 0.5, forwardOnly };
    const velocity = (...keys) => keyboardVelocity(limits, new Set(keys));
    assert.equal(velocity("w").x, 0.25);
    assert.equal(velocity("ArrowUp").x, 0.25);
    assert.equal(velocity("s").x, forwardOnly ? 0 : -0.25);
    assert.equal(velocity("ArrowDown").x, forwardOnly ? 0 : -0.25);
    assert.equal(velocity("w", "s").x, 0);
    assert.equal(velocity("ArrowUp", "ArrowDown").x, 0);
    assert.equal(velocity("w", "ArrowDown").x, 0);
    assert.equal(velocity("w", "ArrowUp", "s").x, 0);
    assert.equal(velocity("s", "a").yaw, 0.3);
    assert.equal(velocity("ArrowDown", "ArrowLeft").yaw, 0.3);
    assert.equal(velocity("s", "d").yaw, -0.3);
    assert.equal(velocity("ArrowDown", "ArrowRight").yaw, -0.3);
    assert.equal(velocity("s", "a", "d").yaw, 0);
  });
  test(`gamepad Y mapping and reverse clamp (forwardOnly=${forwardOnly})`, () => {
    const limits = {
      maxLinearXMps: 0.1,
      maxAngularZRadps: 0.3,
      forwardOnly,
      minTurnRadiusM: 0.86,
    };
    const p = pad();
    p.buttons[4] = { pressed: true, value: 1 };
    for (const y of [-1, 1]) {
      p.axes = [-1, y];
      const sample = gamepadReading(p, !forwardOnly);
      const v = constrainManualVelocity(limits, {
        x: sample.x * 0.25,
        yaw: sample.yaw * 0.3,
      });
      assert.equal(v.x, forwardOnly ? (y < 0 ? 0.1 : 0) : y * 0.1);
      assert.ok(Math.abs(v.yaw - Math.abs(v.x) / 0.86) < 1e-10);
    }
  });
}
