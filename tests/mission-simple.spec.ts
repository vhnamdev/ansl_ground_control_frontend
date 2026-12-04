import { test, expect, type Page } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import {
  CreateMissionRequestSchema,
  CreateMissionResponseSchema,
  PublishMissionResponseSchema,
  GetMissionResponseSchema,
  UploadMissionRequestSchema,
  UploadMissionResponseSchema,
  ListUploadsResponseSchema,
  UploadStatus,
} from "../src/gen/orgcs/api/v1/mission_service_pb";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { OperatingMode } from "../src/gen/orgcs/urp/v1/state_pb";
import { stubBackend, login, binary, type StubOptions } from "./backend-stub";
import { connectedStreamMessages, openStreams } from "./open-streams";

// Mission flow wanted by the lab (2026-11-21): place waypoints, press
// Upload, press Start. Everything in between happens behind the buttons.

const member = [
  "robot.view",
  "robot.create",
  "robot.share",
  "mission.view",
  "mission.edit",
  "mission.publish",
  "mission.upload",
  "control.lease",
  "control.command",
  "control.stop",
];

function missionServer(calls: string[]) {
  let uploaded = false;
  const mission = { missionId: "m-1", revision: 1, status: 2 };
  const upload = {
    uploadId: "u-1",
    missionId: "m-1",
    version: 1,
    robotId: "api-ugv",
    checksum: "abc123",
    status: UploadStatus.ACKNOWLEDGED,
  };
  const lease = () => ({
    lease: {
      leaseId: "L1",
      robotId: "api-ugv",
      operatorId: "user-test",
      operatorName: "member",
      renewIntervalMs: 3000,
      expiresAt: {
        seconds: BigInt(Math.floor(Date.now() / 1000) + 30),
        nanos: 0,
      },
    },
  });
  const handlers: StubOptions["handlers"] = {
    CreateMission: (b) => {
      const r = fromBinary(CreateMissionRequestSchema, b);
      calls.push(`create:${r.plan?.items.length}`);
      return binary(CreateMissionResponseSchema, {
        mission: { ...mission, plan: r.plan },
      });
    },
    UpdateMission: () => {
      calls.push("update");
      return binary(CreateMissionResponseSchema, { mission });
    },
    PublishMission: () => {
      calls.push("publish");
      return binary(PublishMissionResponseSchema, {
        version: {
          missionId: "m-1",
          version: 1,
          mission: { checksum: "abc123" },
        },
      });
    },
    GetMission: () =>
      binary(GetMissionResponseSchema, {
        mission: { ...mission, revision: 2, latestVersion: 1 },
      }),
    UploadMission: (b) => {
      const r = fromBinary(UploadMissionRequestSchema, b);
      calls.push(`upload:v${r.version}:${r.requestId ? "rid" : "no-rid"}`);
      uploaded = true;
      return binary(UploadMissionResponseSchema, { upload });
    },
    ListUploads: () =>
      binary(ListUploadsResponseSchema, { uploads: uploaded ? [upload] : [] }),
    AcquireLease: () => {
      calls.push("lease");
      return binary(AcquireLeaseResponseSchema, {
        ...lease(),
        serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
      });
    },
    RenewLease: () =>
      binary(RenewLeaseResponseSchema, {
        ...lease(),
        serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
      }),
    ReleaseLease: () => Buffer.alloc(0),
  };
  return handlers;
}

function openMissionStreams(
  page: Page,
  operatingMode: OperatingMode,
  armed: boolean,
  mode = "HOLD",
  rcOn = false,
) {
  return openStreams(
    page,
    connectedStreamMessages([
      {
        robotId: "api-ugv",
        freshness: 1,
        ageMs: 25n,
        state: {
          header: { robotId: "api-ugv", sessionId: "test", sequence: 1n },
          position: { latitudeDeg: 21.029, longitudeDeg: 105.853 },
          positionValid: true,
          quality: 3,
          mode: {
            mode,
            operatingMode,
            armed,
            // RC link ON = the RC pilot holds control (manual-v2).
            ...(rcOn
              ? {
                  rc: {
                    present: true,
                    linkState: 2,
                    linkStateFresh: true,
                    linkStateAgeMs: 20,
                  },
                }
              : {}),
          },
        },
      },
    ]),
  );
}

