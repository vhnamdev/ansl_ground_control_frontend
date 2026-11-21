import { test, expect } from "@playwright/test";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { stubBackend, login, binary } from "./backend-stub";
import { OperatingMode } from "../src/gen/orgcs/urp/v1/state_pb";

const member = [
  "robot.view",
  "robot.create",
  "robot.share",
  "mission.view",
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
const leaseHandlers = {
  AcquireLease: () => binary(AcquireLeaseResponseSchema, lease()),
  RenewLease: () => binary(RenewLeaseResponseSchema, lease()),
  ReleaseLease: () => Buffer.alloc(0),
};

test("RC manual: the bar shows MANUAL with the channels; Mission and AI are disabled", async ({
  page,
}) => {
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MANUAL,
    rc: {
      present: true,
      stale: false,
      channelsUs: [1500, 1500, 1000, 1500, 1000, 1500, 1500, 1900],
    },
    handlers: leaseHandlers,
  });
  await login(page, "member1");
  const bar = page.locator(".mode-bar");
  await expect(bar.getByRole("button", { name: /Manual/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(bar).toContainText("RC");
  await expect(bar).toContainText("RC manual mode is active");
  await expect(bar.getByRole("button", { name: /Mission/ })).toBeDisabled();
  await expect(bar.getByRole("button", { name: /AI/ })).toBeDisabled();
});

test("IDLE with an owned lease: choosing Mission sends a confirmed setOperatingMode with a request id", async ({
  page,
}) => {
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.IDLE,
    handlers: leaseHandlers,
  });
  await login(page, "member1");
  const bar = page.locator(".mode-bar");
  await expect(bar).toContainText("IDLE");
  // No lease yet: Mission needs control first.
  await expect(bar.getByRole("button", { name: /Mission/ })).toBeDisabled();
  await page.getByRole("button", { name: "Acquire control" }).click();
  await expect(
    page.getByRole("button", { name: "Release control" }),
  ).toBeVisible();
  await bar.getByRole("button", { name: /Mission/ }).click();
  await page
    .getByRole("dialog", { name: "Switch to Mission mode" })
    .getByRole("button", { name: "Switch" })
    .click();
  await expect.poll(() => stub.commands.length).toBeGreaterThan(0);
  const c = stub.commands.at(-1)!;
  expect(c.command.case).toBe("setOperatingMode");
  expect(c.command.case === "setOperatingMode" && c.command.value.mode).toBe(
    OperatingMode.MISSION,
  );
  expect(c.confirmed).toBe(true);
  expect(c.leaseId).toBe("L1");
  expect(c.requestId).toMatch(/^[A-Za-z0-9-]{1,64}$/);
});

test("AI is chosen on the web like Mission: confirmed setOperatingMode AI", async ({
  page,
}) => {
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.IDLE,
    handlers: leaseHandlers,
  });
  await login(page, "member1");
  const bar = page.locator(".mode-bar");
  const ai = bar.getByRole("button", { name: /AI/ });
  // Control first, as for Mission.
  await expect(ai).toBeDisabled();
  await page.getByRole("button", { name: "Acquire control" }).click();
  await expect(ai).toBeEnabled();
  await ai.click();
  await page
    .getByRole("dialog", { name: "Switch to AI mode" })
    .getByRole("button", { name: "Switch" })
    .click();
  await expect.poll(() => stub.commands.length).toBeGreaterThan(0);
  const c = stub.commands.at(-1)!;
  expect(c.command.case === "setOperatingMode" && c.command.value.mode).toBe(
    OperatingMode.AI,
  );
  expect(c.confirmed).toBe(true);
});
