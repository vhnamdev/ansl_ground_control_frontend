import { test, expect } from "@playwright/test";
import { create } from "@bufbuild/protobuf";
import { TeleopSession } from "../src/lib/backend/teleop";
import { LeaseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import { ControlCapabilitySchema } from "../src/gen/orgcs/urp/v1/identity_pb";
import type { BackendApi } from "../src/lib/backend/api";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const capability = () =>
  create(ControlCapabilitySchema, {
    kind: 1,
    frame: 4,
    allowedModes: ["MANUAL"],
    setpointTimeoutMs: 500,
    limits: { maxLinearXMps: 1, maxAngularZRadps: 0.5 },
  });
function fixture(readEpoch = () => 1n) {
  let sent = 0;
  let moving = 0;
  const errors: unknown[] = [];
  const lease = create(LeaseSchema, {
    robotId: "isolated-h-unit",
    leaseId: "isolated-lease",
    operatorId: "isolated-member",
    renewIntervalMs: 3000,
  });
  const control = {
    acquireLease: async () => ({
      lease,
      serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
    }),
    renewLease: async () => ({
      lease,
      serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
    }),
    releaseLease: async () => ({}),
    sendSetpoint: async (request?: {
      setpoint?: { linearMps?: { x?: number }; angularRadps?: { z?: number } };
    }) => {
      sent++;
      if (request?.setpoint?.linearMps?.x || request?.setpoint?.angularRadps?.z)
        moving++;
      return {};
    },
  };
  const session = new TeleopSession(
    control as unknown as BackendApi["control"],
    lease.robotId,
    () => true,
    (e) => errors.push(e),
    undefined,
    readEpoch,
  );
  return {
    session,
    control,
    errors,
    count: () => sent,
    motionCount: () => moving,
  };
}
test("gamepad updates share one 10Hz loop and expire without samples; stale source cannot restart it", async () => {
  const f = fixture();
  try {
    await f.session.acquire();
    f.session.selectInput("gamepad");
    for (let i = 0; i < 6; i++) {
      f.session.updateGamepad(capability(), { x: 0.2 });
      await wait(25);
    }
    expect(f.count()).toBeLessThanOrEqual(3);
    expect(f.count()).toBeGreaterThan(0);
    f.session.stopInput("keyboard");
    expect(f.session.inputSource).toBe("gamepad");
    await wait(450);
    expect(f.session.inputSource).toBe("none");
    const count = f.count();
    f.session.updateGamepad(capability(), { x: 0.2 });
    await wait(200);
    expect(f.count()).toBe(count);
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "gamepad");
    expect(f.count()).toBe(count);
    expect(f.errors).toEqual([]);
  } finally {
    f.session.dispose();
  }
});
test("nonfinite input is refused before dispatch and stops the source", async () => {
  const f = fixture();
  try {
    await f.session.acquire();
    f.session.selectInput("gamepad");
    f.session.updateGamepad(capability(), { x: NaN });
    expect(f.count()).toBe(0);
    expect(f.session.inputSource).toBe("none");
  } finally {
    f.session.dispose();
  }
});

test("a stalled sender cannot replay a held keyboard input after resuming", async () => {
  const f = fixture();
  try {
    await f.session.acquire();
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    const count = f.motionCount();
    const until = performance.now() + 350;
    while (performance.now() < until) {
      /* simulate a stalled JS event loop */
    }
    await wait(160);
    expect(f.session.inputSource).toBe("none");
    expect(f.motionCount()).toBe(count);
  } finally {
    f.session.dispose();
  }
});

test("renewal loss clears the runtime lease instead of leaving enabled stale authority", async () => {
  const { openTeleop, closeTeleop } = await import("../src/lib/backend/teleop");
  const { useBackend } = await import("../src/lib/backend/store");
  const previous = useBackend.getState();
  const lease = create(LeaseSchema, {
    robotId: "isolated-h-renew",
    leaseId: "isolated-h-renew-lease",
    operatorId: "isolated-member",
    renewIntervalMs: 100,
  });
  const control = {
    acquireLease: async () => ({
      lease,
      serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
    }),
    renewLease: async () => {
      throw new Error("isolated renewal failed");
    },
    releaseLease: async () => ({}),
    sendSetpoint: async () => ({}),
  };
  const session = openTeleop(
    control as unknown as BackendApi["control"],
    lease.robotId,
  );
  try {
    await session.acquire();
    useBackend.setState({ lease });
    await expect
      .poll(() => useBackend.getState().lease, { timeout: 1500 })
      .toBeUndefined();
    expect(useBackend.getState().manualSource).toBe("none");
  } finally {
    closeTeleop(session);
    useBackend.setState(previous, true);
  }
});

test("rolling geometry is rechecked after axis clamping before any RPC", async () => {
  const f = fixture();
  try {
    await f.session.acquire();
    f.session.selectInput("keyboard");
    const c = capability();
    c.limits!.forwardOnly = true;
    c.limits!.minTurnRadiusM = 0.86;
    c.limits!.maxLinearXMps = 0.25;
    f.session.start(c, { x: 10, yaw: 0.3 }, "keyboard");
    expect(f.count()).toBe(0);
    expect(f.session.inputSource).toBe("none");
  } finally {
    f.session.dispose();
  }
});