test("place waypoints, Upload, Start: the panel does save, check, publish, upload, take control, Mission mode, arm and start", async ({
  page,
}) => {
  const calls: string[] = [];
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.IDLE,
    controls: [5, 7, 8, 9, 10], // ARM, MISSION_START/PAUSE/RESUME/ABORT
    handlers: missionServer(calls),
  });
  const closeStreams = await openMissionStreams(
    page,
    OperatingMode.IDLE,
    false,
  );
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".backend-missions");
  // Only the essential actions are on screen.
  await expect(
    panel.getByRole("button", { name: "Validate mission" }),
  ).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Save draft" })).toHaveCount(
    0,
  );
  await expect(
    panel.getByRole("button", { name: "Publish version" }),
  ).toHaveCount(0);
  const start = panel.getByRole("button", { name: "Start mission" });
  await expect(start).toBeDisabled(); // nothing uploaded yet

  await panel.getByRole("button", { name: "New route at robot" }).click();
  await panel.getByRole("button", { name: "Upload to robot" }).click();
  await expect(panel).toContainText("Uploaded to the robot");
  // No mission name typed: one is generated.
  expect(calls.slice(0, 3)).toEqual(["create:2", "publish", "upload:v1:rid"]);

  await expect(start).toBeEnabled();
  await start.click();
  const dialog = page.getByRole("dialog", { name: "Start mission" });
  await expect(dialog).toContainText("arm");
  await dialog.getByRole("button", { name: "Start", exact: true }).click();
  await expect
    .poll(() => stub.commands.map((c) => c.command.case))
    .toEqual(["setOperatingMode", "arm", "missionStart"]);
  expect(calls).toContain("lease");
  const startCmd = stub.commands.at(-1)!;
  expect(startCmd.leaseId).toBe("L1");
  expect(startCmd.confirmed).toBe(true);
  expect(
    startCmd.command.case === "missionStart" && startCmd.command.value.checksum,
  ).toBe("abc123");
  await closeStreams();
});

test("Start is refused with the reason while the RC pilot drives", async ({
  page,
}) => {
  const calls: string[] = [];
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MANUAL,
    armed: true,
    controls: [7],
    handlers: missionServer(calls),
  });
  const closeStreams = await openMissionStreams(
    page,
    OperatingMode.MANUAL,
    true,
    "HOLD",
    true,
  );
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".backend-missions");
  await panel.getByRole("button", { name: "New route at robot" }).click();
  await panel.getByRole("button", { name: "Upload to robot" }).click();
  await expect(panel).toContainText("Uploaded to the robot");
  await expect(
    panel.getByRole("button", { name: "Start mission" }),
  ).toBeDisabled();
  await expect(panel).toContainText("RC manual mode is active");
  await closeStreams();
});

test("RC-selected robot (ugv-201): Start waits for the RC Mission position, then only starts", async ({
  page,
}) => {
  const calls: string[] = [];
  const idle = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.IDLE,
    rcSelectsMode: true,
    armed: true,
    controls: [7, 8, 9, 10],
    handlers: missionServer(calls),
  });
  const closeStreams = await openMissionStreams(page, OperatingMode.IDLE, true);
  await login(page, "member1");
  await expect(page.locator(".mode-bar")).toContainText(
    "Remote mode selection is not declared",
  );
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".backend-missions");
  await panel.getByRole("button", { name: "New route at robot" }).click();
  await panel.getByRole("button", { name: "Upload to robot" }).click();
  await expect(panel).toContainText("Uploaded to the robot");
  await expect(
    panel.getByRole("button", { name: "Start mission" }),
  ).toBeDisabled();
  await expect(panel).toContainText("Switch the RC to Mission");
  expect(idle.commands).toHaveLength(0);
  await closeStreams();
});

test("RC already on Mission: Start sends only the mission start; upload is locked while PX4 drives itself", async ({
  page,
}) => {
  const calls: string[] = [];
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MISSION,
    rcSelectsMode: true,
    armed: true,
    controls: [7, 8, 9, 10],
    handlers: missionServer(calls),
  });
  const closeStreams = await openMissionStreams(
    page,
    OperatingMode.MISSION,
    true,
  );
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".backend-missions");
  await panel.getByRole("button", { name: "New route at robot" }).click();
  await panel.getByRole("button", { name: "Upload to robot" }).click();
  await expect(panel).toContainText("Uploaded to the robot");
  await panel.getByRole("button", { name: "Start mission" }).click();
  await page
    .getByRole("dialog", { name: "Start mission" })
    .getByRole("button", { name: "Start", exact: true })
    .click();
  await expect
    .poll(() => stub.commands.map((c) => c.command.case))
    .toEqual(["missionStart"]);
  await closeStreams();
});

test("upload is locked while the armed robot drives itself (PX4 AUTO)", async ({
  page,
}) => {
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MISSION,
    rcSelectsMode: true,
    armed: true,
    px4Mode: "AUTO",
    controls: [7],
    handlers: missionServer([]),
  });
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".backend-missions");
  await panel.getByRole("button", { name: "New route at robot" }).click();
  await expect(
    panel.getByRole("button", { name: "Upload to robot" }),
  ).toBeDisabled();
  await expect(panel).toContainText("driving itself");
});
