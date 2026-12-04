// routeOf: A* waypoints from a go_to proposal's args.
import { test } from "node:test";
import assert from "node:assert/strict";

const { routeOf } = await import("../src/lib/backend/team-route.ts");

test("valid pairs pass, anything malformed gives no route", () => {
  assert.deepEqual(
    routeOf({
      path: [
        [21, 105],
        [21.1, 105.1],
      ],
    }),
    [
      [21, 105],
      [21.1, 105.1],
    ],
  );
  assert.deepEqual(routeOf({}), []);
  assert.deepEqual(routeOf({ path: [[21, "x"]] }), []);
  assert.deepEqual(routeOf({ path: [{ lat: 1, lon: 2 }] }), []);
});
