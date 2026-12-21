import { test, expect } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import {
  CreateMissionRequestSchema,
  CreateMissionResponseSchema,
  GetMissionRequestSchema,
  GetMissionResponseSchema,
  ListUploadsRequestSchema,
  ListUploadsResponseSchema,
  PublishMissionRequestSchema,
  PublishMissionResponseSchema,
  UploadMissionRequestSchema,
  UploadMissionResponseSchema,
  UploadStatus,
} from "../src/gen/orgcs/api/v1/mission_service_pb";
import {
  AcquireLeaseRequestSchema,
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
  CommandStatus,
  IssueCommandRequestSchema,
  IssueCommandResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { OperatingMode } from "../src/gen/orgcs/urp/v1/state_pb";
import { MissionRunState } from "../src/gen/orgcs/urp/v1/mission_pb";
import { GetLatestStatesResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { binary, login, stubBackend, type StubOptions } from "./backend-stub";
import { connectedStreamMessages, openStreams } from "./open-streams";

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

test("two UGV drafts stay isolated and upload/start on their owning robots while both routes render", async ({
  page,
}) => {
  const plans = new Map<
    string,
    { robotId: string; name: string; itemCount: number }
  >();
  const uploads: {
    robotId: string;
    missionId: string;
    version: number;
    requestId: string;
  }[] = [];
  const uploadedByRobot = new Map<string, (typeof uploads)[number]>();
  let nextMission = 1;
  const draftStates = [
    {
      robotId: "api-ugv",
      freshness: 1,
      ageMs: 25n,
      state: {
        header: { robotId: "api-ugv", sessionId: "test", sequence: 1n },
        position: { latitudeDeg: 21.029, longitudeDeg: 105.853 },
        positionValid: true,
        quality: 3,
        mode: { mode: "HOLD", operatingMode: OperatingMode.IDLE },
      },
    },
    {
      robotId: "ugv-202",
      freshness: 1,
      ageMs: 25n,
      state: {
        header: { robotId: "ugv-202", sessionId: "test", sequence: 1n },
        position: { latitudeDeg: 21.031, longitudeDeg: 105.856 },
        positionValid: true,
        quality: 3,
        mode: { mode: "HOLD", operatingMode: OperatingMode.IDLE },
      },
    },
  ];

  const handlers: StubOptions["handlers"] = {
    // Telemetry follows the commands, as on a real robot (Manual -> arm -> Mission).
    IssueCommand: (body) => {
      const request = fromBinary(IssueCommandRequestSchema, body);
      const mode = draftStates.find((x) => x.robotId === request.robotId)!.state
        .mode as { mode: string; operatingMode: number; armed?: boolean };
      const c = request.command;
      if (c.case === "setOperatingMode") {
        mode.operatingMode = c.value.mode;
        mode.mode = c.value.mode === OperatingMode.MANUAL ? "MANUAL" : "HOLD";
      } else if (c.case === "arm") mode.armed = true;
      return undefined;
    },
    GetLatestStates: () =>
      binary(GetLatestStatesResponseSchema, {
        states: draftStates,
      }),
    CreateMission: (body) => {
      const request = fromBinary(CreateMissionRequestSchema, body);
      const missionId = `mission-${nextMission++}`;
      plans.set(missionId, {
        robotId: request.plan?.robotId ?? "",
        name: request.plan?.name ?? "",
        itemCount: request.plan?.items.length ?? 0,
      });
      return binary(CreateMissionResponseSchema, {
        mission: {
          missionId,
          revision: 1,
          status: 2,
          plan: request.plan,
          lastValidation: { valid: true },
        },
      });
    },
    PublishMission: (body) => {
      const request = fromBinary(PublishMissionRequestSchema, body);
      return binary(PublishMissionResponseSchema, {
        version: {
          missionId: request.missionId,
          version: 1,
          sourceRevision: 1,
          mission: {
            missionId: request.missionId,
            version: 1,
            checksum: `sum-${request.missionId}`,
          },
        },
      });
    },
    GetMission: (body) => {
      const request = fromBinary(GetMissionRequestSchema, body);
      return binary(GetMissionResponseSchema, {
        mission: {
          missionId: request.missionId,
          revision: 2,
          latestVersion: 1,
          status: 3,
        },
      });
    },
    UploadMission: (body) => {
      const request = fromBinary(UploadMissionRequestSchema, body);
      const upload = {
        robotId: request.robotId,
        missionId: request.missionId,
        version: request.version,
        requestId: request.requestId,
      };
      uploads.push(upload);
      uploadedByRobot.set(request.robotId, upload);
      return binary(UploadMissionResponseSchema, {
        upload: {
          uploadId: `upload-${request.robotId}`,
          ...upload,
          checksum: `sum-${request.missionId}`,
          status: UploadStatus.ACKNOWLEDGED,
        },
      });
    },
    ListUploads: (body) => {
      const request = fromBinary(ListUploadsRequestSchema, body);
      const upload = uploadedByRobot.get(request.robotId);
      return binary(ListUploadsResponseSchema, {
        uploads: upload
          ? [
              {
                uploadId: `upload-${upload.robotId}`,
                ...upload,
                checksum: `sum-${upload.missionId}`,
                status: UploadStatus.ACKNOWLEDGED,
              },
            ]
          : [],
      });
    },
    AcquireLease: (body) => {
      const request = fromBinary(AcquireLeaseRequestSchema, body);
      const leaseId = `lease-${request.robotId}`;
      return binary(AcquireLeaseResponseSchema, {
        lease: {
          leaseId,
          robotId: request.robotId,
          operatorId: "user-test",
          operatorName: "member",
          renewIntervalMs: 30_000,
        },
        serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
      });
    },
    RenewLease: () =>
      binary(RenewLeaseResponseSchema, {
        serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
      }),
    ReleaseLease: () => Buffer.alloc(0),
  };

  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.IDLE,
    controls: [5, 7, 8, 9, 10],
    extraRobots: [
      {
        robotId: "ugv-202",
        displayName: "UGV 202",
        vehicleType: 1,
        lat: 21.031,
        lng: 105.856,
        missionCapable: true,
        operatingMode: OperatingMode.IDLE,
        armed: false,
        px4Mode: "HOLD",
      },
    ],
    handlers,
  });
  let activeStreams = 0;
  let maxStreams = 0;
  let telemetryStreams = 0;
  let maxTelemetryStreams = 0;
  const closeStreams = await openStreams(
    page,
    connectedStreamMessages(draftStates),
    {
      onOpen: (method, active) => {
        activeStreams = active;
        maxStreams = Math.max(maxStreams, active);
        if (method === "WatchTelemetry") {
          telemetryStreams++;
          maxTelemetryStreams = Math.max(maxTelemetryStreams, telemetryStreams);
        }
      },
      onClose: (method, active) => {
        activeStreams = active;
        if (method === "WatchTelemetry") telemetryStreams--;
      },
    },
  );
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();

  const prepareAndRun = async (robotName: string, missionName: string) => {
    await page
      .getByRole("button", { name: `Select ${robotName}`, exact: true })
      .click();
    const panel = page.locator(".backend-missions");
    await panel
      .getByRole("textbox", { name: "Mission name" })
      .fill(missionName);
    await panel.getByRole("button", { name: "New route at robot" }).click();
    await panel.getByRole("button", { name: "Upload to robot" }).click();
    await expect(panel).toContainText("Uploaded to the robot");
    await panel.getByRole("button", { name: "Start mission" }).click();
    await page
      .getByRole("dialog", { name: "Start mission" })
      .getByRole("button", { name: "Start", exact: true })
      .click({ delay: 1100 });
    await expect(panel).toContainText("Mission started");
  };

  await prepareAndRun("API ROBOT", "Route A");
  await prepareAndRun("UGV 202", "Route B");
  await page
    .getByRole("button", { name: "Select API ROBOT", exact: true })
    .click();
  await expect(
    page.locator(".backend-missions").getByRole("textbox", {
      name: "Mission name",
    }),
  ).toHaveValue("Route A");

  expect(uploads).toHaveLength(2);
  for (const upload of uploads) {
    const plan = plans.get(upload.missionId);
    expect(upload.requestId).not.toBe("");
    expect(plan).toBeDefined();
    expect(upload.robotId).toBe(plan!.robotId);
    expect(plan!.itemCount).toBe(2);
  }
  expect(uploads.map((upload) => upload.robotId).sort()).toEqual([
    "api-ugv",
    "ugv-202",
  ]);
  const starts = stub.commands.filter(
    (command) => command.command.case === "missionStart",
  );
  expect(starts).toHaveLength(2);
  for (const start of starts) {
    const value =
      start.command.case === "missionStart" ? start.command.value : undefined;
    expect(value).toBeDefined();
    expect(start.robotId).toBe(plans.get(value!.missionId)?.robotId);
    expect(start.leaseId).toBe(`lease-${start.robotId}`);
    expect(value!.checksum).toBe(`sum-${value!.missionId}`);
  }

  await page
    .getByRole("button", { name: "Single robot", exact: true })
    .first()
    .click();
  await expect(page.locator('.map-wp[data-robot="api-ugv"]')).toHaveCount(2);
  await expect(page.locator('.map-wp[data-robot="ugv-202"]')).toHaveCount(2);
  const colors = await page
    .locator(".map-wp")
    .evaluateAll((pins) =>
      Object.fromEntries(
        pins.map((pin) => [
          (pin as HTMLElement).dataset.robot,
          (pin as HTMLElement).style.getPropertyValue("--marker"),
        ]),
      ),
    );
  expect(colors["api-ugv"]).toBeTruthy();
  expect(colors["ugv-202"]).toBeTruthy();
  expect(colors["api-ugv"]).not.toBe(colors["ugv-202"]);
  expect(maxStreams).toBeLessThanOrEqual(5);
  expect(maxTelemetryStreams).toBe(1);
  expect(activeStreams).toBeLessThanOrEqual(5);
  await closeStreams();
});

