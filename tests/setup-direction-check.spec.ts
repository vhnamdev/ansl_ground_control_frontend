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
  GetRobotConfigurationResponseSchema,
  ListRobotConfigurationRevisionsResponseSchema,
} from "../src/gen/orgcs/api/v1/configuration_pb";

// Synthetic telemetry: the test mutates `t`, the held stream re-sends it every 150 ms.
const t = { armed: false, fix: false, lat: 10, lon: 20, heading: 0, speed: 0 };
const metre = 1e-5; // ~1.11 m of latitude

async function setup(page: Page) {
  Object.assign(t, {
    armed: false,
    fix: false,
    lat: 10,
    lon: 20,
    heading: 0,
    speed: 0,
  });
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("backend.test"))
      calls.push(req.url().split("/").at(-1)!);
  });
  await stubBackend(page, ["robot.view", "robot.create"], {
    ownerSubject: "user-test",
    handlers: {
      GetRobotConfiguration: () =>
        binary(GetRobotConfigurationResponseSchema, {
          configuration: { robotId: "api-ugv", modules: { schemaVersion: 1 } },
        }),
      ListRobotConfigurationRevisions: () =>
        binary(ListRobotConfigurationRevisionsResponseSchema, {}),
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
    capabilities: { telemetry: [{ kind: 1, nominalRateHz: 10 }] },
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
            positionValid: t.fix,
            position: { latitudeDeg: t.lat, longitudeDeg: t.lon },
            headingDeg: t.heading,
            groundSpeedMps: t.speed,
            linearVelocityBodyMps: { x: t.speed },
            mode: { mode: "MANUAL", armed: t.armed },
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
  await d.getByRole("button", { name: "Continue", exact: true }).click();
  await d.getByRole("button", { name: "Continue", exact: true }).click();
  return { d, close, calls };
}

async function drive(page: Page, steps: number, heading: number) {
  t.fix = true;
  t.armed = true;
  t.heading = heading;
  t.speed = 0.5;
  for (let i = 0; i < steps; i++) {
    t.lat += (heading === 0 ? 1 : -1) * metre;
    await page.waitForTimeout(350);
  }
}

test("direction check passes, fails on a wrong heading, and never sends commands", async ({
  page,
}) => {
  const s = await setup(page);
  try {
    const { d } = s;
    await expect(
      d.getByRole("heading", { name: "Direction check", exact: true }),
    ).toBeVisible();
    await d.getByRole("button", { name: "Check", exact: true }).click();
    await expect(d.getByText(/No GPS fix or no movement/)).toBeVisible();

    await drive(page, 4, 0); // north, heading north
    await d.getByRole("button", { name: "Check", exact: true }).click();
    await expect(
      d.getByText("Heading matches the direction of travel."),
    ).toBeVisible();

    await d.getByRole("button", { name: "Reset", exact: true }).click();
    await drive(page, 4, 180); // moving south while heading says south: matches
    await d.getByRole("button", { name: "Reset", exact: true }).click();
    t.heading = 90; // moving south, heading east: wrong
    for (let i = 0; i < 4; i++) {
      t.lat -= metre;
      await page.waitForTimeout(350);
    }
    await d.getByRole("button", { name: "Check", exact: true }).click();
    await expect(d.getByText(/more than 45°/)).toBeVisible();

    // All optional steps are skippable and do not block finishing.
    await d.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(
      d.getByRole("heading", { name: "Compass calibration", exact: true }),
    ).toBeVisible();
    await d.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(
      d.getByRole("heading", { name: "Test drive", exact: true }),
    ).toBeVisible();
    await d.getByRole("button", { name: "Skip", exact: true }).click();
    await d
      .getByRole("button", { name: "Finish setup review", exact: true })
      .click();
    await expect(d).toHaveCount(0);
    expect(
      s.calls.filter((x) =>
        /^(Register|SetRobotKey|Revoke|Acquire|Issue|Send|SaveRobot|RestoreRobot|Arm|Set)/.test(
          x,
        ),
      ),
    ).toEqual([]);
  } finally {
    await s.close();
  }
});

test("test drive auto-detects forward and stop; manual ticks complete it", async ({
  page,
}) => {
  const s = await setup(page);
  try {
    const { d } = s;
    await d.getByRole("button", { name: "Skip", exact: true }).click();
    await d.getByRole("button", { name: "Skip", exact: true }).click(); // compass
    await drive(page, 3, 0);
    t.speed = 0;
    await page.waitForTimeout(500);
    await expect(
      d.getByRole("checkbox", { name: "Drive forward" }),
    ).toBeChecked();
    await expect(
      d.getByRole("checkbox", { name: "Drive forward" }),
    ).toBeDisabled();
    await expect(d.getByText("Test drive incomplete")).toBeVisible();
    for (const name of ["Turn left", "Turn right", "Back to Idle"])
      await d.getByRole("checkbox", { name }).check();
    await expect(d.getByText("Test drive complete")).toBeVisible();
  } finally {
    await s.close();
  }
});
