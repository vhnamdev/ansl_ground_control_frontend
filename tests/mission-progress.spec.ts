import { test, expect } from "@playwright/test";
import { binary, login, stubBackend } from "./backend-stub";
import { MissionRunState } from "../src/gen/orgcs/urp/v1/mission_pb";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
  WatchControlResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { openStreams } from "./open-streams";

test("progress follows each robot and preserves FAILED/ABORTED without false completion", async ({
  page,
}) => {
  const mission = {
    missionId: "robot-mission",
    version: 2,
    state: MissionRunState.ACTIVE,
    currentIndex: 2,
    totalItems: 5,
  };
  await stubBackend(page, ["robot.view", "mission.view"], {
    mission,
    extraRobots: [
      { robotId: "other", displayName: "OTHER ROBOT", lat: 21, lng: 105 },
    ],
  });
  await login(page);
  const card = page.getByRole("region", {
    name: "Robot mission progress",
    exact: true,
  });
  await expect(card).toContainText("robot-mission");
  await expect(card.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "40",
  );
  for (const [state, label] of [
    [MissionRunState.FAILED, "Failed"],
    [MissionRunState.ABORTED, "Aborted"],
    [MissionRunState.COMPLETED, "Completed"],
  ] as const) {
    mission.state = state;
    await expect(card).toContainText(label);
    await expect(card.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      state === MissionRunState.COMPLETED ? "100" : "40",
    );
  }
  await page
    .getByRole("button", { name: "Select OTHER ROBOT", exact: true })
    .click();
  await expect(card).toHaveCount(0);
  await page
    .getByRole("button", { name: "Select API ROBOT", exact: true })
    .click();
  await expect(card).toContainText("Completed");
});

test("mission commands require lease and confirmation, reflect acknowledgements, and wait for robot telemetry", async ({
  page,
}) => {
  let leased = false;
  const mission = {
    missionId: "active-mission",
    version: 1,
    state: MissionRunState.ACTIVE,
    currentIndex: 2,
    totalItems: 5,
  };
  const lease = {
    leaseId: "mission-lease",
    robotId: "api-ugv",
    operatorId: "user-test",
    renewIntervalMs: 3000,
  };
  const robot = {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: 2,
    ownerSubject: "user-test",
    capabilities: {
      controls: [{ kind: 8 }, { kind: 9 }, { kind: 10 }],
      missions: { supported: true, itemKinds: [1] },
    },
  };
  const snapshot = {
    robotId: "api-ugv",
    freshness: 1,
    ageMs: 0n,
    state: {
      mission,
      mode: { mode: "AUTO", operatingMode: 3, armed: true },
      positionValid: true,
      position: { latitudeDeg: 21, longitudeDeg: 105 },
    },
  };
  const stub = await stubBackend(
    page,
    [
      "robot.view",
      "robot.create",
      "mission.view",
      "control.command",
      "control.lease",
    ],
    {
      ownerSubject: "user-test",
      mission,
      controls: [8, 9, 10],
      handlers: {
        AcquireLease: () => {
          leased = true;
          return binary(AcquireLeaseResponseSchema, {
            lease,
            serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
          });
        },
        RenewLease: () =>
          binary(RenewLeaseResponseSchema, {
            lease,
            serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
          }),
        ReleaseLease: () => {
          leased = false;
          return Buffer.alloc(0);
        },
      },
    },
  );
  const closeStreams = await openStreams(page, () => ({
    WatchFleet: binary(WatchFleetResponseSchema, {
      event: { case: "upsert", value: robot },
    }),
    WatchTelemetry: binary(WatchTelemetryResponseSchema, {
      update: { case: "state", value: snapshot },
    }),
    WatchControl: binary(WatchControlResponseSchema, {
      event: {
        case: "lease",
        value: { robotId: "api-ugv", lease: leased ? lease : undefined },
      },
    }),
  }));
  try {
    await login(page, "member1");
    await expect(
      page.getByRole("button", { name: "Pause mission", exact: true }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "Acquire control", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Pause mission", exact: true })
      .click();
    expect(stub.commands).toHaveLength(0);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
    await expect.poll(() => stub.commands.length).toBe(1);
    expect(stub.commands[0]).toMatchObject({
      robotId: "api-ugv",
      leaseId: "mission-lease",
      confirmed: true,
      command: { case: "missionPause" },
    });
    expect(stub.commands[0].requestId).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    await expect(
      page.getByRole("region", { name: "Robot mission progress", exact: true }),
    ).toContainText("Running");
    mission.state = MissionRunState.PAUSED;
    const resume = page.getByRole("button", {
      name: "Resume mission",
      exact: true,
    });
    await expect(resume).toBeEnabled();
    await resume.click();
    leased = false; // Losing control while the confirmation dialog is open must block dispatch.
    await expect(
      page
        .getByRole("dialog")
        .getByRole("button", { name: "Confirm", exact: true }),
    ).toBeDisabled();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    expect(stub.commands).toHaveLength(1);
  } finally {
    await page.close();
    await closeStreams();
  }
});
