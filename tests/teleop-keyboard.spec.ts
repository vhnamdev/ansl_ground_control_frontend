import { test, expect } from "@playwright/test";
import { openStreams } from "./open-streams";
import { fromBinary } from "@bufbuild/protobuf";
import { binary, login, stubBackend } from "./backend-stub";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
  SendSetpointRequestSchema,
  WatchControlResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";

// Real open HTTP streams exercise connection/freshness gates, unlike finite route.fulfill bodies.
test("keyboard teleop preserves its runtime lease, stops on release/blur, and Space sends STOP", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let leased = false,
    releases = 0;
  const sends: ReturnType<
    typeof fromBinary<typeof SendSetpointRequestSchema>
  >[] = [];
  const lease = {
    leaseId: "keyboard-lease",
    robotId: "api-ugv",
    operatorId: "user-test",
    renewIntervalMs: 3000,
  };
  const capability = {
    kind: 1,
    frame: 4,
    setpointTimeoutMs: 500,
    allowedModes: ["MANUAL"],
    limits: { maxLinearXMps: 1, maxAngularZRadps: 0.5 },
  };
  const robot = {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: 2,
    ownerSubject: "user-test",
    capabilities: {
      operatingModePolicy: 1,
      controls: [capability, { kind: 3 }],
      modes: ["MANUAL"],
    },
  };
  const snapshot = {
    robotId: "api-ugv",
    freshness: 1,
    ageMs: 0n,
    state: {
      mode: {
        mode: "MANUAL",
        armed: true,
        operatingMode: 2,
        rc: { linkState: 1, linkStateFresh: true },
      },
      control: { manualAuthorityEpoch: 1n },
      positionValid: true,
      position: { latitudeDeg: 21, longitudeDeg: 105 },
      battery: { percent: 75, availability: 1 },
    },
  };
  const stub = await stubBackend(
    page,
    [
      "robot.view",
      "robot.create",
      "control.command",
      "control.lease",
      "control.stop",
      "mission.view",
    ],
    {
      ownerSubject: "user-test",
      armed: true,
      px4Mode: "MANUAL",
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
          releases++;
          leased = false;
          return Buffer.alloc(0);
        },
        SendSetpoint: (body) => {
          const request = fromBinary(SendSetpointRequestSchema, body);
          if (request.setpoint?.inputEnd)
            snapshot.state.control.manualAuthorityEpoch++;
          if (
            request.setpoint?.linearMps?.x ||
            request.setpoint?.angularRadps?.z
          )
            sends.push(request);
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
    await expect(page.locator(".backend-control")).toHaveCount(1);
    await page
      .getByRole("button", { name: "Acquire control", exact: true })
      .click();
    const enable = page.getByRole("button", {
      name: "Enable keyboard control",
      exact: true,
    });
    await expect(enable).toBeEnabled();
    expect(releases).toBe(0);
    await enable.click();
    await page.keyboard.down("w");
    await expect.poll(() => sends.length).toBeGreaterThanOrEqual(2);
    await page.keyboard.up("w");
    await page.waitForTimeout(150);
    const stopped = sends.length;
    await page.waitForTimeout(300);
    expect(sends).toHaveLength(stopped);
    expect(sends[0].setpoint?.linearMps?.x).toBe(0.25);
    await page.keyboard.press("Space");
    await expect
      .poll(() => stub.commands.map((c) => c.command.case))
      .toContain("stopMotion");
    await enable.click(); // Network STOP requires explicit input re-enabling.
    await page.keyboard.down("a");
    await expect.poll(() => sends.length).toBeGreaterThan(stopped);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.keyboard.up("a");
    await expect(
      page.getByRole("button", {
        name: "Enable keyboard control",
        exact: true,
      }),
    ).toBeVisible();
    await page.waitForTimeout(150);
    const blurred = sends.length;
    await page.waitForTimeout(300);
    expect(sends).toHaveLength(blurred);
    expect(releases).toBe(0);
    // Closing Control interrupts a live key, retains the lease, and leaves the
    // original STOP command reachable on the map.
    await enable.click();
    await page.keyboard.down("w");
    await expect.poll(() => sends.length).toBeGreaterThan(blurred);
    const overlays = page.getByRole("toolbar", { name: "Map overlays" });
    await overlays
      .getByRole("button", { name: "Control", exact: true })
      .click();
    await page.keyboard.up("w");
    await expect(page.locator('[data-panel="control"]')).toBeHidden();
    await page.waitForTimeout(150);
    const hidden = sends.length;
    await page.waitForTimeout(300);
    expect(sends).toHaveLength(hidden);
    expect(releases).toBe(0);
    const commandsBefore = stub.commands.length;
    await page
      .getByRole("button", { name: "STOP · network command", exact: true })
      .click();
    await expect.poll(() => stub.commands.length).toBe(commandsBefore + 1);
    expect(stub.commands.at(-1)?.command.case).toBe("stopMotion");
    await overlays
      .getByRole("button", { name: "Control", exact: true })
      .click();
    await expect(enable).toBeVisible();
    await page
      .getByRole("button", { name: "Release control", exact: true })
      .click();
    await expect.poll(() => releases).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await closeStreams();
  }
});