test("Stop all works as a panic stop without a fleet mission and reports a rejected STOP as failed", async ({
  page,
}) => {
  const states = [fleetState("api-ugv"), fleetState("ugv-202")]; // armed, no mission
  const stopped: string[] = [];
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MANUAL,
    armed: true,
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: [
      {
        robotId: "ugv-202",
        displayName: "UGV 202",
        missionCapable: true,
        lat: 21.031,
        lng: 105.851,
      },
    ],
    handlers: {
      IssueCommand: (body) => {
        const r = fromBinary(IssueCommandRequestSchema, body);
        if (r.command.case === "stopMotion") stopped.push(r.robotId);
        if (r.command.case === "stopMotion" && r.robotId === "ugv-202")
          return binary(IssueCommandResponseSchema, {
            command: {
              commandId: "c-rej",
              status: CommandStatus.REJECTED,
              message: "edge refused",
            },
          });
        return undefined;
      },
      GetLatestStates: () => binary(GetLatestStatesResponseSchema, { states }),
      AcquireLease: (body) => {
        const request = fromBinary(AcquireLeaseRequestSchema, body);
        return binary(AcquireLeaseResponseSchema, {
          lease: {
            leaseId: `lease-${request.robotId}`,
            robotId: request.robotId,
            operatorId: "user-test",
            renewIntervalMs: 30_000,
          },
          serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
        });
      },
      RenewLease: () => binary(RenewLeaseResponseSchema, {}),
      ReleaseLease: () => Buffer.alloc(0),
    },
  });
  const closeStreams = await openStreams(page, connectedStreamMessages(states));
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".fleet-missions").first();
  const stop = panel.getByRole("button", { name: "Stop all", exact: true });
  await expect(panel.getByText("UGV 202")).toBeVisible();
  await expect(stop).toBeEnabled();
  await stop.click();
  await expect(panel.getByText("Stopped, disarmed, MANUAL")).toHaveCount(1);
  await expect(
    panel.getByText(/Rejected: .*STOP failed for ugv-202/),
  ).toHaveCount(1);
  expect(stopped.sort()).toEqual(["api-ugv", "ugv-202"]);
  await closeStreams();
});

