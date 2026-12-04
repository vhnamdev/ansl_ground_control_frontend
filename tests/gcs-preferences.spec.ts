import {
  IssueSeverity,
  CreateMissionRequestSchema,
  CreateMissionResponseSchema,
  UpdateMissionRequestSchema,
  UpdateMissionResponseSchema,
} from "../src/gen/orgcs/api/v1/mission_service_pb";
import { test, expect } from "@playwright/test";
import { create, fromBinary, clone } from "@bufbuild/protobuf";
import {
  RobotSchema,
  WatchFleetResponseSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import {
  RobotConfigurationSchema,
  GetRobotConfigurationResponseSchema,
  SaveRobotConfigurationRequestSchema,
  SaveRobotConfigurationResponseSchema,
  ValidateRobotConfigurationResponseSchema,
  ListRobotConfigurationRevisionsResponseSchema,
} from "../src/gen/orgcs/api/v1/configuration_pb";
import {
  WatchTelemetryRequestSchema,
  WatchTelemetryResponseSchema,
  GetStateHistoryRequestSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
  WatchControlResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { gcsPreferences } from "../src/lib/gcs-preferences";
import {
  useBackend,
  putGcsConfiguration,
  loadGcsConfiguration,
} from "../src/lib/backend/store";
import { useGcs } from "../src/lib/store";
import { appendConfiguredWaypoint } from "../src/lib/backend/planning-preferences";
import type { BackendApi } from "../src/lib/backend/api";
import { binary, login, stubBackend } from "./backend-stub";
import { openStreams } from "./open-streams";

const caps = {
  telemetry: [{ kind: 1, nominalRateHz: 10 }],
  controls: [{ kind: 5 }, { kind: 3 }],
  missions: { supported: true, itemKinds: [1] },
  cameras: [
    { cameraId: "front", name: "Front" },
    { cameraId: "rear", name: "Rear" },
  ],
};
const configuration = (revision = 1n) =>
  create(RobotConfigurationSchema, {
    robotId: "api-ugv",
    revision,
    modules: {
      schemaVersion: 1,
      telemetry: { maxRateHz: 4, historyWindowMinutes: 30 },
      mission: { defaultSpeedMps: 0.7, acceptanceRadiusM: 7 },
      camera: { preferredCameraId: "rear", showOverlay: false },
    },
  });

test("preferences are bounded, robot-scoped and old configuration responses cannot undo a save", async () => {
  const previous = useBackend.getState();
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    vehicleType: 1,
    capabilities: caps,
  });
  const current = configuration(2n);
  const older = configuration(1n);
  older.modules!.telemetry!.maxRateHz = 1;
  let resolve!: (result: { configuration: typeof older }) => void;
  const api = {
    fleet: {
      getRobotConfiguration: () =>
        new Promise((done) => {
          resolve = done;
        }),
    },
  } as unknown as BackendApi;
  useBackend.setState({
    api,
    registry: { [robot.robotId]: robot },
    gcsConfigurations: {},
  });
  try {
    const request = loadGcsConfiguration(
      api,
      robot.robotId,
      new AbortController().signal,
    );
    putGcsConfiguration(api, current);
    resolve({ configuration: older });
    await request;
    expect(
      useBackend.getState().gcsConfigurations[robot.robotId].revision,
    ).toBe(2n);
    expect(gcsPreferences(robot, current)).toMatchObject({
      rate: 4,
      minutes: 30,
      preferredCameraId: "rear",
      showOverlay: false,
      mission: { speedMps: 0.7, acceptanceRadiusM: 7 },
    });
    expect(
      gcsPreferences({ ...robot, robotId: "different" }, current).rate,
    ).toBe(10);
    const invalid = clone(RobotConfigurationSchema, current);
    invalid.modules!.telemetry!.maxRateHz = Infinity;
    invalid.modules!.mission!.defaultSpeedMps = 20;
    invalid.modules!.camera!.preferredCameraId = "missing";
    expect(gcsPreferences(robot, invalid)).toMatchObject({
      rate: 10,
      preferredCameraId: "",
      showOverlay: true,
      mission: { speedMps: 1.2 },
    });
    useBackend.setState({ api: {} as BackendApi, gcsConfigurations: {} });
    putGcsConfiguration(api, current);
    expect(useBackend.getState().gcsConfigurations).toEqual({});
  } finally {
    useBackend.setState(previous);
  }
});

