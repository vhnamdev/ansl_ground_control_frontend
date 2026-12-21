import { test, expect, type Page } from "@playwright/test";
import { fromBinary, type MessageInitShape } from "@bufbuild/protobuf";
import {
  GetLeaseRequestSchema,
  GetLeaseResponseSchema,
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
  ListEligibleOperatorsResponseSchema,
  TransferLeaseRequestSchema,
  TransferLeaseResponseSchema,
  WatchControlResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import {
  InterpretResponseSchema,
  StartSessionResponseSchema,
  PostEventResponseSchema,
  RecordApprovalRequestSchema,
  RecordApprovalResponseSchema,
} from "../src/gen/orgcs/api/v1/team_service_pb";
import { ListRobotEventsResponseSchema } from "../src/gen/orgcs/api/v1/audit_service_pb";
import {
  CreateMissionRequestSchema,
  CreateMissionResponseSchema,
  IssueSeverity,
} from "../src/gen/orgcs/api/v1/mission_service_pb";
import {
  WatchTelemetryResponseSchema,
  StateSnapshotSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { stubBackend, login, binary, type StubOptions } from "./backend-stub";
import { openStreams } from "./open-streams";

// GUI review 2026-12-20, gaps round 2: N hand-over + approval audit, Q link type + lost-link, I several scouts.
const SHOTS =
  "/tmp/claude-1000/-home-ansl-hoang-nam-workplace-ansl-ground-control/deeb1a1a-fe82-4e28-adae-f2a8d9adedc6/scratchpad/gui-review/shots";
const driver = [
  "robot.view",
  "media.view",
  "alert.view",
  "mission.view",
  "control.stop",
  "fleet.maintain",
  "robot.create",
  "robot.share",
  "mission.edit",
  "mission.publish",
  "mission.upload",
  "control.lease",
  "control.command",
];
const extra = [
  {
    robotId: "api-uav",
    displayName: "API UAV",
    vehicleType: 3,
    lat: 21.0295,
    lng: 105.8535,
    valid: true,
  },
  {
    robotId: "api-boat",
    displayName: "API BOAT",
    vehicleType: 2,
    lat: 21.0285,
    lng: 105.8525,
    valid: true,
  },
];
const lease = (robotId: string, operatorId: string, operatorName: string) => ({
  leaseId: `L-${robotId}`,
  robotId,
  operatorId,
  operatorName,
  renewIntervalMs: 3000,
  expiresAt: { seconds: BigInt(Math.floor(Date.now() / 1000) + 600), nanos: 0 },
});
async function tiles(page: Page) {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      path: "tests/fixtures/map-tile.png",
      headers: { "access-control-allow-origin": "*" },
    }),
  );
}
async function shot(page: Page, name: string) {
  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/gaps2-${name}-${w}.png` });
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
}
const state = (
  robotId: string,
  lat: number,
  lng: number,
): MessageInitShape<typeof StateSnapshotSchema> => ({
  robotId,
  freshness: 1,
  ageMs: 300n,
  state: {
    header: { robotId, sessionId: "t", sequence: 1n },
    mode: { mode: "HOLD", operatingMode: 2, armed: false },
    battery: { availability: 1, percent: 70 },
    quality: 3,
    satellites: 12,
    positionValid: true,
    position: { latitudeDeg: lat, longitudeDeg: lng },
  },
});
type Link = NonNullable<
  NonNullable<
    MessageInitShape<typeof WatchTelemetryResponseSchema>["update"] & {
      case: "health";
    }
  >["value"]
>;
/** One state per robot plus the given health reports, served round robin. */
function streams(ids: string[], health: Record<string, unknown> = {}) {
  const items: MessageInitShape<typeof WatchTelemetryResponseSchema>[] = [
    ...ids.map((id, i) => ({
      update: {
        case: "state" as const,
        value: state(id, 21.029 + i * 0.0006, 105.853 + i * 0.0006),
      },
    })),
    ...Object.entries(health).map(([robotId, link]) => ({
      update: {
        case: "health" as const,
        value: { robotId, health: { link } } as unknown as Link,
      },
    })),
  ];
  let i = 0;
  return (method?: string) => ({
    WatchFleet: binary(WatchFleetResponseSchema, {}),
    WatchControl: binary(WatchControlResponseSchema, {}),
    ...(method === "WatchTelemetry"
      ? {
          WatchTelemetry: binary(
            WatchTelemetryResponseSchema,
            items[i++ % items.length],
          ),
        }
      : {}),
  });
}
const card = (page: Page, n: string) =>
  page.locator(".map-robot-card").filter({ hasText: n });

async function handOverRig(page: Page, operators: object[]) {
  await tiles(page);
  const transfers: { leaseId: string; toSubject: string; reason: string }[] =
    [];
  let holder = { id: "user-test", name: "member" };
  await stubBackend(page, driver, {
    extraRobots: extra,
    ownerSubject: "user-test",
    handlers: {
      GetLease: (b) => {
        const id = fromBinary(GetLeaseRequestSchema, b).robotId;
        return id === "api-boat"
          ? binary(GetLeaseResponseSchema, {
              lease: lease(id, holder.id, holder.name),
            })
          : Buffer.alloc(0);
      },
      ListEligibleOperators: () =>
        binary(ListEligibleOperatorsResponseSchema, { operators } as never),
      TransferLease: (b) => {
        const req = fromBinary(TransferLeaseRequestSchema, b);
        transfers.push({
          leaseId: req.leaseId,
          toSubject: req.toSubject,
          reason: req.reason,
        });
        holder = { id: req.toSubject, name: "Kim" };
        return binary(TransferLeaseResponseSchema, {
          lease: { ...lease("api-boat", holder.id, "Kim"), leaseId: "L-new" },
        });
      },
    },
  });
  await openStreams(page, streams(["api-ugv", "api-uav", "api-boat"]));
  await login(page);
  return transfers;
}

test("N: hand over lists eligible operators, calls TransferLease and the chip shows the new holder", async ({
  page,
}) => {
  const transfers = await handOverRig(page, [
    { subject: "user-kim", displayName: "Kim" },
    { subject: "user-lee", displayName: "Lee" },
  ]);
  const boat = card(page, "API BOAT");
  await expect(boat.locator(".holder-chip")).toContainText("You");
  await boat.getByRole("button", { name: "Hand over API BOAT" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await expect(dialog).toContainText("Kim");
  await expect(dialog).toContainText("Lee");
  const go = dialog.getByRole("button", { name: "Hand over", exact: true });
  await expect(go).toBeDisabled();
  await dialog.getByRole("radio", { name: "Kim" }).check();
  await dialog.getByLabel("Reason (optional)").fill("shift change");
  await shot(page, "handover-dialog");
  await go.click(); // a single click: nothing moves
  await expect.poll(() => transfers.length).toBe(1);
  expect(transfers[0]).toEqual({
    leaseId: "L-api-boat",
    toSubject: "user-kim",
    reason: "shift change",
  });
  await expect(dialog).toHaveCount(0);
  await expect(boat.locator(".holder-chip")).toContainText("Kim");
  await expect(boat.getByRole("button", { name: /Release/ })).toHaveCount(0);
  await expect(page.getByText("Control handed to Kim")).toBeVisible();
  // The fleet dock rows offer it too.
  await page
    .getByRole("button", { name: "Fleet missions", exact: true })
    .click();
  await expect(
    page.locator(".fleet-dock-row").filter({ hasText: "API UAV" }),
  ).toBeVisible();
});

test("N: an empty operator list says no other operator can take the robot", async ({
  page,
}) => {
  const transfers = await handOverRig(page, []);
  await card(page, "API BOAT")
    .getByRole("button", { name: "Hand over API BOAT" })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("No other operator can take this robot");
  await expect(
    dialog.getByRole("button", { name: "Hand over", exact: true }),
  ).toBeDisabled();
  expect(transfers).toHaveLength(0);
});

test("N: approving the plan records the approval with the session, proposal and robot ids", async ({
  page,
}) => {
  await tiles(page);
  const approvals: { s: string; p: string[]; r: string[]; o: string }[] = [];
  const handlers: StubOptions["handlers"] = {
    AcquireLease: (b) =>
      binary(AcquireLeaseResponseSchema, {
        lease: lease(
          fromBinary(GetLeaseRequestSchema, b).robotId,
          "user-test",
          "member",
        ),
        serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
      }),
    RenewLease: () =>
      binary(RenewLeaseResponseSchema, {
        lease: lease("api-ugv", "user-test", "member"),
      }),
    GetLease: () => Buffer.alloc(0),
    ReleaseLease: () => Buffer.alloc(0),
    StartSession: () =>
      binary(StartSessionResponseSchema, { sessionId: "s-1" }),
    Interpret: () =>
      binary(InterpretResponseSchema, {
        reply: "Two tasks ready",
        outcome: "call",
        proposals: [
          { id: "a", tool: "hold", robotId: "api-ugv", args: {} },
          { id: "b", tool: "hold", robotId: "api-uav", args: {} },
        ],
      }),
    PostEvent: () => binary(PostEventResponseSchema, {}),
    ListRobotEvents: () =>
      binary(ListRobotEventsResponseSchema, { events: [] }),
    RecordApproval: (b) => {
      const r = fromBinary(RecordApprovalRequestSchema, b);
      approvals.push({
        s: r.sessionId,
        p: r.proposalIds,
        r: r.robotIds,
        o: r.planOptionId,
      });
      return binary(RecordApprovalResponseSchema, {});
    },
  };
  const stub = await stubBackend(page, driver, {
    ownerSubject: "user-test",
    controls: [2],
    extraRobots: [{ ...extra[0], missionCapable: true }],
    handlers,
  });
  await openStreams(page, streams(["api-ugv", "api-uav"]));
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("button", { name: /Team robots/ }).click();
  await page.getByRole("checkbox", { name: "API ROBOT" }).check();
  await page.getByRole("checkbox", { name: "API UAV" }).check();
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await page.locator(".team-details > summary").click();
  await page
    .getByRole("checkbox", { name: "AI sends tasks itself (no Send)" })
    .uncheck();
  await page.locator(".team-details > summary").click();
  await page.getByLabel("Team command").fill("hold everyone");
  await page.getByRole("button", { name: "Interpret" }).click();
  expect(approvals).toHaveLength(0);
  await page
    .getByRole("button", { name: /Approve and start/ })
    .click({ delay: 1100 });
  await expect
    .poll(() => stub.commands.filter((c) => c.command.case === "hold").length)
    .toBe(2);
  await expect.poll(() => approvals.length).toBe(1);
  expect(approvals[0].s).toBe("s-1");
  expect(approvals[0].p.sort()).toEqual(["a", "b"]);
  expect(approvals[0].r.sort()).toEqual(["api-uav", "api-ugv"]);
  expect(approvals[0].o).toBe("");
});

test("Q: link row shows type and SSID, the expanded card the lost-link policy, unknown stays a dash", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, { extraRobots: extra });
  await openStreams(
    page,
    streams(["api-ugv", "api-uav", "api-boat"], {
      "api-ugv": {
        linkType: "wifi",
        interfaceName: "wlan0",
        networkName: "Lab-AP",
        rttMs: 40,
        lostLink: {
          edgeAction: "hold",
          edgeTimeoutMs: 0,
          edgeDescription: "Edge holds position",
          px4Params: [
            { name: "NAV_RCL_ACT", value: 1, label: "Hold/Loiter" },
            { name: "COM_RCL_EXCEPT", value: 3, label: "Mission/Offboard" },
          ],
        },
      },
      "api-boat": { linkType: "lte_tether" },
    }),
  );
  await login(page);
  await expect(card(page, "API ROBOT").locator(".link-type")).toHaveText(
    "Wi-Fi · Lab-AP",
  );
  await expect(card(page, "API BOAT").locator(".link-type")).toHaveText(
    "LTE tether",
  );
  await expect(card(page, "API UAV").locator(".link-type")).toHaveText("—");
  await card(page, "API ROBOT").getByRole("button", { name: "Expand" }).click();
  const detail = card(page, "API ROBOT");
  await expect(detail).toContainText("Web link lost: edge holds (immediately)");
  await expect(detail).toContainText(
    "RC lost: PX4 Hold/Loiter (NAV_RCL_ACT=1), except in Mission/Offboard (COM_RCL_EXCEPT=3)",
  );
  // PX4 did not answer NAV_DLL_ACT: unknown, not guessed.
  await expect(detail).toContainText("Data link lost: unknown");
  await shot(page, "link-expanded");
  await detail.scrollIntoViewIfNeeded();
  await detail.screenshot({ path: `${SHOTS}/gaps2-link-card.png` });
  await card(page, "API UAV").getByRole("button", { name: "Expand" }).click();
  await expect(card(page, "API UAV")).toContainText(
    "Lost-link action: unknown",
  );
  // Status strip of the selected robot carries the type in its tooltip.
  await card(page, "API ROBOT")
    .getByRole("button", { name: "Select API ROBOT" })
    .click();
  await expect(page.locator(".strip-link")).toHaveAttribute(
    "title",
    /Link: Wi-Fi · Lab-AP/,
  );
});

test("I: two UAV scouts both fly over the goal at different altitudes", async ({
  page,
}) => {
  await tiles(page);
  const created: { robotId: string; alts: number[] }[] = [];
  const grant = (robotId: string) => ({
    lease: lease(robotId, "user-test", "member"),
    serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
  });
  const robots = [
    ["g1", "G ONE", 1, 21.0],
    ["g2", "G TWO", 1, 20.99996],
    ["u1", "SCOUT ONE", 3, 21.0003],
    ["u2", "SCOUT TWO", 3, 21.0004],
  ] as const;
  await stubBackend(page, ["robot.view", "mission.view", "control.command"], {
    ownerSubject: "user-test",
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: robots.map(([robotId, displayName, vehicleType, lat]) => ({
      robotId,
      displayName,
      vehicleType,
      lat,
      lng: 105.0,
      missionCapable: true,
    })),
    handlers: {
      AcquireLease: (b) =>
        binary(
          AcquireLeaseResponseSchema,
          grant(/g2/.test(String(b)) ? "g2" : "g1"),
        ),
      RenewLease: () => binary(RenewLeaseResponseSchema, grant("g1")),
      StartSession: () =>
        binary(StartSessionResponseSchema, { sessionId: "s-1" }),
      CreateMission: (b) => {
        const req = fromBinary(CreateMissionRequestSchema, b);
        created.push({
          robotId: req.plan?.robotId ?? "",
          alts: (req.plan?.items ?? []).map((i) => i.position?.altitudeM ?? 0),
        });
        // Stop before publish and upload: the request already carries the altitudes.
        return binary(CreateMissionResponseSchema, {
          mission: {
            missionId: "draft",
            revision: 1,
            plan: req.plan,
            lastValidation: {
              valid: false,
              issues: [{ message: "stop", severity: IssueSeverity.ERROR }],
            },
          },
        });
      },
    },
  });
  const msgs = robots.flatMap(([id, , , lat]) => [
    binary(WatchTelemetryResponseSchema, {
      update: {
        case: "state",
        value: {
          robotId: id,
          freshness: 1,
          ageMs: 25n,
          state: {
            header: { robotId: id, sessionId: "t", sequence: 1n },
            position: { latitudeDeg: lat, longitudeDeg: 105.0 },
            positionValid: true,
            battery: { availability: 1, percent: 80 },
            headingDeg: 0,
            quality: 3,
            mode: { mode: "MANUAL", operatingMode: 2, armed: true },
          },
        },
      },
    }),
    binary(WatchTelemetryResponseSchema, {
      update: {
        case: "health",
        value: {
          robotId: id,
          health: {
            adapters: [{ name: "nav_source", healthy: true, message: "gps" }],
          },
        },
      },
    }),
  ]);
  let n = 0;
  await openStreams(page, (method) => ({
    WatchFleet: binary(WatchFleetResponseSchema, {}),
    WatchControl: binary(WatchControlResponseSchema, {}),
    ...(method === "WatchTelemetry"
      ? { WatchTelemetry: msgs[n++ % msgs.length] }
      : {}),
  }));
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  // The Swarm section loads lazily: wait for its route before using its controls.
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  await page.getByRole("button", { name: /Swarm robots/ }).click();
  await page.getByRole("checkbox", { name: "G ONE" }).check();
  await page.getByRole("checkbox", { name: "G TWO" }).check();
  await page.getByRole("checkbox", { name: "SCOUT ONE" }).check();
  await page.getByRole("checkbox", { name: "SCOUT TWO" }).check();
  // Both UAVs are scouts, numbered in pick order; neither replaced the other.
  await expect(page.locator(".robot-picker-tag")).toHaveText(["S1", "S2"]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".swarm-robot")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Follow the leader", exact: true })
    .click();
  await page.locator(".swarm-parameters select").selectOption("g1");
  await expect(page.locator(".swarm-slot-ring")).toHaveText([
    "1",
    "2",
    "S1",
    "S2",
  ]);
  await shot(page, "two-scouts");
  await page.getByRole("button", { name: "Start swarm", exact: true }).click();
  await expect(page.getByRole("list", { name: "Checklist u1" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Checklist u2" })).toBeVisible();
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page
    .getByRole("button", { name: "Confirm start swarm" })
    .click({ delay: 1100 });
  await expect
    .poll(() => created.filter((c) => /^u/.test(c.robotId)).length)
    .toBe(2);
  const alt = (id: string) =>
    new Set(created.find((c) => c.robotId === id)?.alts);
  expect([...alt("u1")]).toEqual([30]);
  expect([...alt("u2")]).toEqual([35]);
});