function fleetState(
  robotId: string,
  options: { freshness?: number; missionState?: number } = {},
) {
  return {
    robotId,
    freshness: options.freshness ?? 1,
    ageMs: 25n,
    state: {
      header: { robotId, sessionId: "fleet-test", sequence: 1n },
      position: { latitudeDeg: 21.03, longitudeDeg: 105.85 },
      positionValid: true,
      battery: { availability: 1, percent: 80 },
      quality: 3,
      mode: {
        mode: "HOLD",
        operatingMode: OperatingMode.MISSION,
        armed: true,
      },
      ...(options.missionState
        ? {
            mission: {
              missionId: `mission-${robotId}`,
              version: 1,
              checksum: `sum-${robotId}`,
              state: options.missionState,
            },
          }
        : {}),
    },
  };
}

test("fleet panel becomes READY after an upload without Refresh or telemetry request spam", async ({
  page,
}) => {
  const snapshot = fleetState("api-ugv");
  let uploaded = false;
  let uploadRequests = 0;
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    controls: [7],
    handlers: {
      GetLatestStates: () =>
        binary(GetLatestStatesResponseSchema, { states: [snapshot] }),
      ListUploads: () => {
        uploadRequests++;
        return binary(ListUploadsResponseSchema, {
          uploads: uploaded
            ? [
                {
                  uploadId: "new-upload",
                  robotId: "api-ugv",
                  missionId: "new-mission",
                  version: 2,
                  checksum: "new-sum",
                  status: UploadStatus.ACKNOWLEDGED,
                },
              ]
            : [],
        });
      },
      GetMission: () =>
        binary(GetMissionResponseSchema, {
          mission: { missionId: "new-mission", plan: { name: "New route" } },
        }),
    },
  });
  const closeStreams = await openStreams(
    page,
    connectedStreamMessages([snapshot]),
  );
  try {
    await login(page, "member1");
    await page
      .getByRole("button", { name: "Missions", exact: true })
      .first()
      .click();
    const panel = page.locator(".fleet-missions").first();
    await expect(panel).toContainText("NO MISSION");
    const beforeUpload = uploadRequests;
    // Simulate the upload acknowledgement followed by the robot's live report.
    uploaded = true;
    snapshot.state.mission = {
      missionId: "new-mission",
      version: 2,
      checksum: "new-sum",
      state: MissionRunState.UPLOADED,
    };
    await expect(panel).toContainText("READY");
    await expect(panel).toContainText("New route");
    expect(uploadRequests).toBeGreaterThan(beforeUpload);
    const afterUpload = uploadRequests;
    // Streams continue at 150 ms; position ticks must not reload uploads.
    snapshot.state.position.latitudeDeg += 0.0001;
    await page.waitForTimeout(1200);
    expect(uploadRequests).toBe(afterUpload);
  } finally {
    await closeStreams();
  }
});

