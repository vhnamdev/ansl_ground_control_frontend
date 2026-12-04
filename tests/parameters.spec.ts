import { test, expect } from "@playwright/test";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { stubBackend, login, binary } from "./backend-stub";

// Speed and yaw rate are tuned on the web before a run (2026-11-21), only
// while the robot is disarmed.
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
const handlers = {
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
  ReleaseLease: () => Buffer.alloc(0),
};
const parameters = [
  {
    name: "RO_SPEED_LIM",
    label: "Max speed",
    unit: "m/s",
    value: 1.5,
    min: 0.1,
    max: 2,
  },
  {
    name: "RO_YAW_RATE_LIM",
    label: "Max yaw rate",
    unit: "deg/s",
    value: 90,
    min: 5,
    max: 120,
  },
];
const SET_PARAMETER = 15;

test("disarmed: change max speed, confirm, and a confirmed setParameter is sent", async ({
  page,
}) => {
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    controls: [SET_PARAMETER],
    parameters,
    handlers,
  });
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const box = page.locator(".vehicle-params");
  const speed = box.getByLabel(/Max speed/);
  await expect(speed).toHaveValue("1.5");
  await expect(box.getByLabel(/Max yaw rate/)).toHaveValue("90");
  const apply = box
    .locator(".vehicle-param")
    .filter({ hasText: "Max speed" })
    .getByRole("button", { name: "Apply" });
  await expect(apply).toBeDisabled(); // unchanged
  await speed.fill("5"); // above the robot's limit
  await expect(apply).toBeDisabled();
  await speed.fill("0.8");
  await apply.click();
  const dialog = page.getByRole("dialog", { name: "Change parameter" });
  await expect(dialog).toContainText("1.5 → 0.8 m/s");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect.poll(() => stub.commands.length).toBeGreaterThan(0);
  const c = stub.commands.at(-1)!;
  expect(c.command.case).toBe("setParameter");
  expect(c.command.case === "setParameter" && c.command.value.name).toBe(
    "RO_SPEED_LIM",
  );
  expect(c.command.case === "setParameter" && c.command.value.value).toBe(0.8);
  expect(c.confirmed).toBe(true);
  expect(c.leaseId).toBe("L1");
});

test("armed: parameters are read-only with the reason", async ({ page }) => {
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    controls: [SET_PARAMETER],
    parameters,
    armed: true,
    handlers,
  });
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const box = page.locator(".vehicle-params");
  await expect(box.getByLabel(/Max speed/)).toBeDisabled();
  await expect(box).toContainText("Disarm the robot to change parameters.");
});
