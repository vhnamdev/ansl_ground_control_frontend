import { test, expect } from "@playwright/test";
import { create } from "@bufbuild/protobuf";
import {
  Freshness,
  StateSnapshotSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { RobotSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import {
  ageSnapshots,
  putRobot,
  putSnapshot,
  useBackend,
} from "../src/lib/backend/store";

const snap = (robotId: string, seq: number, lat = 1) =>
  create(StateSnapshotSchema, {
    robotId,
    freshness: Freshness.FRESH,
    state: {
      header: { sessionId: "s", sequence: BigInt(seq) },
      position: { latitudeDeg: lat, longitudeDeg: 2 },
      positionValid: true,
    },
  });

test("freshness tick writes no state when nothing changed; projection keeps unchanged robots", () => {
  putRobot(create(RobotSchema, { robotId: "a" }));
  putRobot(create(RobotSchema, { robotId: "b" }));
  putSnapshot(snap("a", 1));
  putSnapshot(snap("b", 1));
  let writes = 0;
  const off = useBackend.subscribe(() => writes++);
  const now = performance.now();
  ageSnapshots(now + 100);
  expect(writes).toBe(0);

  const [a0, b0] = useBackend.getState().robots;
  putSnapshot(snap("a", 2, 5));
  const [a1, b1] = useBackend.getState().robots;
  expect(b1).toBe(b0);
  expect(a1).not.toBe(a0);
  expect(a1.position).toEqual([2, 5]);

  writes = 0;
  ageSnapshots(now + 3000);
  expect(writes).toBeGreaterThan(0);
  const r = useBackend.getState().robots;
  expect(r.map((x) => x.freshness)).toEqual(["STALE", "STALE"]);
  writes = 0;
  ageSnapshots(now + 3100);
  expect(writes).toBe(0);
  off();
});
