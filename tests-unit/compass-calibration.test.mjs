import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": new URL("../src", import.meta.url).pathname },
});
const { foldCalibration, calStarted } = await jiti.import(
  "@/lib/compass-calibration",
);
const ev = (eventId, code, message = "", attributes = {}) => ({
  eventId,
  code,
  message,
  attributes,
});

test("progress rises monotonically, the hint skips handled lines, done finishes", () => {
  const seen = new Set();
  let s = foldCalibration(
    calStarted,
    [
      ev("3", "calibration.progress", "progress 40", { percent: "40" }),
      ev("2", "autopilot.statustext", "[cal] rotate: Z up"),
      ev("1", "autopilot.statustext", "[cal] progress 40"),
    ],
    seen,
  );
  assert.equal(s.percent, 40);
  assert.equal(s.hint, "rotate: Z up");
  s = foldCalibration(
    s,
    [
      ev("5", "calibration.done", "mag calibration done"),
      ev("4", "calibration.progress", "progress 20", { percent: "20" }),
      ...[ev("3", "calibration.progress", "x", { percent: "40" })],
    ],
    seen,
  );
  assert.equal(s.phase, "done");
  assert.equal(s.percent, 100);
});

test("failed keeps its message and a finished run is never reopened or re-folded", () => {
  const seen = new Set(["old"]);
  let s = foldCalibration(
    calStarted,
    [
      ev("old", "calibration.done"),
      ev("f", "calibration.failed", "calibration failed: no data"),
    ],
    seen,
  );
  assert.equal(s.phase, "failed");
  assert.equal(s.message, "calibration failed: no data");
  s = foldCalibration(
    s,
    [ev("g", "calibration.progress", "", { percent: "90" })],
    seen,
  );
  assert.equal(s.phase, "failed");
  assert.equal(s.percent, 0);
});