test("fleet start skips COMPLETED and shows a blocked robot reason", async ({
  page,
}) => {
  const status = new Map([
    ["api-ugv", UploadStatus.ACKNOWLEDGED],
    ["ugv-202", UploadStatus.COMPLETED],
    ["ugv-203", UploadStatus.ACKNOWLEDGED],
  ]);
  const states = [
    fleetState("api-ugv"),
    fleetState("ugv-202", { missionState: 5 }),
    fleetState("ugv-203", { freshness: 2 }),
  ];
  const handlers: StubOptions["handlers"] = {
    GetLatestStates: () => binary(GetLatestStatesResponseSchema, { states }),
    ListUploads: (body) => {
      const request = fromBinary(ListUploadsRequestSchema, body);
      return binary(ListUploadsResponseSchema, {
        uploads: [
          {
            uploadId: `upload-${request.robotId}`,
            robotId: request.robotId,
            missionId: `mission-${request.robotId}`,
            version: 1,
            checksum: `sum-${request.robotId}`,
            status: status.get(request.robotId),
          },
        ],
      });
    },
    GetMission: (body) => {
      const request = fromBinary(GetMissionRequestSchema, body);
      return binary(GetMissionResponseSchema, {
        mission: {
          missionId: request.missionId,
          plan: { name: `Route ${request.missionId.replace("mission-", "")}` },
        },
      });
    },
    AcquireLease: (body) => {
      const request = fromBinary(AcquireLeaseRequestSchema, body);
      return binary(AcquireLeaseResponseSchema, {
        lease: {
          leaseId: `lease-${request.robotId}`,
          robotId: request.robotId,
          operatorId: "user-test",
          renewIntervalMs: 30_000,
        },
      });
    },
    ReleaseLease: () => Buffer.alloc(0),
  };
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MISSION,
    armed: true,
    controls: [7, 8, 9, 10],
    extraRobots: [
      {
        robotId: "ugv-202",
        displayName: "UGV 202",
        missionCapable: true,
        lat: 21.031,
        lng: 105.851,
      },
      {
        robotId: "ugv-203",
        displayName: "UGV 203",
        missionCapable: true,
        lat: 21.032,
        lng: 105.852,
      },
    ],
    handlers,
  });
  const closeStreams = await openStreams(page, connectedStreamMessages(states));
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();

  const panel = page.locator(".fleet-missions").first();
  await expect(panel).toContainText("API ROBOT");
  await expect(panel).toContainText("READY");
  await expect(panel).toContainText("UGV 202");
  await expect(panel).toContainText("COMPLETED");
  await expect(panel).toContainText("UGV 203");
  await expect(panel).toContainText("Wait for fresh robot telemetry.");
  await panel.getByRole("button", { name: "Start all ready (1)" }).click();
  const startDialog = page.getByRole("dialog", {
    name: "Start all ready missions",
  });
  await startDialog
    .getByRole("checkbox", { name: "Area clear of people" })
    .check();
  await startDialog.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await startDialog
    .getByRole("button", { name: "Start all ready", exact: true })
    .click({ delay: 1100 });
  await expect(panel).toContainText("Started");
  expect(
    stub.commands
      .filter((request) => request.command.case === "missionStart")
      .map((request) => request.robotId),
  ).toEqual(["api-ugv"]);
  await closeStreams();
});

