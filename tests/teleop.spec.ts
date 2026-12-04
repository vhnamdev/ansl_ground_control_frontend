import { test, expect } from "@playwright/test";
import { create } from "@bufbuild/protobuf";
import { TeleopSession } from "../src/lib/backend/teleop";
import { LeaseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import { ControlCapabilitySchema } from "../src/gen/orgcs/urp/v1/identity_pb";
import type { BackendApi } from "../src/lib/backend/api";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
test("dead-man sends current bounded setpoints at 10 Hz and stops immediately; release is idempotent", async () => {
  const sends: unknown[] = [];
  let released = 0;
  let safe = true;
  const lease = create(LeaseSchema, {
    leaseId: "lease",
    robotId: "test",
    renewIntervalMs: 10000,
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
    sendSetpoint: async (request: unknown) => {
      sends.push(request);
      return {};
    },
    releaseLease: async () => {
      released++;
      return {};
    },
  } as unknown as BackendApi["control"];
  const session = new TeleopSession(
    control,
    "test",
    () => safe,
    () => {},
  );
  await session.acquire();
  const cap = create(ControlCapabilitySchema, {
    kind: 1,
    frame: 4,
    limits: { maxLinearXMps: 0.5, maxAngularZRadps: 0.2 },
  });
  session.start(cap, { x: 10, yaw: -10 });
  await sleep(230);
  session.stop();
  const count = sends.length;
  expect(count).toBeGreaterThanOrEqual(2);
  await sleep(180);
  expect(sends).toHaveLength(count);
  expect(sends[0]).toMatchObject({
    leaseId: "lease",
    setpoint: {
      frame: 4,
      linearMps: { x: 0.5, y: 0, z: 0 },
      angularRadps: { z: -0.2 },
    },
  });
  safe = false;
  session.start(cap, { x: 0.2 });
  await sleep(110);
  expect(sends).toHaveLength(count);
  await session.release();
  await session.release();
  expect(released).toBe(1);
  session.dispose();
});
test("lease loss and renewal failure stop the send loop; no automatic setpoint retry", async () => {
  let sends = 0;
  let errors = 0;
  let failRenew = false;
  const lease = create(LeaseSchema, {
    leaseId: "lease",
    robotId: "test",
    renewIntervalMs: 100,
  });
  const control = {
    acquireLease: async () => ({
      lease,
      serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
    }),
    renewLease: async () => {
      if (failRenew) throw new Error("lease lost");
      return { lease, serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n };
    },
    sendSetpoint: async (request: { setpoint?: { inputEnd?: boolean } }) => {
      if (request.setpoint?.inputEnd) return {};
      sends++;
      throw new Error("dropped packet");
    },
    releaseLease: async () => ({}),
  } as unknown as BackendApi["control"];
  const session = new TeleopSession(
    control,
    "test",
    () => true,
    () => {
      errors++;
    },
  );
  await session.acquire();
  const cap = create(ControlCapabilitySchema, {
    kind: 1,
    frame: 4,
    limits: { maxLinearXMps: 1 },
  });
  session.start(cap, { x: 0.1 });
  await sleep(30);
  expect(sends).toBe(1);
  session.reconcile(undefined);
  await sleep(140);
  expect(sends).toBe(1);
  await session.acquire();
  failRenew = true;
  session.start(cap, { x: 0.1 });
  await sleep(170);
  const after = sends;
  await sleep(130);
  expect(sends).toBe(after);
  expect(errors).toBeGreaterThan(0);
  session.dispose();
});

test("failed-precondition on a setpoint clears authority and never resends that input", async () => {
  const { ConnectError, Code } = await import("@connectrpc/connect");
  let sends = 0;
  const lease = create(LeaseSchema, {
    leaseId: "lease",
    robotId: "test",
    renewIntervalMs: 10000,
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
    sendSetpoint: async (request: { setpoint?: { inputEnd?: boolean } }) => {
      if (request.setpoint?.inputEnd) return {};
      sends++;
      throw new ConnectError("lease expired", Code.FailedPrecondition);
    },
    releaseLease: async () => ({}),
  } as unknown as BackendApi["control"];
  const session = new TeleopSession(
    control,
    "test",
    () => true,
    () => {},
  );
  await session.acquire();
  session.start(
    create(ControlCapabilitySchema, {
      kind: 1,
      frame: 4,
      limits: { maxLinearXMps: 1 },
    }),
    { x: 0.1 },
  );
  await sleep(240);
  expect(sends).toBe(1);
  session.dispose();
});
