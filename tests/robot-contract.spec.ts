import { useBackend } from "../src/lib/backend/store";
import { TeleopSession, teleopSafe } from "../src/lib/backend/teleop";
import { StateSnapshotSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { LeaseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import { PrincipalSchema } from "../src/gen/orgcs/api/v1/identity_service_pb";
import { test, expect } from "@playwright/test";
import { create } from "@bufbuild/protobuf";
import {
  RobotSchema,
  WatchFleetResponseSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import {
  CapabilitySetSchema,
  CommandKind,
} from "../src/gen/orgcs/urp/v1/identity_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
  WatchControlResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import {
  capabilityProblems,
  commandCapability,
  commandAllowedInMode,
  supportsMissions,
} from "../src/lib/robot-contract";
import { stubBackend, binary, login } from "./backend-stub";
import { openStreams } from "./open-streams";

const capabilities = () =>
  create(CapabilitySetSchema, {
    controls: [
      {
        kind: 1,
        frame: 4,
        setpointTimeoutMs: 500,
        limits: { maxLinearXMps: 1, maxAngularZRadps: 0.5 },
        allowedModes: ["MANUAL"],
      },
      { kind: 5 },
    ],
    modes: ["MANUAL", "HOLD"],
    missions: { supported: true, itemKinds: [1], maxItems: 100 },
  });

test("UGV USV UAV share explicit capability semantics; type and extensions never imply support", () => {
  for (const vehicleType of [1, 2, 3]) {
    const r = create(RobotSchema, { vehicleType });
    expect(commandCapability(r, CommandKind.ARM)).toBeUndefined();
    expect(supportsMissions(r)).toBe(false);
    r.capabilities = capabilities();
    expect(commandCapability(r, CommandKind.ARM)).toBeDefined();
    expect(
      commandAllowedInMode(r, CommandKind.VELOCITY_SETPOINT, "MANUAL"),
    ).toBe(true);
    expect(commandAllowedInMode(r, CommandKind.VELOCITY_SETPOINT, "HOLD")).toBe(
      false,
    );
    expect(supportsMissions(r)).toBe(true);
    r.capabilities = create(CapabilitySetSchema, {
      controls: [{ kind: 999 as CommandKind }],
    });
    expect(capabilityProblems(r.capabilities)).toEqual([]);
    expect(commandCapability(r, CommandKind.ARM)).toBeUndefined();
    expect(commandCapability(r, 999 as CommandKind)).toBeUndefined();
  }
});

test("invalid or ambiguous declarations cannot enable controls", () => {
  const mutations = [
    (c: ReturnType<typeof capabilities>) => {
      c.controls.push(c.controls[0]);
    },
    (c: ReturnType<typeof capabilities>) => {
      c.controls[0].limits = undefined;
    },
    (c: ReturnType<typeof capabilities>) => {
      c.controls[0].limits!.maxLinearXMps = -1;
    },
    (c: ReturnType<typeof capabilities>) => {
      c.controls[0].limits!.maxLinearXMps = NaN;
    },
    (c: ReturnType<typeof capabilities>) => {
      c.controls[0].setpointTimeoutMs = 0;
    },
    (c: ReturnType<typeof capabilities>) => {
      c.controls[0].frame = 1;
    },
    (c: ReturnType<typeof capabilities>) => {
      c.controls[0].allowedModes = ["UNDECLARED"];
    },
    (c: ReturnType<typeof capabilities>) => {
      c.missions!.itemKinds = [];
    },
  ];
  for (const mutate of mutations) {
    const c = capabilities();
    mutate(c);
    expect(capabilityProblems(c).length).toBeGreaterThan(0);
    expect(
      commandCapability(
        create(RobotSchema, { capabilities: c }),
        CommandKind.ARM,
      ),
    ).toBeUndefined();
  }
});

test("capabilities tab shows identity limits and observation-only status per robot", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view"], {
    extraRobots: [
      {
        robotId: "observer",
        displayName: "OBSERVER",
        vehicleType: 2,
        lat: 21,
        lng: 105,
      },
    ],
  });
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await page.getByRole("button", { name: "Capabilities", exact: true }).click();
  const contract = page.getByRole("region", {
    name: "Robot capabilities",
    exact: true,
  });
  await expect(contract).toContainText("VELOCITY_SETPOINT");
  await expect(contract).toContainText("BODY_FLU");
  await expect(contract).toContainText("500 ms");
  await expect(contract).toContainText("SIM");
  await page
    .getByRole("button", { name: "Select OBSERVER", exact: true })
    .click();
  await page.getByRole("button", { name: "Capabilities", exact: true }).click();
  await expect(contract).toContainText("Observation only");
  await expect(contract).toContainText("USV");
  await expect(contract).not.toContainText("VELOCITY_SETPOINT");
});

