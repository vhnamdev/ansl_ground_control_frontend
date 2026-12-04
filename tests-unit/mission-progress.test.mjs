#!/usr/bin/env node
/**
 * Unit tests for Mission Progress calculation utility.
 * Run with: node --experimental-strip-types --test tests-unit/mission-progress.test.mjs
 */

import assert from "node:assert/strict";
import { test } from "node:test";

// Import production utility
import { calculateProgressPercent } from "../src/lib/mission-progress.ts";

test("Mission Progress Calculation - IDLE/UPLOADED cases", () => {
  assert.strictEqual(
    calculateProgressPercent("idle", 5, 0),
    0,
    "IDLE should return 0%",
  );
  assert.strictEqual(
    calculateProgressPercent("uploaded", 5, 0),
    0,
    "UPLOADED should return 0%",
  );
});

test("Mission Progress Calculation - ACTIVE cases", () => {
  assert.strictEqual(
    calculateProgressPercent("active", 5, 0),
    0,
    "ACTIVE 0/5 should return 0%",
  );
  assert.strictEqual(
    calculateProgressPercent("active", 5, 1),
    20,
    "ACTIVE 1/5 should return 20%",
  );
  assert.strictEqual(
    calculateProgressPercent("active", 5, 3),
    60,
    "ACTIVE 3/5 should return 60%",
  );
  assert.strictEqual(
    calculateProgressPercent("active", 5, 4),
    80,
    "ACTIVE 4/5 should return 80%",
  );
});

test("Mission Progress Calculation - COMPLETED cases", () => {
  assert.strictEqual(
    calculateProgressPercent("completed", 5, 5),
    100,
    "COMPLETED 5/5 should return 100%",
  );
  assert.strictEqual(
    calculateProgressPercent("completed", 5, 4),
    100,
    "COMPLETED 4/5 should return 100%",
  );
});

test("Mission Progress Calculation - PAUSED/ABORTED/FAILED cases", () => {
  assert.strictEqual(
    calculateProgressPercent("paused", 5, 2),
    40,
    "PAUSED 2/5 should return 40%",
  );
  assert.strictEqual(
    calculateProgressPercent("aborted", 5, 3),
    60,
    "ABORTED 3/5 should return 60%",
  );
  assert.strictEqual(
    calculateProgressPercent("failed", 5, 4),
    80,
    "FAILED 4/5 should return 80%",
  );
});

test("Mission Progress Calculation - Edge cases", () => {
  assert.strictEqual(
    calculateProgressPercent("active", 0, 0),
    0,
    "totalItems=0 should return 0%",
  );
  assert.strictEqual(
    calculateProgressPercent("active", 5, -1),
    0,
    "currentIndex=-1 should return 0%",
  );
  assert.strictEqual(
    calculateProgressPercent("active", 5, 10),
    99.9,
    "currentIndex=10 with totalItems=5 should clamp to 99.9%",
  );
  assert.strictEqual(
    calculateProgressPercent("active", 1000, 999),
    99.9,
    "currentIndex=999 with totalItems=1000 should clamp to 99.9%",
  );
});

test("Mission Progress Display Rounding - Math.floor(99.9) = 99", () => {
  const percent = calculateProgressPercent("active", 1000, 999);
  const display = Math.floor(percent);
  assert.strictEqual(display, 99, "99.9% should display as 99%");
});

test("Mission Progress Display Rounding - Additional cases", () => {
  assert.strictEqual(Math.floor(0), 0, "0% should display as 0%");
  assert.strictEqual(Math.floor(20), 20, "20% should display as 20%");
  assert.strictEqual(Math.floor(60), 60, "60% should display as 60%");
  assert.strictEqual(Math.floor(80), 80, "80% should display as 80%");
  assert.strictEqual(Math.floor(100), 100, "100% should display as 100%");
  assert.strictEqual(Math.floor(99.5), 99, "99.5% should display as 99%");
  assert.strictEqual(Math.floor(99.9), 99, "99.9% should display as 99%");
});
