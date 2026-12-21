import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRobotChecks, checksBlock } from "../src/lib/robot-checks.ts";

const h = (message) => ({ adapters: [{ name: "agent", message: "x" }, ...(message === undefined ? [] : [{ name: "robot_checks", message }])] });

test("robot checks parse and preflight block", () => {
  assert.equal(parseRobotChecks(h(undefined)).state, "absent");
  assert.equal(parseRobotChecks(h("stale")).state, "stale");
  const ok = parseRobotChecks(h("lidar=ok:eno1 up;ca_link=ok:OPEN pf_rx=10"));
  assert.equal(ok.state, "ok");
  const bad = parseRobotChecks(h("lidar=fail:enp88s0 down;ca_link=fail:FTDI not on USB (check cable/wires)"));
  assert.equal(bad.state, "fail");
  assert.equal(bad.items[1].msg, "FTDI not on USB (check cable/wires)");
  const block = checksBlock(["ugv-201", "ugv-202", "sim-1"], {
    "ugv-201": { health: h("lidar=fail:enp88s0 down;ca_link=ok:OPEN") },
    "ugv-202": { health: h("stale") },
    "sim-1": { health: h(undefined) },
  });
  assert.match(block, /ugv-201: LiDAR link — enp88s0 down/);
  assert.match(block, /ugv-202: self-check not reporting/);
  assert.doesNotMatch(block, /sim-1/);
  assert.equal(checksBlock(["ugv-201"], { "ugv-201": { health: h("lidar=ok:up") } }), undefined);
  const warn = parseRobotChecks(h("lidar=ok:up;steering=warn:robot circled a full turn in AUTO"));
  assert.equal(warn.state, "ok");
  assert.equal(warn.items[1].warn, true);
  assert.equal(checksBlock(["ugv-202"], { "ugv-202": { health: h("lidar=ok:up;steering=warn:circled") } }), undefined);
});