test("capability removal while ARM confirmation is open prevents command delivery", async ({
  page,
}) => {
  let leased = false;
  const lease = {
    leaseId: "contract-lease",
    robotId: "api-ugv",
    operatorId: "user-test",
    renewIntervalMs: 3000,
  };
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: 2,
    ownerSubject: "user-test",
    capabilities: capabilities(),
  });
  const stub = await stubBackend(
    page,
    [
      "robot.view",
      "robot.create",
      "control.lease",
      "control.command",
      "control.stop",
    ],
    {
      ownerSubject: "user-test",
      controls: [5],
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
          leased = false;
          return Buffer.alloc(0);
        },
      },
    },
  );
  const close = await openStreams(page, () => ({
    WatchFleet: binary(WatchFleetResponseSchema, {
      event: { case: "upsert", value: robot },
    }),
    WatchTelemetry: binary(WatchTelemetryResponseSchema, {
      update: {
        case: "state",
        value: {
          robotId: robot.robotId,
          freshness: 1,
          ageMs: 0n,
          state: { mode: { mode: "HOLD", armed: false } },
        },
      },
    }),
    WatchControl: binary(WatchControlResponseSchema, {
      event: {
        case: "lease",
        value: { robotId: robot.robotId, lease: leased ? lease : undefined },
      },
    }),
  }));
  try {
    await login(page, "member1");
    await page
      .getByRole("toolbar", { name: "Map overlays" })
      .getByRole("button", { name: "Health", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Acquire control", exact: true })
      .click();
    await page.getByRole("button", { name: "Arm", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    robot.capabilities!.controls = [];
    await expect(
      page.getByRole("button", { name: "Arm", exact: true }),
    ).toHaveCount(0);
    await dialog
      .getByRole("button", { name: "Confirm", exact: true })
      .click({ delay: 1100 });
    await expect(
      page.getByRole("alert").filter({
        hasText: "Robot capabilities or control authority changed.",
      }),
    ).toContainText("Robot capabilities or control authority changed.");
    expect(stub.commands).toHaveLength(0);
  } finally {
    await page.close();
    await close();
  }
});

test("teleop stops its send loop when current velocity limits change", async () => {
  const previous = useBackend.getState();
  const id = "contract-loop";
  const robot = create(RobotSchema, {
    robotId: id,
    ownerSubject: "member",
    enabled: true,
    connectivity: 2,
    capabilities: capabilities(),
  });
  robot.capabilities!.operatingModePolicy = 1;
  const lease = create(LeaseSchema, {
    leaseId: "loop-lease",
    robotId: id,
    operatorId: "member",
    renewIntervalMs: 3000,
  });
  let sends = 0;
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
    sendSetpoint: async () => {
      sends++;
      return {};
    },
  };
  const session = new TeleopSession(
    control as unknown as import("../src/lib/backend/api").BackendApi["control"],
    id,
    (cap) => teleopSafe(id, cap),
    () => {},
  );
  useBackend.setState({
    registry: { [id]: robot },
    principal: create(PrincipalSchema, {
      subject: "member",
      roles: ["member"],
      permissions: ["control.command"],
    }),
    lease,
    connected: { fleet: true, control: true, telemetry: true },
    arrivals: { [id]: performance.now() },
    snapshots: {
      [id]: create(StateSnapshotSchema, {
        robotId: id,
        freshness: 1,
        ageMs: 0n,
        state: {
          control: { manualAuthorityEpoch: 1n },
          mode: {
            armed: true,
            mode: "MANUAL",
            operatingMode: 2,
            rc: { linkState: 1, linkStateFresh: true },
          },
        },
      }),
    },
  });
  try {
    await session.acquire();
    session.start(robot.capabilities!.controls[0], { x: 0.8 });
    expect(sends).toBe(1);
    const replacement = create(RobotSchema, {
      ...robot,
      capabilities: capabilities(),
    });
    replacement.capabilities!.operatingModePolicy = 1;
    replacement.capabilities!.controls[0].limits!.maxLinearXMps = 0.2;
    useBackend.setState({ registry: { [id]: replacement } });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(sends).toBe(1);
  } finally {
    await session.release();
    useBackend.setState(previous);
  }
});
