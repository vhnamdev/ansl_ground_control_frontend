import { test } from "node:test";
import assert from "node:assert/strict";
import { filterRobots } from "../src/lib/robot-filter.ts";

const R = [
  { id: "ugv-201", name: "a", type: "UGV", status: "offline" },
  { id: "ugv-202", name: "b", type: "UGV", status: "online" },
  { id: "uav-1", name: "c", type: "UAV", status: "stale" },
];
const all = { query: "", type: "all", status: "all" };
const ids = (f) => filterRobots(R, { ...all, ...f }).map((r) => r.id);

test("empty filter returns all, online then stale then offline", () => {
  assert.deepEqual(ids({}), ["ugv-202", "uav-1", "ugv-201"]);
});
test("query matches id or name, trimmed, case-insensitive", () => {
  assert.deepEqual(ids({ query: "202" }), ["ugv-202"]);
  assert.deepEqual(ids({ query: "  UAV-1 " }), ["uav-1"]);
  assert.deepEqual(ids({ query: "a" }), ["uav-1", "ugv-201"]);
});
test("type and status filters", () => {
  assert.deepEqual(ids({ type: "UAV" }), ["uav-1"]);
  assert.deepEqual(ids({ status: "online" }), ["ugv-202"]);
});
