import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNavSource, navSourceLabel } from "../src/lib/nav-source.ts";

const health = (message) => ({ adapters: [{ name: "nav_source", message }] });
test("navigation source parses only the nav_source line", () => {
  for (const state of ["gps", "slam", "unknown", "switching to gps", "switching to slam", "failed: readback timeout"])
    assert.equal(parseNavSource(health(state)), state);
  for (const state of ["GPS", "slam extra", "switching to other", "failed: ", ""])
    assert.equal(parseNavSource(health(state)), "unknown");
  for (const h of [undefined, null, { adapters: [] }, { adapters: [{ name: "other", message: "gps" }] }])
    assert.equal(parseNavSource(h), undefined);
  assert.equal(navSourceLabel("gps"), "GPS");
  assert.equal(navSourceLabel("slam"), "SLAM");
  assert.equal(navSourceLabel("switching to slam"), "switching to slam");
});