test("new waypoints use saved preferences while existing draft defaults survive updates and undo", () => {
  const before = useBackend.getState(),
    draft = useGcs.getState();
  const api = {} as BackendApi;
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    vehicleType: 1,
    capabilities: caps,
  });
  useBackend.setState({
    api,
    registry: { [robot.robotId]: robot },
    gcsConfigurations: {},
  });
  useGcs.setState({
    waypoints: [],
    waypointHistory: [],
    missionDefaults: undefined,
    missionDefaultsHistory: [],
    missionState: "draft",
  });
  try {
    putGcsConfiguration(api, configuration());
    appendConfiguredWaypoint(robot.robotId, 105, 21);
    const original = useGcs.getState().waypoints[0];
    expect(original).toMatchObject({ speed: 0.7, acceptanceRadiusM: 7 });
    const next = configuration(2n);
    next.modules!.mission!.defaultSpeedMps = 1.5;
    next.modules!.mission!.acceptanceRadiusM = 3;
    putGcsConfiguration(api, next);
    appendConfiguredWaypoint(robot.robotId, 106, 22);
    expect(useGcs.getState().waypoints[0]).toEqual(original);
    expect(useGcs.getState().waypoints[1]).toMatchObject({
      speed: 1.5,
      acceptanceRadiusM: 3,
    });
    expect(useGcs.getState().missionDefaults).toEqual({
      speedMps: 0.7,
      acceptanceRadiusM: 7,
    });
    useGcs.getState().setWaypoints([]);
    useGcs.getState().undoWaypoints();
    expect(useGcs.getState().missionDefaults).toEqual({
      speedMps: 0.7,
      acceptanceRadiusM: 7,
    });
    expect(useGcs.getState().waypoints).toHaveLength(2);
  } finally {
    useBackend.setState(before);
    useGcs.setState(draft);
  }
});

