import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFrameStatus, sharedFrame } from "../src/lib/frame-alignment.ts";

const health = (message, healthy = true) => ({
  adapters: [
    { name: "lidar", message: "own", healthy: true },
    { name: "frame_alignment", message, healthy },
  ],
});

test("frame status reads the frame_alignment adapter", () => {
  assert.deepEqual(parseFrameStatus(health("own")), { state: "own" });
  assert.deepEqual(parseFrameStatus(health("aligned ref=ugv-1 session=12")), {
    state: "aligned",
    ref: "ugv-1",
    session: 12,
  });
  assert.deepEqual(
    parseFrameStatus(health("stale ref=ugv-1 session=12 current=13", false)),
    { state: "stale", ref: "ugv-1", session: 12, current: 13 },
  );
});

test("missing or malformed frame status is unknown", () => {
  for (const h of [
    undefined,
    null,
    { adapters: [] },
    {
      adapters: [{ name: "lidar", message: "aligned ref=ugv-1 session=1" }],
    },
  ])
    assert.deepEqual(parseFrameStatus(h), { state: "unknown" });
  for (const message of [
    "",
    "own extra",
    "aligned ref= session=1",
    "aligned ref=a session=-1",
    "aligned ref=a session=1.5",
    "aligned ref=a session=1 current=2",
    "stale ref=a session=1",
    "stale ref=a session=1 current=no",
    "aligned ref=a session=9007199254740992",
  ])
    assert.deepEqual(parseFrameStatus(health(message)), { state: "unknown" });
});

test("a shared frame requires every robot aligned to the same reference", () => {
  const a = parseFrameStatus(health("aligned ref=ugv-1 session=1"));
  const b = parseFrameStatus(health("aligned ref=ugv-1 session=7"));
  assert.equal(sharedFrame([a, b]), true);
  assert.equal(sharedFrame([a]), true);
  assert.equal(sharedFrame([]), false);
  for (const other of [
    parseFrameStatus(health("aligned ref=ugv-2 session=1")),
    parseFrameStatus(health("own")),
    parseFrameStatus(health("stale ref=ugv-1 session=1 current=2", false)),
    parseFrameStatus(undefined),
  ])
    assert.equal(sharedFrame([a, other]), false);
});
