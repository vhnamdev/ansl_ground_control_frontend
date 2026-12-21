import { expect, test } from "@playwright/test";
import { binary, login, stubBackend } from "./backend-stub";
import {
  AcquireLeaseResponseSchema,
  IssueCommandResponseSchema,
  RenewLeaseResponseSchema,
  CommandStatus,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { CommandKind } from "../src/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "../src/gen/orgcs/urp/v1/state_pb";
import { connectedStreamMessages, openStreams } from "./open-streams";

const permissions = [
  "robot.view",
  "robot.create",
  "control.lease",
  "control.command",
  "control.stop",
];

const lease = {
  leaseId: "toast-lease",
  robotId: "api-ugv",
  operatorId: "user-test",
  operatorName: "member",
  renewIntervalMs: 3_000,
  expiresAt: { seconds: BigInt(Math.floor(Date.now() / 1000) + 30), nanos: 0 },
};

test("a rejected ARM acknowledgement shows the robot and backend reason", async ({
  page,
}) => {
  await stubBackend(page, permissions, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MANUAL,
    armed: false,
    controls: [CommandKind.ARM],
    handlers: {
      AcquireLease: () =>
        binary(AcquireLeaseResponseSchema, {
          lease,
          serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
        }),
      RenewLease: () =>
        binary(RenewLeaseResponseSchema, {
          lease,
          serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
        }),
      IssueCommand: () =>
        binary(IssueCommandResponseSchema, {
          command: {
            commandId: "rejected-arm",
            robotId: "api-ugv",
            status: CommandStatus.REJECTED,
            message: "safety switch is open",
          },
        }),
    },
  });
  const close = await openStreams(
    page,
    connectedStreamMessages([
      {
        robotId: "api-ugv",
        freshness: 1,
        ageMs: 0n,
        state: {
          mode: {
            mode: "HOLD",
            armed: false,
            operatingMode: OperatingMode.MANUAL,
          },
        },
      },
    ]),
  );
  try {
    await login(page, "member1");
    await page
      .getByRole("button", { name: "Acquire control", exact: true })
      .click();
    await page.getByRole("button", { name: "Arm", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Confirm", exact: true })
      .click({ delay: 1100 });

    const toast = page.locator('.toast[data-toast-kind="error"][role="alert"]');
    await expect(toast).toContainText("API ROBOT");
    await expect(toast).toContainText("safety switch is open");
  } finally {
    await page.close();
    await close();
  }
});
