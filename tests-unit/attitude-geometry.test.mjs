import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compassRotation,
  horizonTransform,
  normalizeHeading,
  staleCaption,
  PITCH_LIMIT_DEG,
  PITCH_PX_PER_DEG,
} from "../src/lib/attitude-geometry.ts";

test("roll rotates the horizon opposite, pitch offsets it", () => {
  assert.deepEqual(horizonTransform(10, 5), {
    rotateDeg: -10,
    offsetPx: 5 * PITCH_PX_PER_DEG,
  });
  assert.equal(horizonTransform(0, 0).offsetPx, 0);
});

test("pitch is clamped", () => {
  assert.equal(
    horizonTransform(0, 90).offsetPx,
    PITCH_LIMIT_DEG * PITCH_PX_PER_DEG,
  );
  assert.equal(
    horizonTransform(0, -90).offsetPx,
    -PITCH_LIMIT_DEG * PITCH_PX_PER_DEG,
  );
});

test("unknown attitude is null, never zero", () => {
  assert.equal(horizonTransform(undefined, 0), null);
  assert.equal(horizonTransform(0, NaN), null);
});

test("heading normalizes and rotates the rose", () => {
  assert.equal(normalizeHeading(-90), 270);
  assert.equal(normalizeHeading(720), 0);
  assert.equal(normalizeHeading(undefined), null);
  assert.equal(compassRotation(90), -90);
  assert.equal(compassRotation(NaN), null);
});

test("stale caption", () => {
  assert.equal(staleCaption(false, 45, true), null);
  assert.deepEqual(staleCaption(true, 44.6, true), {
    key: "stale",
    heading: 45,
  });
  assert.deepEqual(staleCaption(true, null, true), {
    key: "stale attitude",
    heading: null,
  });
  assert.equal(staleCaption(true, null, false), null);
});
