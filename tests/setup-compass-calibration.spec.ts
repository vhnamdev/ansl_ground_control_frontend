import { test, expect, type Page } from "@playwright/test";
import { create } from "@bufbuild/protobuf";
import { stubBackend, login, binary } from "./backend-stub";
import { openStreams } from "./open-streams";
import {
  RobotSchema,
  WatchFleetResponseSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { ListRobotEventsResponseSchema } from "../src/gen/orgcs/api/v1/audit_service_pb";
import {
  GetRobotConfigurationResponseSchema,
  ListRobotConfigurationRevisionsResponseSchema,
} from "../src/gen/orgcs/api/v1/configuration_pb";

const COMPASS_CALIBRATION = 16;
const perms = [
  "robot.view",
  "robot.create",
  "control.lease",
  "control.command",
  "control.stop",
];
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

// The test mutates these; telemetry and the event log are served from them.
const t = {
  armed: false,
  events: [] as {
    id: string;
    code: string;
    message: string;
    percent?: string;
  }[],
};

async function setup(page: Page, opts: { capability?: boolean } = {}) {
  t.armed = false;
  t.events = [{ id: "old", code: "calibration.done", message: "earlier run" }];
  await stubBackend(page, perms, {
    ownerSubject: "user-test",
    handlers: {
      GetRobotConfiguration: () =>
        binary(GetRobotConfigurationResponseSchema, {
          configuration: { robotId: "api-ugv", modules: { schemaVersion: 1 } },
        }),
      ListRobotConfigurationRevisions: () =>
        binary(ListRobotConfigurationRevisionsResponseSchema, {}),
      AcquireLease: () =>
        binary(AcquireLeaseResponseSchema, {
          ...lease(),
          serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
        }),
      RenewLease: () =>
        binary(RenewLeaseResponseSchema, {
          ...lease(),
          serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
        }),
      ListRobotEvents: () =>
        binary(ListRobotEventsResponseSchema, {
          events: [...t.events].reverse().map((e) => ({
            receivedAt: { seconds: 1n },
            event: {
              eventId: e.id,
              code: e.code,
              message: e.message,
              attributes: (e.percent ? { percent: e.percent } : {}) as Record<
                string,
                string
              >,
            },
          })),
        }),
    },
  });
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: 2,
    ownerSubject: "user-test",
    identity: { adapterName: "mavlink" },
    capabilities: {
      telemetry: [{ kind: 1, nominalRateHz: 10 }],
      controls:
        opts.capability === false ? [] : [{ kind: COMPASS_CALIBRATION }],
    },
  });
  const close = await openStreams(page, () => ({
    WatchFleet: binary(WatchFleetResponseSchema, {
      event: { case: "upsert", value: robot },
    }),
    WatchTelemetry: binary(WatchTelemetryResponseSchema, {
      update: {
        case: "state",
        value: {
          robotId: "api-ugv",
          freshness: 1,
          ageMs: 0n,
          state: {
            quality: 1,
            mode: { mode: "HOLD", armed: t.armed, operatingMode: 1 },
          },
        },
      },
    }),
  }));
  await login(page, "member1");
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await page
    .getByRole("button", { name: "Connection API ROBOT", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Open setup wizard", exact: true })
    .click();
  const d = page.getByRole("dialog");
  for (let i = 0; i < 3; i++)
    await d.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(
    d.getByRole("heading", { name: "Compass calibration", exact: true }),
  ).toBeVisible();
  return { d, close };
}

const start = (d: ReturnType<Page["getByRole"]>) =>
  d.getByRole("button", { name: "Start calibration", exact: true });

test("calibrate: confirm, start sends the command, progress then done", async ({
  page,
}) => {
  const commands: unknown[] = [];
  page.on("request", async (r) => {
    if (r.url().endsWith("/IssueCommand")) commands.push(1);
  });
  const { d, close } = await setup(page);
  try {
    await expect(start(d)).toBeDisabled(); // not confirmed yet
    await d.getByRole("checkbox").check();
    await expect(start(d)).toBeEnabled();
    await start(d).click();
    await expect.poll(() => commands.length).toBe(1);
    // The old "done" in the log belongs to an earlier run and is ignored.
    await expect(
      d.getByRole("button", { name: "Cancel calibration" }),
    ).toBeEnabled();
    t.events.push({
      id: "e1",
      code: "calibration.progress",
      message: "progress 40",
      percent: "40",
    });
    await expect(d.getByText("40%")).toBeVisible();
    t.events.push({
      id: "e2",
      code: "calibration.done",
      message: "done",
      percent: "100",
    });
    await expect(d.getByText("Compass calibration done.")).toBeVisible();
    await expect(d.getByText("100%")).toBeVisible();
    await expect(start(d)).toBeEnabled();
  } finally {
    await close();
  }
});

test("a failed calibration shows the autopilot's message", async ({ page }) => {
  const { d, close } = await setup(page);
  try {
    await d.getByRole("checkbox").check();
    await start(d).click();
    await expect(
      d.getByRole("button", { name: "Cancel calibration" }),
    ).toBeEnabled(); // running: the baseline is taken
    t.events.push({
      id: "f1",
      code: "calibration.failed",
      message: "calibration failed: no data",
    });
    await expect(d.getByRole("alert")).toContainText(
      "Compass calibration failed.",
    );
    await expect(d.getByRole("alert")).toContainText("no data");
  } finally {
    await close();
  }
});

test("disabled with a reason when armed or the robot lacks the capability", async ({
  page,
}) => {
  const armed = await setup(page);
  try {
    await armed.d.getByRole("checkbox").check();
    await expect(start(armed.d)).toBeEnabled();
    t.armed = true;
    await expect(armed.d.getByText("Disarm the robot first.")).toBeVisible();
    await expect(start(armed.d)).toBeDisabled();
  } finally {
    await armed.close();
  }
});

test("disabled without the capability", async ({ page }) => {
  const { d, close } = await setup(page, { capability: false });
  try {
    await expect(
      d.getByText("This robot does not support compass calibration."),
    ).toBeVisible();
    await expect(start(d)).toBeDisabled();
  } finally {
    await close();
  }
});