test("saved GCS telemetry and camera preferences apply without releasing a lease or sending commands", async ({
  page,
}) => {
  let saved = configuration(),
    leased = false,
    releases = 0;
  const requests: ReturnType<
    typeof fromBinary<typeof WatchTelemetryRequestSchema>
  >[] = [];
  const histories: ReturnType<
    typeof fromBinary<typeof GetStateHistoryRequestSchema>
  >[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/WatchTelemetry") && req.postDataBuffer())
      requests.push(
        fromBinary(
          WatchTelemetryRequestSchema,
          req.postDataBuffer()!.subarray(5),
        ),
      );
  });
  const lease = {
    leaseId: "config-lease",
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
    capabilities: caps,
  };
  const stub = await stubBackend(
    page,
    [
      "robot.view",
      "robot.create",
      "media.view",
      "mission.view",
      "control.lease",
      "control.command",
    ],
    {
      ownerSubject: "user-test",
      capabilities: caps,
      cameras: caps.cameras,
      handlers: {
        GetRobotConfiguration: () =>
          binary(GetRobotConfigurationResponseSchema, { configuration: saved }),
        ListRobotConfigurationRevisions: () =>
          binary(ListRobotConfigurationRevisionsResponseSchema, {
            configurations: [saved],
          }),
        ValidateRobotConfiguration: () =>
          binary(ValidateRobotConfigurationResponseSchema, { valid: true }),
        SaveRobotConfiguration: (body) => {
          const req = fromBinary(SaveRobotConfigurationRequestSchema, body);
          saved = create(RobotConfigurationSchema, {
            robotId: "api-ugv",
            revision: saved.revision + 1n,
            modules: req.modules,
          });
          return binary(SaveRobotConfigurationResponseSchema, {
            configuration: saved,
          });
        },
        GetStateHistory: (body) => {
          histories.push(fromBinary(GetStateHistoryRequestSchema, body));
          return Buffer.alloc(0);
        },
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
          releases++;
          leased = false;
          return Buffer.alloc(0);
        },
      },
    },
  );
  const close = await openStreams(page, () => ({
    WatchFleet: binary(WatchFleetResponseSchema, {
      event: { case: "upsert", value: robot },
    }),
    WatchTelemetry: binary(WatchTelemetryResponseSchema, {
      update: {
        case: "state",
        value: {
          robotId: robot.robotId,
          freshness: 1,
          ageMs: 0n,
          state: {
            mode: { mode: "HOLD", armed: false },
            positionValid: true,
            position: { latitudeDeg: 21, longitudeDeg: 105 },
          },
        },
      },
    }),
    WatchControl: binary(WatchControlResponseSchema, {
      event: {
        case: "lease",
        value: { robotId: robot.robotId, lease: leased ? lease : undefined },
      },
    }),
  }));
  try {
    await login(page, "member1");
    await page
      .getByRole("toolbar", { name: "Map overlays" })
      .getByRole("button", { name: "Health", exact: true })
      .click();
    await expect
      .poll(() =>
        requests.some(
          (r) =>
            r.robotIds.length === 1 &&
            r.robotIds[0] === "api-ugv" &&
            r.maxRateHz === 4,
        ),
      )
      .toBe(true);
    await expect(
      page.getByRole("combobox", { name: "Select camera", exact: true }),
    ).toHaveValue("rear");
    await page
      .getByRole("button", { name: "Acquire control", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Release control", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(
      page.getByRole("combobox", { name: "History window", exact: true }),
    ).toHaveValue("30");
    await expect
      .poll(() =>
        histories.some(
          (r) => Number(r.end!.seconds - r.start!.seconds) === 1800,
        ),
      )
      .toBe(true);
    await page
      .getByRole("button", { name: "Configuration", exact: true })
      .click();
    const panel = page.getByRole("region", {
      name: "Robot configuration",
      exact: true,
    });
    await panel
      .getByRole("spinbutton", {
        name: "Requested maximum rate (Hz)",
        exact: true,
      })
      .fill("6");
    await panel
      .getByRole("button", { name: "Save new revision", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
    await expect
      .poll(() =>
        requests.some((r) => r.maxRateHz === 6 && r.robotIds[0] === "api-ugv"),
      )
      .toBe(true);
    expect(releases).toBe(0);
    expect(stub.commands).toHaveLength(0);
    await page
      .getByRole("button", { name: "Fullscreen map", exact: true })
      .click();
    await expect(page.locator(".map-camera-overlay")).toBeVisible();
    const toggle = page.getByRole("button", {
      name: "Camera",
      exact: true,
    });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(
      page
        .locator(".map-camera-overlay")
        .getByRole("combobox", { name: "Select camera", exact: true }),
    ).toHaveValue("rear");
    await toggle.click();
    await expect(page.locator(".map-camera-overlay")).toHaveCount(0);
  } finally {
    await page.close();
    await close();
  }
});

test("mission request snapshots stored defaults and preserves existing waypoints when preferences change", async ({
  page,
}) => {
  let saved = configuration();
  const plans: ReturnType<
    typeof fromBinary<typeof CreateMissionRequestSchema>
  >[] = [];
  const stub = await stubBackend(
    page,
    [
      "robot.view",
      "robot.create",
      "mission.view",
      "mission.edit",
      "mission.publish",
      "mission.upload",
    ],
    {
      ownerSubject: "user-test",
      capabilities: caps,
      handlers: {
        GetRobotConfiguration: () =>
          binary(GetRobotConfigurationResponseSchema, { configuration: saved }),
        ListRobotConfigurationRevisions: () =>
          binary(ListRobotConfigurationRevisionsResponseSchema, {
            configurations: [saved],
          }),
        ValidateRobotConfiguration: () =>
          binary(ValidateRobotConfigurationResponseSchema, { valid: true }),
        SaveRobotConfiguration: (body) => {
          const req = fromBinary(SaveRobotConfigurationRequestSchema, body);
          saved = create(RobotConfigurationSchema, {
            robotId: "api-ugv",
            revision: saved.revision + 1n,
            modules: req.modules,
          });
          return binary(SaveRobotConfigurationResponseSchema, {
            configuration: saved,
          });
        },
        // Re-uploading the same draft publishes a new revision of it.
        UpdateMission: (body) => {
          const req = fromBinary(UpdateMissionRequestSchema, body);
          plans.push(create(CreateMissionRequestSchema, { plan: req.plan }));
          return binary(UpdateMissionResponseSchema, {
            mission: {
              missionId: req.missionId,
              revision: req.expectedRevision + 1,
              plan: req.plan,
              lastValidation: {
                valid: false,
                issues: [
                  {
                    message: "Test stops before publish/upload",
                    severity: IssueSeverity.ERROR,
                  },
                ],
              },
            },
          });
        },
        CreateMission: (body) => {
          const req = fromBinary(CreateMissionRequestSchema, body);
          plans.push(req);
          return binary(CreateMissionResponseSchema, {
            mission: {
              missionId: "draft",
              revision: 1,
              plan: req.plan,
              lastValidation: {
                valid: false,
                issues: [
                  {
                    message: "Test stops before publish/upload",
                    severity: IssueSeverity.ERROR,
                  },
                ],
              },
            },
          });
        },
      },
    },
  );
  await login(page, "member1");
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Configuration", exact: true })
    .click();
  const panel = page.getByRole("region", {
    name: "Robot configuration",
    exact: true,
  });
  await expect(
    panel.getByRole("spinbutton", { name: "Default speed (m/s)", exact: true }),
  ).toHaveValue("0.7");
  await page.getByRole("button", { name: "Missions", exact: true }).click();
  await page
    .getByRole("button", { name: "Add next waypoint", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Add next waypoint", exact: true })
    .click();
  await expect(
    page.getByRole("spinbutton", { name: "Waypoint speed 1", exact: true }),
  ).toHaveValue("0.7");
  await page
    .getByRole("button", { name: "Upload to robot", exact: true })
    .click();
  await expect.poll(() => plans.length).toBe(1);
  expect(plans[0].plan).toMatchObject({
    defaults: { speedMps: 0.7, acceptanceRadiusM: 7 },
    items: [
      { speedMps: 0.7, acceptanceRadiusM: 7 },
      { speedMps: 0.7, acceptanceRadiusM: 7 },
    ],
  });
  await page
    .getByRole("button", { name: "Live operations", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Configuration", exact: true })
    .click();
  await panel
    .getByRole("spinbutton", { name: "Default speed (m/s)", exact: true })
    .fill("1.1");
  await panel
    .getByRole("spinbutton", { name: "Acceptance radius (m)", exact: true })
    .fill("4");
  await panel
    .getByRole("button", { name: "Save new revision", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await expect(panel).toContainText(
    "Configuration saved and sent to the robot.",
  );
  await page.getByRole("button", { name: "Missions", exact: true }).click();
  await expect(
    page.getByRole("spinbutton", { name: "Waypoint speed 1", exact: true }),
  ).toHaveValue("0.7");
  await page
    .getByRole("button", { name: "Add next waypoint", exact: true })
    .click();
  await expect(
    page.getByRole("spinbutton", { name: "Waypoint speed 3", exact: true }),
  ).toHaveValue("1.1");
  await page
    .getByRole("button", { name: "Upload to robot", exact: true })
    .click();
  await expect.poll(() => plans.length).toBe(2);
  expect(plans[1].plan).toMatchObject({
    defaults: { speedMps: 0.7, acceptanceRadiusM: 7 },
    items: [
      { speedMps: 0.7, acceptanceRadiusM: 7 },
      { speedMps: 0.7, acceptanceRadiusM: 7 },
      { speedMps: 1.1, acceptanceRadiusM: 4 },
    ],
  });
  expect(stub.commands).toHaveLength(0);
});