test("normal keyboard release retains only zero authority until explicit disable", async () => {
  const f = fixture();
  const values: number[] = [];
  f.control.sendSetpoint = async (request?: unknown) => {
    const x = (request as { setpoint?: { linearMps?: { x?: number } } })
      ?.setpoint?.linearMps?.x;
    values.push(x ?? 0);
    return {};
  };
  try {
    await f.session.acquire();
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    await wait(30);
    f.session.stopInput("keyboard");
    await wait(30);
    expect(values[0]).toBe(0.2);
    expect(values.slice(1).every((x) => x === 0)).toBe(true);
    await wait(150);
    expect(values.length).toBeGreaterThanOrEqual(3);
    expect(values.slice(1).every((x) => x === 0)).toBe(true);
    expect(f.session.inputSource).toBe("keyboard");
    f.session.interrupt();
    await wait(30);
    const count = values.length;
    await wait(150);
    expect(values).toHaveLength(count);
  } finally {
    f.session.dispose();
  }
});

test("Enable binds BEGIN and all renewed vectors to one captured receiver epoch and input identity", async () => {
  let epoch = 41n;
  const f = fixture(() => epoch);
  const sends: {
    inputSessionId: string;
    inputBegin?: boolean;
    inputEnd?: boolean;
    authorityEpoch: bigint;
    inputSequence: bigint;
    inputExpiresAtUnixNs: bigint;
  }[] = [];
  f.control.sendSetpoint = async (request?: unknown) => {
    sends.push((request as { setpoint: (typeof sends)[number] }).setpoint);
    return {};
  };
  try {
    await f.session.acquire();
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    await wait(30);
    f.session.start(capability(), { x: 0.3 }, "keyboard");
    await wait(110);
    expect(sends.length).toBeGreaterThanOrEqual(2);
    expect(sends[0].inputBegin).toBe(true);
    expect(sends.every((sp, i) => sp.inputSequence === BigInt(i + 1))).toBe(
      true,
    );
    expect(
      sends.every(
        (sp) =>
          sp.inputExpiresAtUnixNs > 0n &&
          sp.inputExpiresAtUnixNs <= BigInt(Date.now() + 250) * 1_000_000n,
      ),
    ).toBe(true);
    expect(sends[0].inputSessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(
      sends.every(
        (sp) =>
          sp.inputSessionId === sends[0].inputSessionId &&
          sp.authorityEpoch === 41n,
      ),
    ).toBe(true);
    expect(sends.slice(1).every((sp) => !sp.inputBegin)).toBe(true);
    epoch = 42n;
    await wait(150);
    expect(f.session.inputSource).toBe("none");
    expect(sends.every((sp) => sp.authorityEpoch === 41n)).toBe(true);
    const count = sends.length;
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    await wait(110);
    expect(sends).toHaveLength(count);
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    expect(sends.at(-1)?.authorityEpoch).toBe(42n);
    expect(sends.at(-1)?.inputSessionId).not.toBe(sends[0].inputSessionId);
    expect(sends.at(-1)?.inputBegin).toBe(true);
  } finally {
    f.session.dispose();
  }
});

test("transport timeout discards a held input and cannot renew it after recovery", async () => {
  const f = fixture();
  let calls = 0;
  f.control.sendSetpoint = async () => {
    calls++;
    return await new Promise(() => {});
  };
  try {
    await f.session.acquire();
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    await wait(350);
    expect(f.session.inputSource).toBe("none");
    const count = calls;
    await wait(150);
    expect(calls).toBe(count);
    expect(f.errors).toHaveLength(1);
  } finally {
    f.session.dispose();
  }
});

test("after END a stale epoch cannot enable input and a new epoch never enables it automatically", async () => {
  let epoch = 7n;
  const f = fixture(() => epoch);
  try {
    await f.session.acquire();
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    await wait(20);
    f.session.interrupt();
    expect(f.session.inputEnableReady).toBe(false);
    f.session.selectInput("keyboard");
    expect(f.session.inputSource).toBe("none");
    epoch = 8n;
    expect(f.session.inputEnableReady).toBe(true);
    expect(f.session.inputSource).toBe("none");
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    expect(f.session.inputSource).toBe("keyboard");
  } finally {
    f.session.dispose();
  }
});

test("a browser wall clock far ahead cannot extend the server-bound input deadline", async () => {
  const f = fixture();
  const originalNow = Date.now;
  const deadlines: bigint[] = [];
  f.control.sendSetpoint = async (request?: unknown) => {
    deadlines.push(
      (request as { setpoint: { inputExpiresAtUnixNs: bigint } }).setpoint
        .inputExpiresAtUnixNs,
    );
    return {};
  };
  try {
    await f.session.acquire();
    const serverNow = originalNow();
    Date.now = () => originalNow() + 3_600_000;
    f.session.selectInput("keyboard");
    f.session.start(capability(), { x: 0.2 }, "keyboard");
    expect(deadlines).toHaveLength(1);
    expect(deadlines[0]).toBeLessThanOrEqual(
      BigInt(serverNow + 250) * 1_000_000n,
    );
    expect(deadlines[0]).toBeGreaterThan(BigInt(serverNow) * 1_000_000n);
  } finally {
    Date.now = originalNow;
    f.session.dispose();
  }
});

test("absent, stale or rolled-back server clock anchors cannot enable Web input", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(performance, "now");
  let now = 100;
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => now,
  });
  const f = fixture();
  try {
    const acquire = f.control.acquireLease;
    f.control.acquireLease = async () => ({
      ...(await acquire()),
      serverTimeUnixNs: 0n,
    });
    await f.session.acquire();
    expect(f.session.inputEnableReady).toBe(false);
    f.session.selectInput("keyboard");
    expect(f.session.inputSource).toBe("none");
    f.control.acquireLease = acquire;
    await f.session.acquire();
    expect(f.session.inputEnableReady).toBe(true);
    now += 10_000;
    expect(f.session.inputEnableReady).toBe(false);
    now = 99;
    expect(f.session.inputEnableReady).toBe(false);
  } finally {
    f.session.dispose();
    if (descriptor) Object.defineProperty(performance, "now", descriptor);
    else Reflect.deleteProperty(performance, "now");
  }
});
