import assert from "node:assert/strict";
import { test } from "node:test";
import { glyphRotation } from "../src/lib/vehicle-heading.ts";

test("glyph rotation follows heading relative to map bearing", () => {
  assert.equal(glyphRotation(90, 0), 90);
  assert.equal(glyphRotation(90, 90), 0);
  assert.equal(glyphRotation(10, 30), 340);
  assert.equal(glyphRotation(350, -12), 2);
});
test("unknown heading is unrotated", () => {
  assert.equal(glyphRotation(0, 45, false), 0);
  assert.equal(glyphRotation(NaN, 45), 0);
});

import { chooseGoal } from "../src/lib/vehicle-heading.ts";
const item = { pos: [1, 2] };
test("chooseGoal: mission item by run state, return-home, swarm slot, none", () => {
  assert.deepEqual(chooseGoal({ run: "active", item }), {
    pos: [1, 2],
    source: "mission",
  });
  assert.deepEqual(
    chooseGoal({ run: "active", planning: true, item })?.source,
    "mission",
  );
  assert.equal(chooseGoal({ run: "uploaded", item })?.source, "mission");
  assert.equal(chooseGoal({ run: "idle", item })?.source, "mission");
  assert.equal(
    chooseGoal({ run: "uploaded", planning: true, item }),
    undefined,
  );
  assert.equal(chooseGoal({ run: "other", item }), undefined);
  assert.deepEqual(
    chooseGoal({ run: "active", item: { returnHome: true }, home: [5, 6] })
      ?.pos,
    [5, 6],
  );
  assert.equal(
    chooseGoal({ run: "active", item: { returnHome: true } }),
    undefined,
  );
  assert.equal(chooseGoal({}), undefined);
  assert.deepEqual(chooseGoal({ swarmSlot: [7, 8] }), {
    pos: [7, 8],
    source: "swarm",
  });
  assert.equal(
    chooseGoal({ run: "active", item, swarmSlot: [7, 8] })?.source,
    "mission",
  );
});
