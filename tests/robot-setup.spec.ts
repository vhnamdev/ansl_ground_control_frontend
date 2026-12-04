import { test, expect, type Page } from "@playwright/test";
import { create, fromBinary } from "@bufbuild/protobuf";
import { stubBackend, login, binary } from "./backend-stub";
import { openStreams } from "./open-streams";
import {
  RobotSchema,
  CreateEnrollmentCodeResponseSchema,
  RegisterRobotRequestSchema,
  RegisterRobotResponseSchema,
  WatchFleetResponseSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  GetRobotConfigurationResponseSchema,
  ListRobotConfigurationRevisionsResponseSchema,
} from "../src/gen/orgcs/api/v1/configuration_pb";
async function existing(page: Page, owner = true, online = true) {
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("backend.test"))
      calls.push(req.url().split("/").at(-1)!);
  });
  await stubBackend(page, ["robot.view", ...(owner ? ["robot.create"] : [])], {
    ownerSubject: owner ? "user-test" : "other",
    handlers: {
      GetRobotConfiguration: () =>
        binary(GetRobotConfigurationResponseSchema, {
          configuration: { robotId: "api-ugv", modules: { schemaVersion: 1 } },
        }),
      ListRobotConfigurationRevisions: () =>
        binary(ListRobotConfigurationRevisionsResponseSchema, {}),
      CreateEnrollmentCode: () =>
        binary(CreateEnrollmentCodeResponseSchema, {
          code: "ABCD-2345",
          expiresAt: {
            seconds: BigInt(Math.floor((Date.now() + 600_000) / 1000)),
          },
        }),
    },
  });
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: online ? 2 : 1,
    ownerSubject: owner ? "user-test" : "other",
    identity: { adapterName: "mavlink" },
    capabilities: { telemetry: [{ kind: 1, nominalRateHz: 10 }] },
  });
  let stale = false;
  const close = await openStreams(page, () => ({
    WatchFleet: binary(WatchFleetResponseSchema, {
      event: { case: "upsert", value: robot },
    }),
    WatchTelemetry: binary(WatchTelemetryResponseSchema, {
      update: {
        case: "state",
        value: {
          robotId: "api-ugv",
          freshness: stale ? 2 : 1,
          ageMs: stale ? 5000n : 0n,
          state: { quality: 1, positionValid: false },
        },
      },
    }),
  }));
  await login(page, owner ? "member1" : "viewer1");
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await page
    .getByRole("button", { name: "Connection API ROBOT", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Open setup wizard", exact: true })
    .click();
  return {
    close,
    robot,
    calls,
    stale: () => {
      stale = true;
    },
  };
}
for (const [vehicleType, name] of [
  ["2", "USV"],
  ["3", "UAV"],
  ["4", "Quadruped"],
])
  test(`register ${name} once then wait for Edge without claiming connectivity`, async ({
    page,
  }) => {
    const requests: ReturnType<
      typeof create<typeof RegisterRobotRequestSchema>
    >[] = [];
    await stubBackend(page, ["robot.view", "robot.create"], {
      handlers: {
        RegisterRobot: (body) => {
          const request = fromBinary(RegisterRobotRequestSchema, body);
          requests.push(request);
          return binary(RegisterRobotResponseSchema, {
            robot: {
              robotId: request.robotId,
              displayName: request.displayName,
              vehicleType: request.vehicleType,
              enabled: true,
              ownerSubject: "user-test",
              connectivity: 1,
            },
          });
        },
      },
    });
    await login(page, "member1");
    await page.getByRole("button", { name: "Robots", exact: true }).click();
    await page
      .locator("main")
      .getByRole("button", { name: "Add robot", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("textbox", { name: "Robot ID", exact: true })
      .fill("setup-new");
    await dialog
      .getByRole("textbox", { name: "Robot name", exact: true })
      .fill("New vehicle");
    await dialog.getByRole("radio", { name: new RegExp(name) }).click();
    await dialog
      .getByRole("button", { name: "Add robot", exact: true })
      .click();
    await expect(
      dialog.getByRole("heading", { name: "Connect Edge", exact: true }),
    ).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests[0].vehicleType).toBe(Number(vehicleType));
    await expect(
      dialog.getByRole("status", { name: "Waiting for robot…", exact: true }),
    ).toBeVisible();
    if (vehicleType === "4")
      await expect(dialog.getByText("Direction check")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "Continue", exact: true }),
    ).toBeDisabled();
    await dialog
      .getByRole("button", { name: "Close and resume later", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
  });

test("UGV type cards include quadruped and compass calibration is a live step", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view", "robot.create"]);
  await login(page, "member1");
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await page
    .locator("main")
    .getByRole("button", { name: "Add robot", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  for (const type of ["UGV", "USV", "UAV", "Quadruped"])
    await expect(
      dialog.getByRole("radio", { name: new RegExp(type) }),
    ).toBeVisible();
  const compass = dialog.locator(".setup-steps li", {
    hasText: "Compass calibration",
  });
  await expect(compass).toBeVisible();
  await expect(compass).not.toHaveAttribute("aria-disabled", "true");
  await expect(compass).not.toContainText("Coming soon");
});

test("generates a ten-minute code and copies the one-line enrollment command", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const s = await existing(page);
  try {
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", { name: "Generate connection code" })
      .click();
    await expect(dialog.getByText("ABCD-2345", { exact: true })).toBeVisible();
    await expect(dialog.locator(".enrollment-countdown")).toHaveText(
      /(?:10:00|9:5\d)/,
    );
    await dialog
      .getByRole("button", { name: "Copy enrollment command" })
      .click();
    await expect(dialog.getByText("Command copied")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(
        "sudo orgcs-edge enroll --server http://backend.test --code ABCD-2345",
      );
  } finally {
    await s.close();
  }
});

test("waiting state turns green from the existing fleet stream", async ({
  page,
}) => {
  const s = await existing(page, true, false);
  try {
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Waiting for robot…")).toBeVisible();
    s.robot.connectivity = 2;
    await expect(
      dialog.getByRole("status", { name: "Robot online", exact: true }),
    ).toBeVisible();
    await expect(dialog.locator(".enrollment-wait")).toHaveClass(/online/);
  } finally {
    await s.close();
  }
});

test("checklist distinguishes problems from data that is not reported", async ({
  page,
}) => {
  const s = await existing(page);
  try {
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(
      dialog.locator(".setup-checklist li", { hasText: "GPS fix" }),
    ).toHaveAttribute("data-state", "problem");
    await expect(
      dialog.locator(".setup-checklist li", { hasText: "Compass" }),
    ).toHaveAttribute("data-state", "missing");
    await expect(
      dialog.locator(".setup-checklist li", { hasText: "Connection" }),
    ).toHaveAttribute("data-state", "ok");
  } finally {
    await s.close();
  }
});
test("GPS-off physical robot can complete setup review without enrollment or control commands", async ({
  page,
}) => {
  const s = await existing(page);
  try {
    const d = page.getByRole("dialog");
    await d.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      d.getByText("No valid position fix", { exact: true }),
    ).toBeVisible();
    await expect(
      d.getByRole("button", { name: "Continue", exact: true }),
    ).toBeEnabled();
    await d.getByRole("button", { name: "Continue", exact: true }).click();
    // Direction check, Compass calibration and Test drive are optional; skip all.
    for (let i = 0; i < 3; i++)
      await d.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(
      d.getByText("No saved revisions.", { exact: true }),
    ).toBeVisible();
    await d
      .getByRole("button", { name: "Finish setup review", exact: true })
      .click();
    await expect(d).toHaveCount(0);
    expect(
      s.calls.filter((x) =>
        /^(Register|SetRobotKey|Revoke|Acquire|Issue|Send|SaveRobot|RestoreRobot)/.test(
          x,
        ),
      ),
    ).toEqual([]);
  } finally {
    await s.close();
  }
});
test("quarantine, real ROS2 skeleton and stale telemetry block completion", async ({
  page,
}) => {
  const s = await existing(page);
  try {
    const d = page.getByRole("dialog");
    await d.getByRole("button", { name: "Continue", exact: true }).click();
    const next = d.getByRole("button", { name: "Continue", exact: true });
    await expect(next).toBeEnabled();
    s.robot.enabled = false;
    await expect(next).toBeDisabled();
    s.robot.enabled = true;
    s.robot.identity!.adapterName = "ros2";
    await expect(next).toBeDisabled();
    s.robot.identity!.adapterName = "mavlink";
    await expect(next).toBeEnabled();
    await next.click();
    // Direction check, Compass calibration and Test drive are optional; skip all.
    for (let i = 0; i < 3; i++)
      await d.getByRole("button", { name: "Skip", exact: true }).click();
    s.stale();
    await expect(
      d.getByRole("button", { name: "Finish setup review", exact: true }),
    ).toBeDisabled();
  } finally {
    await s.close();
  }
});
test("viewer can inspect setup but cannot save preferences", async ({
  page,
}) => {
  const s = await existing(page, false);
  try {
    const d = page.getByRole("dialog");
    await d.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      d.getByRole("button", { name: "Continue", exact: true }),
    ).toBeEnabled();
    await d.getByRole("button", { name: "Continue", exact: true }).click();
    // Direction check, Compass calibration and Test drive are optional; skip all.
    for (let i = 0; i < 3; i++)
      await d.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(
      d.getByText("No saved revisions.", { exact: true }),
    ).toBeVisible();
    await expect(
      d.getByRole("button", { name: "Save new revision", exact: true }),
    ).toHaveCount(0);
    expect(s.calls).not.toContain("RegisterRobot");
  } finally {
    await s.close();
  }
});

test("registration failure preserves input and retries only after another explicit submit", async ({
  page,
}) => {
  let attempts = 0;
  await stubBackend(page, ["robot.view", "robot.create"], {
    handlers: {
      RegisterRobot: () => {
        attempts++;
        return { code: "already_exists", message: "Robot ID already exists" };
      },
    },
  });
  await login(page, "member1");
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await page
    .locator("main")
    .getByRole("button", { name: "Add robot", exact: true })
    .click();
  const d = page.getByRole("dialog");
  await d
    .getByRole("textbox", { name: "Robot ID", exact: true })
    .fill("setup-duplicate");
  await d
    .getByRole("textbox", { name: "Robot name", exact: true })
    .fill("Preserved draft");
  await d.getByRole("button", { name: "Add robot", exact: true }).click();
  await expect(d.getByRole("alert")).toContainText("Robot ID already exists");
  await expect(
    d.getByRole("textbox", { name: "Robot name", exact: true }),
  ).toHaveValue("Preserved draft");
  expect(attempts).toBe(1);
  await d.getByRole("button", { name: "Add robot", exact: true }).click();
  await expect.poll(() => attempts).toBe(2);
});

test("Korean labels and narrow layout preserve the current setup step", async ({
  page,
}) => {
  const s = await existing(page);
  try {
    await page
      .getByRole("combobox", { name: "Interface language", exact: true })
      .selectOption("ko", { force: true });
    await expect(
      page.getByRole("region", { name: "로봇 설정 마법사" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Edge 연결", exact: true }),
    ).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    const wizard = page.locator(".robot-setup");
    const box = await wizard.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(390);
    await expect(
      wizard.getByRole("button", { name: "계속", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: "test-results/setup-korean-mobile.png" });
  } finally {
    await s.close();
  }
});