test("fleet start prepares both robots before starting, retains both leases, and stops both", async ({
  page,
}) => {
  let releases = 0;
  const states = [fleetState("api-ugv"), fleetState("ugv-202")];
  states[0].state.mode.operatingMode = OperatingMode.IDLE;
  states[1].state.mode.operatingMode = OperatingMode.IDLE;
  states[1].state.mode.armed = false;
  const commandOrder: string[] = [];
  const preparedAtStart: boolean[] = [];
  const handlers: StubOptions["handlers"] = {
    IssueCommand: (body) => {
      const request = fromBinary(IssueCommandRequestSchema, body);
      const state = states.find(
        (snapshot) => snapshot.robotId === request.robotId,
      )!;
      const command = request.command;
      if (command.case === "setOperatingMode") {
        const mode = command.value.mode;
        commandOrder.push(`${request.robotId}:mode:${mode}`);
        // Acknowledgement precedes telemetry: the second robot prepares slowly.
        const reportMode = () => {
          state.state.mode.operatingMode = mode;
          state.state.mode.mode =
            mode === OperatingMode.MANUAL ? "MANUAL" : "HOLD";
        };
        if (request.robotId === "ugv-202") setTimeout(reportMode, 450);
        else reportMode();
      } else if (command.case === "arm") {
        commandOrder.push(`${request.robotId}:arm`);
        setTimeout(() => {
          state.state.mode.armed = true;
        }, 300);
      } else if (command.case === "stopMotion") {
        commandOrder.push(`${request.robotId}:stop`);
      } else if (command.case === "disarm") {
        commandOrder.push(`${request.robotId}:disarm`);
      } else if (command.case === "missionStart") {
        commandOrder.push(`${request.robotId}:start`);
        preparedAtStart.push(
          states.every(
            (snapshot) =>
              snapshot.state.mode.operatingMode === OperatingMode.MISSION &&
              snapshot.state.mode.armed,
          ),
        );
      }
      return undefined;
    },
    GetLatestStates: () => binary(GetLatestStatesResponseSchema, { states }),
    ListUploads: (body) => {
      const request = fromBinary(ListUploadsRequestSchema, body);
      return binary(ListUploadsResponseSchema, {
        uploads: [
          {
            uploadId: `upload-${request.robotId}`,
            robotId: request.robotId,
            missionId: `mission-${request.robotId}`,
            version: 1,
            checksum: `sum-${request.robotId}`,
            status: UploadStatus.ACKNOWLEDGED,
          },
        ],
      });
    },
    GetMission: (body) => {
      const request = fromBinary(GetMissionRequestSchema, body);
      return binary(GetMissionResponseSchema, {
        mission: {
          missionId: request.missionId,
          plan: { name: `Route ${request.missionId.replace("mission-", "")}` },
        },
      });
    },
    AcquireLease: (body) => {
      const request = fromBinary(AcquireLeaseRequestSchema, body);
      return binary(AcquireLeaseResponseSchema, {
        lease: {
          leaseId: `lease-${request.robotId}`,
          robotId: request.robotId,
          operatorId: "user-test",
          renewIntervalMs: 30_000,
        },
      });
    },
    RenewLease: () => binary(RenewLeaseResponseSchema, {}),
    ReleaseLease: () => {
      releases++;
      return Buffer.alloc(0);
    },
  };
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.IDLE,
    armed: true,
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: [
      {
        robotId: "ugv-202",
        displayName: "UGV 202",
        missionCapable: true,
        lat: 21.031,
        lng: 105.851,
      },
    ],
    handlers,
  });
  const closeStreams = await openStreams(page, connectedStreamMessages(states));
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".fleet-missions").first();
  await panel.getByRole("button", { name: "Start all ready (2)" }).click();
  const startDialog = page.getByRole("dialog", {
    name: "Start all ready missions",
  });
  await startDialog
    .getByRole("checkbox", { name: "Area clear of people" })
    .check();
  await startDialog.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await startDialog
    .getByRole("button", { name: "Start all ready", exact: true })
    .click({ delay: 1100 });
  await expect(panel.getByText("Started")).toHaveCount(2);

  const starts = stub.commands.filter(
    (request) => request.command.case === "missionStart",
  );
  expect(starts).toHaveLength(2);
  expect(preparedAtStart).toEqual([true, true]);
  const firstStart = commandOrder.findIndex((command) =>
    command.endsWith(":start"),
  );
  for (const robotId of ["api-ugv", "ugv-202"]) {
    const missionMode = commandOrder.indexOf(
      `${robotId}:mode:${OperatingMode.MISSION}`,
    );
    expect(missionMode).toBeGreaterThanOrEqual(0);
    expect(missionMode).toBeLessThan(firstStart);
  }
  expect(commandOrder).toContain("ugv-202:arm");
  expect(starts.map((request) => request.robotId).sort()).toEqual([
    "api-ugv",
    "ugv-202",
  ]);
  for (const request of starts)
    expect(request.leaseId).toBe(`lease-${request.robotId}`);

  await page
    .getByRole("button", { name: "Select UGV 202", exact: true })
    .click();
  await expect.poll(() => releases).toBe(0);
  await panel.getByRole("button", { name: "Stop all", exact: true }).click();
  await expect(panel.getByText("Stopped, disarmed, MANUAL")).toHaveCount(2);
  // Every STOP goes out first; then each ground robot is disarmed and set to MANUAL.
  const tail = commandOrder.slice(commandOrder.lastIndexOf("api-ugv:start"));
  const stops = tail.filter((c) => c.endsWith(":stop"));
  expect(stops.length).toBe(2);
  for (const robotId of ["api-ugv", "ugv-202"]) {
    const stop = tail.indexOf(`${robotId}:stop`);
    const disarm = tail.indexOf(`${robotId}:disarm`);
    const manual = tail.lastIndexOf(`${robotId}:mode:${OperatingMode.MANUAL}`);
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(disarm).toBeGreaterThan(stop);
    expect(manual).toBeGreaterThan(disarm);
  }
  expect(Math.max(...stops.map((c) => tail.indexOf(c)))).toBeLessThan(
    tail.findIndex((c) => c.endsWith(":disarm")),
  );
  expect(
    stub.commands
      .filter((request) => request.command.case === "stopMotion")
      .map((request) => request.robotId)
      .sort(),
  ).toEqual(["api-ugv", "ugv-202"]);
  expect(releases).toBe(0);
  await closeStreams();
});
