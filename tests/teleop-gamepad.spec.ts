import { test, expect, type Page } from "@playwright/test";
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

type PadWindow = Window & {
  testPad: {
    connected: boolean;
    mapping: string;
    index: number;
    id: string;
    axes: number[];
    buttons: { pressed: boolean; value: number }[];
  };
};
async function fixture(page: Page, rolling = false) {
  await page.addInitScript(() => {
    const w = window as unknown as PadWindow;
    w.testPad = {
      connected: true,
      mapping: "standard",
      index: 0,
      id: "Isolated standard gamepad",
      axes: [0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    };
    Object.defineProperty(navigator, "getGamepads", {
      value: () => [w.testPad],
    });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let leased = false,
    releases = 0;
  const sends: ReturnType<
    typeof fromBinary<typeof SendSetpointRequestSchema>
  >[] = [];
  const allSetpoints: typeof sends = [];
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
    allowedModes: [rolling ? "HOLD" : "MANUAL"],
    limits: {
      maxLinearXMps: 1,
      maxAngularZRadps: 0.5,
      forwardOnly: rolling,
      minTurnRadiusM: rolling ? 0.86 : 0,
    },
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
      modes: [rolling ? "HOLD" : "MANUAL"],
    },
  };
  const snapshot = {
    robotId: "api-ugv",
    freshness: 1,
    ageMs: 0n,
    state: {
      mode: {
        mode: rolling ? "HOLD" : "MANUAL",
        armed: true,
        operatingMode: 2,
        rc: {
          present: true,
          stale: false,
          channelsUs: [],
          linkState: 1,
          linkStateFresh: true,
        },
      },
      control: { source: 2, manualAuthorityEpoch: 1n },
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
      px4Mode: rolling ? "HOLD" : "MANUAL",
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
          allSetpoints.push(request);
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
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Acquire control", exact: true })
    .click();
  const enable = page.getByRole("button", {
    name: "Enable gamepad control",
    exact: true,
  });
  await expect(enable).toBeEnabled();
  return {
    sends,
    allSetpoints,
    releases: () => releases,
    stub,
    snapshot,
    robot,
    enable,
    errors,
    close: async () => {
      await page.close();
      await closeStreams();
    },
  };
}
async function sample(page: Page, x: number, y: number, held: boolean) {
  await page.evaluate(
    ({ x, y, held }) => {
      const p = (window as unknown as PadWindow).testPad;
      p.axes = [x, y];
      p.buttons[4] = { pressed: held, value: held ? 1 : 0 };
    },
    { x, y, held },
  );
}
async function enableNeutral(
  page: Page,
  f: Awaited<ReturnType<typeof fixture>>,
) {
  await sample(page, 0, 0, false);
  await f.enable.click();
  await expect(
    page.getByText("Ready: hold LB and move the left stick.", { exact: true }),
  ).toBeVisible();
}
async function quiet(page: Page, sends: unknown[]) {
  await page.waitForTimeout(180);
  const n = sends.length;
  await page.waitForTimeout(320);
  expect(sends).toHaveLength(n);
  return n;
}

test("gamepad opt-in, neutral handshake, LB dead-man, deadzone and bounded FLU motion", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    await sample(page, -1, -1, true);
    await f.enable.click();
    await quiet(page, f.sends);
    expect(f.sends).toHaveLength(0);
    await sample(page, 0, 0, false);
    await expect(
      page.getByText("Ready: hold LB and move the left stick.", {
        exact: true,
      }),
    ).toBeVisible();
    await sample(page, 0.1, -0.1, true);
    await quiet(page, f.sends);
    expect(f.sends).toHaveLength(0);
    await sample(page, -1, -1, true);
    await expect.poll(() => f.sends.length).toBeGreaterThanOrEqual(2);
    expect(f.sends[0].setpoint?.linearMps?.x).toBe(-0.25);
    await expect(
      page.getByText("R · Reversing", { exact: true }),
    ).toBeVisible();
    expect(f.sends[0].setpoint?.angularRadps?.z).toBe(0.3);
    const begin = f.sends.length;
    await page.waitForTimeout(420);
    expect(f.sends.length - begin).toBeLessThanOrEqual(6);
    await sample(page, -1, -1, false);
    await quiet(page, f.sends);
    expect(f.stub.commands).toHaveLength(0);
    expect(f.errors).toEqual([]);
    expect(f.releases()).toBe(0);
  } finally {
    await f.close();
  }
});

test("selecting keyboard or pointer takes input exclusively; held gamepad cannot resume", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    await enableNeutral(page, f);
    await sample(page, 0, -1, true);
    await expect.poll(() => f.sends.length).toBeGreaterThan(0);
    await page
      .getByRole("button", { name: "Enable keyboard control", exact: true })
      .click();
    await quiet(page, f.sends);
    // Switching sources closes the old epoch; the next Enable binds the new one.
    await page
      .getByRole("button", { name: "Enable keyboard control", exact: true })
      .click();
    await page.keyboard.down("a");
    await expect
      .poll(() => f.sends.at(-1)?.setpoint?.angularRadps?.z)
      .toBe(0.3);
    await page.keyboard.up("a");
    await quiet(page, f.sends);
    const forward = page.getByRole("button", {
      name: "Hold to move forward",
      exact: true,
    });
    await forward.hover();
    await page.mouse.down();
    await page.mouse.up();
    // Keyboard blur retires its epoch before pointerdown can enable the next source.
    await expect(forward).toBeEnabled();
    await page.mouse.down();
    await expect.poll(() => f.sends.at(-1)?.setpoint?.linearMps?.x).toBe(0.25);
    await page.mouse.up();
    await quiet(page, f.sends);
    await expect(f.enable).toBeVisible();
    expect(f.stub.commands).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("RC takeover cancels gamepad immediately and restoration requires explicit neutral re-enable", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    await enableNeutral(page, f);
    await sample(page, 0, -1, true);
    await expect.poll(() => f.sends.length).toBeGreaterThan(0);
    f.snapshot.state.mode.rc.linkState = 2;
    await expect(f.enable).toBeVisible();
    const n = await quiet(page, f.sends);
    await expect(
      page.getByRole("button", { name: "STOP · network command", exact: true }),
    ).toBeEnabled();
    f.snapshot.state.mode.rc.linkState = 1;
    await expect(f.enable).toBeEnabled();
    await quiet(page, f.sends);
    expect(f.sends).toHaveLength(n);
    await f.enable.click();
    await quiet(page, f.sends);
    expect(f.sends).toHaveLength(n);
    await sample(page, 0, 0, false);
    await expect(
      page.getByText("Ready: hold LB and move the left stick.", {
        exact: true,
      }),
    ).toBeVisible();
    await sample(page, 0, -1, true);
    await expect.poll(() => f.sends.length).toBeGreaterThan(n);
    f.snapshot.state.control.source = 4;
    await expect(f.enable).toBeVisible();
    await quiet(page, f.sends);
    f.snapshot.state.control.source = 2;
    f.snapshot.state.mode.rc.linkStateFresh = false;
    await expect(f.enable).toBeDisabled();
    expect(f.stub.commands).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("lost device, invalid sample and focus loss stop input without reacquiring lease", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    await enableNeutral(page, f);
    await sample(page, 0, -1, true);
    await expect.poll(() => f.sends.length).toBeGreaterThan(0);
    await page.evaluate(() => {
      (window as unknown as PadWindow).testPad.connected = false;
    });
    await expect(f.enable).toBeVisible();
    await quiet(page, f.sends);
    await page.evaluate(() => {
      (window as unknown as PadWindow).testPad.connected = true;
    });
    await enableNeutral(page, f);
    await sample(page, 0, -1, true);
    const n = f.sends.length;
    await expect.poll(() => f.sends.length).toBeGreaterThan(n);
    await page.evaluate(() => {
      (window as unknown as PadWindow).testPad.axes[0] = NaN;
    });
    await expect(f.enable).toBeVisible();
    await quiet(page, f.sends);
    await enableNeutral(page, f);
    await sample(page, 0, -1, true);
    const m = f.sends.length;
    await expect.poll(() => f.sends.length).toBeGreaterThan(m);
    await page.evaluate(() => {
      const until = performance.now() + 350;
      while (performance.now() < until) {
        /* simulate a stalled browser input loop */
      }
    });
    await expect(f.enable).toBeVisible();
    await quiet(page, f.sends);
    await enableNeutral(page, f);
    await sample(page, 0, -1, true);
    const afterStall = f.sends.length;
    await expect.poll(() => f.sends.length).toBeGreaterThan(afterStall);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(f.enable).toBeVisible();
    await quiet(page, f.sends);
    await expect(
      page.getByRole("button", { name: "Release control", exact: true }),
    ).toBeVisible();
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

test("forward-only keyboard requires forward plus steering and disables reverse/pivot", async ({
  page,
}) => {
  const f = await fixture(page, true);
  try {
    await page
      .getByRole("button", { name: "Enable keyboard control", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Hold to move backward", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByText(
        "Forward-only vehicle: hold W with A/D to steer. Reverse and pivot turns are disabled.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.keyboard.down("a");
    await quiet(page, f.sends);
    expect(f.sends).toHaveLength(0);
    await page.keyboard.down("w");
    await expect.poll(() => f.sends.length).toBeGreaterThan(0);
    expect(f.sends.at(-1)?.setpoint?.linearMps?.x).toBe(0.25);
    expect(f.sends.at(-1)?.setpoint?.angularRadps?.z).toBeCloseTo(
      0.25 / 0.86,
      8,
    );
    await page.keyboard.up("a");
    await expect.poll(() => f.sends.at(-1)?.setpoint?.angularRadps?.z).toBe(0);
    await page.keyboard.down("s");
    await quiet(page, f.sends);
    await page.keyboard.up("w");
    await page.keyboard.up("s");
    await quiet(page, f.sends);
    expect(
      f.sends.every((s) => (s.setpoint?.linearMps?.x ?? 0) >= 0),
    ).toBeTruthy();
  } finally {
    await f.close();
  }
});
test("forward-only gamepad ignores reverse and keeps turn rate within rolling radius", async ({
  page,
}) => {
  const f = await fixture(page, true);
  try {
    await enableNeutral(page, f);
    await sample(page, 1, 1, true);
    await quiet(page, f.sends);
    expect(f.sends).toHaveLength(0);
    await sample(page, -1, -1, true);
    await expect.poll(() => f.sends.length).toBeGreaterThan(0);
    for (const s of f.sends) {
      const x = s.setpoint?.linearMps?.x ?? 0,
        yaw = s.setpoint?.angularRadps?.z ?? 0;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(Math.abs(yaw)).toBeLessThanOrEqual(x / 0.86 + 1e-9);
    }
    await sample(page, 1, 0, true);
    await quiet(page, f.sends);
  } finally {
    await f.close();
  }
});

for (const [label, mode] of [
  ["Mission", 3],
  ["AI", 4],
] as const) {
  test(`${label} never accepts keyboard/gamepad even with RC off`, async ({
    page,
  }) => {
    const f = await fixture(page);
    try {
      const keyboard = page.getByRole("button", {
        name: "Enable keyboard control",
        exact: true,
      });
      await expect(keyboard).toBeEnabled();
      f.snapshot.state.mode.operatingMode = mode;
      await expect(keyboard).toBeDisabled();
      await expect(f.enable).toBeDisabled();
      await sample(page, 0, -1, true);
      await quiet(page, f.sends);
      expect(f.sends).toHaveLength(0);
      f.snapshot.state.mode.operatingMode = 2;
      await expect(keyboard).toBeEnabled();
      await expect(f.enable).toBeEnabled();
      expect(f.sends).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
}

for (const stale of [false, true]) {
  test(`unknown or stale RC proof blocks manual input (${stale ? "stale" : "unknown"})`, async ({
    page,
  }) => {
    const f = await fixture(page);
    try {
      const keyboard = page.getByRole("button", {
        name: "Enable keyboard control",
        exact: true,
      });
      await expect(keyboard).toBeEnabled();
      f.snapshot.state.mode.rc.linkState = stale ? 1 : 0;
      f.snapshot.state.mode.rc.linkStateFresh = !stale;
      await expect(keyboard).toBeDisabled();
      await expect(f.enable).toBeDisabled();
      await sample(page, 0, -1, true);
      await quiet(page, f.sends);
      expect(f.sends).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
}

for (const forwardOnly of [false, true]) {
  test(`keyboard reverse capability, setpoint and indicator (forwardOnly=${forwardOnly})`, async ({
    page,
  }) => {
    const f = await fixture(page, forwardOnly);
    try {
      await page
        .getByRole("button", { name: "Enable keyboard control", exact: true })
        .click();
      const chip = page.getByText("R · Reversing", { exact: true });
      const legend = page.locator(".teleop-panel .mono");
      if (forwardOnly) await expect(legend).not.toContainText("Reverse");
      else await expect(legend).toContainText("S/↓ Reverse");
      const before = f.allSetpoints.length;
      await page.keyboard.down("s");
      await expect.poll(() => f.allSetpoints.length).toBeGreaterThan(before);
      if (forwardOnly) {
        await quiet(page, f.sends);
        expect(
          f.allSetpoints
            .slice(before)
            .every((r) => r.setpoint?.linearMps?.x === 0),
        ).toBe(true);
        await expect(chip).toHaveCount(0);
      } else {
        await expect
          .poll(() => f.sends.at(-1)?.setpoint?.linearMps?.x)
          .toBeLessThan(0);
        await expect(chip).toBeVisible();
        await expect(chip.locator("..")).toHaveAttribute("aria-live", "polite");
        await page.keyboard.down("a");
        await expect
          .poll(() => f.sends.at(-1)?.setpoint?.angularRadps?.z)
          .toBeGreaterThan(0);
        await page.keyboard.up("a");
        await page.keyboard.down("w");
        await expect(chip).toHaveCount(0);
        await expect
          .poll(() => f.allSetpoints.at(-1)?.setpoint?.linearMps?.x)
          .toBe(0);
        await page.keyboard.up("w");
        await expect(chip).toBeVisible();
      }
      await page.keyboard.up("s");
      await expect(chip).toHaveCount(0);
      if (!forwardOnly) {
        await page.keyboard.down("ArrowDown");
        await expect(chip).toBeVisible();
        await page.keyboard.up("ArrowDown");
        await expect(chip).toHaveCount(0);
      }
      expect(f.errors).toEqual([]);
    } finally {
      await f.close();
    }
  });
}
