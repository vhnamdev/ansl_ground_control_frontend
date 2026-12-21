import { test, expect, type Page } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import {
  GetLeaseRequestSchema,
  GetLeaseResponseSchema,
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import {
  InterpretRequestSchema,
  InterpretResponseSchema,
  StartSessionResponseSchema,
  PostEventResponseSchema,
} from "../src/gen/orgcs/api/v1/team_service_pb";
import { ListRobotEventsResponseSchema } from "../src/gen/orgcs/api/v1/audit_service_pb";
import {
  WatchTelemetryResponseSchema,
  StateSnapshotSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchControlResponseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { stubBackend, login, binary, type StubOptions } from "./backend-stub";
import { openStreams } from "./open-streams";

// GUI review 2026-12, batch 2: N control ownership, P map layers, Q link status, S camera strip,
// T Commander/Operator views, U mission stage strip.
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
    await page.screenshot({ path: `${SHOTS}/batch2-${name}-${w}.png` });
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
}
const state = (
  robotId: string,
  ageMs: bigint,
  lat: number,
  lng: number,
): MessageInitShape<typeof StateSnapshotSchema> => ({
  robotId,
  freshness: 1,
  ageMs,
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
/** Streams: a state per robot plus one LTE health report, round robin. */
function streams(ages: Record<string, bigint>) {
  const items: MessageInitShape<typeof WatchTelemetryResponseSchema>[] = [
    ...Object.entries(ages).map(([id, age], i) => ({
      update: {
        case: "state" as const,
        value: state(id, age, 21.029 + i * 0.0006, 105.853 + i * 0.0006),
      },
    })),
    {
      update: {
        case: "health" as const,
        value: {
          robotId: "api-ugv",
          health: { link: { linkType: "lte", rttMs: 80 } },
        },
      },
    },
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

test("N: holder on cards and dock, release control, audit-friendly single release", async ({
  page,
}) => {
  await tiles(page);
  const released: string[] = [];
  let mine = true;
  await stubBackend(page, driver, {
    extraRobots: extra,
    ownerSubject: "user-test",
    handlers: {
      GetLease: (b) => {
        const id = fromBinary(GetLeaseRequestSchema, b).robotId;
        if (id === "api-uav")
          return binary(GetLeaseResponseSchema, {
            lease: lease(id, "user-kim", "Kim"),
          });
        if (id === "api-boat" && mine)
          return binary(GetLeaseResponseSchema, {
            lease: lease(id, "user-test", "member"),
          });
        return Buffer.alloc(0);
      },
      ReleaseLease: () => {
        released.push("api-boat");
        mine = false;
        return Buffer.alloc(0);
      },
    },
  });
  await login(page);
  const card = (n: string) =>
    page.locator(".map-robot-card").filter({ hasText: n });
  await expect(card("API ROBOT").locator(".holder-chip")).toHaveText(/Free/);
  await expect(card("API UAV").locator(".holder-chip")).toHaveText(/Kim/);
  await expect(card("API BOAT").locator(".holder-chip")).toContainText("You");
  await shot(page, "holder-cards");
  await card("API BOAT")
    .getByRole("button", { name: "Release API BOAT" })
    .click();
  await expect(card("API BOAT").locator(".holder-chip")).toContainText("Free");
  expect(released).toEqual(["api-boat"]);
  // The fleet dock rows carry it too.
  await page
    .getByRole("button", { name: "Fleet missions", exact: true })
    .click();
  await expect(
    page
      .locator(".fleet-dock-row")
      .filter({ hasText: "API UAV" })
      .locator(".holder-chip"),
  ).toContainText("Kim");
  await shot(page, "holder-dock");
});

test("P: layer switches hide maplibre layers and markers and are remembered", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, { extraRobots: extra });
  await login(page);
  const shell = page.locator(".map-shell").first();
  await page.getByRole("button", { name: "Map layers" }).click();
  const box = (n: string) => page.getByRole("checkbox", { name: n });
  await expect(box("Driven paths")).toBeChecked();
  await expect(shell).toHaveAttribute("data-hidden-map-layers", "");
  await box("Driven paths").uncheck();
  await expect(shell).toHaveAttribute(
    "data-hidden-map-layers",
    "trail,trail-casing",
  );
  await box("Planned routes").uncheck();
  await expect(shell).toHaveAttribute(
    "data-hidden-map-layers",
    /route.*plans.*trail/,
  );
  await box("Robots").uncheck();
  await expect(shell).toHaveClass(/hide-robots/);
  await expect(page.locator(".robot-map-marker").first()).toBeHidden();
  await shot(page, "layers-menu");
  await page.reload();
  await page.getByRole("button", { name: "Map layers" }).click();
  await expect(box("Driven paths")).not.toBeChecked();
  await expect(box("Robots")).not.toBeChecked();
  await expect(page.locator(".map-shell").first()).toHaveAttribute(
    "data-hidden-map-layers",
    /trail/,
  );
  await box("Robots").check();
  await expect(page.locator(".robot-map-marker").first()).toBeVisible();
  // Link range is not offered: nothing reports a radio range.
  await expect(page.getByText("Link range")).toHaveCount(0);
});

test("Q: cards show link type, bars, delay and colour by the delay", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, { extraRobots: extra });
  const close = await openStreams(
    page,
    streams({ "api-ugv": 300n, "api-uav": 3000n, "api-boat": 7000n }),
  );
  try {
    await login(page);
    const card = (n: string) =>
      page.locator(".map-robot-card").filter({ hasText: n });
    await expect(card("API ROBOT")).toHaveClass(/link-0/);
    await expect(card("API ROBOT").locator(".link-type")).toHaveText("LTE");
    await expect(card("API ROBOT").locator(".link-delay")).toContainText(
      /\d+ ms/,
    );
    await expect(card("API UAV")).toHaveClass(/link-1/);
    await expect(card("API BOAT")).toHaveClass(/link-2/);
    // Robots that report no link type show a dash, never a guess.
    await expect(card("API UAV").locator(".link-type")).toHaveText("—");
    await card("API UAV").getByRole("button", { name: "Expand" }).click();
    await expect(card("API UAV")).toContainText("Lost-link action: unknown");
    await shot(page, "link-status");
  } finally {
    await close();
  }
});

test("S: one tile per robot with a camera, enlarge, collapse", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, {
    extraRobots: extra,
    cameras: [{ cameraId: "front", name: "Front" }],
  });
  await login(page);
  const strip = page.getByRole("region", { name: "Camera views" });
  // Only the main robot declares a camera in the stub.
  await expect(strip.locator(".camera-tile")).toHaveCount(1);
  await expect(strip.locator(".camera-tile")).toContainText("API ROBOT");
  await expect(strip.locator(".camera-tile .empty-overlay")).toBeVisible();
  await shot(page, "camera-strip");
  await strip.getByRole("button", { name: "Enlarge camera API ROBOT" }).click();
  const big = page.getByRole("dialog", { name: "Camera API ROBOT" });
  await expect(big).toBeVisible();
  await expect(
    page.locator(".map-shell .maplibregl-canvas").first(),
  ).toBeVisible();
  await shot(page, "camera-enlarged");
  await big.getByRole("button", { name: "Close camera" }).click();
  await expect(big).toBeHidden();
  await strip.getByRole("button", { name: /Cameras/ }).click();
  await expect(strip.locator(".camera-tile")).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Camera views" }).locator(".camera-tile"),
  ).toHaveCount(0);
});

test("T: Commander view has no drive controls, STOP stays, choice is remembered", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, {
    extraRobots: extra,
    ownerSubject: "user-test",
    controls: [2],
  });
  await login(page);
  await expect(
    page.getByRole("button", { name: "Control", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".map-control-identity")).toBeVisible();
  await expect(
    page
      .locator(".map-robot-card")
      .first()
      .getByRole("button", { name: /Open control panel/ }),
  ).toBeVisible();
  await shot(page, "view-operator");
  const view = page.getByRole("group", { name: "View" });
  await view.getByRole("button", { name: "Commander" }).click();
  await expect(
    page.getByRole("button", { name: "Control", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".map-control-identity")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Open control panel/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^STOP / })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop all" })).toBeVisible();
  await shot(page, "view-commander");
  await page.reload();
  await expect(view.getByRole("button", { name: "Commander" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await view.getByRole("button", { name: "Operator" }).click();
  await expect(
    page.getByRole("button", { name: "Control", exact: true }),
  ).toBeVisible();
});

type Rig = {
  texts: string[];
  sessions: number;
  detection: boolean;
  issued: number;
};
async function startTeamPage(page: Page, rig: Rig) {
  const handlers: StubOptions["handlers"] = {
    AcquireLease: (b) => {
      const id = fromBinary(GetLeaseRequestSchema, b).robotId;
      return binary(AcquireLeaseResponseSchema, {
        lease: lease(id, "user-test", "member"),
        serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
      });
    },
    RenewLease: () =>
      binary(RenewLeaseResponseSchema, {
        lease: lease("api-ugv", "user-test", "member"),
      }),
    GetLease: () => Buffer.alloc(0),
    ReleaseLease: () => Buffer.alloc(0),
    StartSession: () => {
      rig.sessions++;
      return binary(StartSessionResponseSchema, { sessionId: "s-1" });
    },
    Interpret: (b) => {
      rig.texts.push(fromBinary(InterpretRequestSchema, b).text);
      return binary(InterpretResponseSchema, {
        reply: "Two tasks ready",
        outcome: "call",
        proposals: [
          { id: "a", tool: "hold", robotId: "api-ugv", args: {} },
          { id: "b", tool: "hold", robotId: "api-uav", args: {} },
        ],
      });
    },
    PostEvent: () => binary(PostEventResponseSchema, {}),
    ListRobotEvents: () =>
      binary(ListRobotEventsResponseSchema, {
        events: rig.detection
          ? [
              {
                event: {
                  eventId: "ev-1",
                  code: "detection.found",
                  message: "person found",
                  attributes: {
                    lat: "21.0301",
                    lon: "105.8541",
                    label: "person",
                    target_id: "det-1",
                  },
                },
              },
            ]
          : [],
      }),
  };
  const stub = await stubBackend(page, driver, {
    ownerSubject: "user-test",
    controls: [2],
    extraRobots: [{ ...extra[0], missionCapable: true }],
    handlers,
  });
  await openStreams(page, streams({ "api-ugv": 300n, "api-uav": 300n }));
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("button", { name: /Team robots/ }).click();
  await page.getByRole("checkbox", { name: "API ROBOT" }).check();
  await page.getByRole("checkbox", { name: "API UAV" }).check();
  await page.keyboard.press("Escape");
  return stub;
}

test("U + N: stage strip follows the team store, Approve and start sends the whole plan, Re-plan resends", async ({
  page,
}) => {
  await tiles(page);
  const rig: Rig = { texts: [], sessions: 0, detection: false, issued: 0 };
  const stub = await startTeamPage(page, rig);
  const strip = page.getByRole("group", { name: "Mission stage" });
  await expect(strip).toHaveCount(0); // no team session yet
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await expect(strip).toBeVisible();
  await expect(strip.locator(".stage-step.current")).toHaveCount(0);
  // Manual approval: turn auto-dispatch off first.
  await page.locator(".team-details > summary").click();
  await page
    .getByRole("checkbox", { name: "AI sends tasks itself (no Send)" })
    .uncheck();
  await page.locator(".team-details > summary").click();
  await page.getByLabel("Team command").fill("hold everyone");
  await page.getByRole("button", { name: "Interpret" }).click();
  const approve = page.getByRole("button", { name: /Approve and start/ });
  await expect(approve).toContainText("(2 robots)");
  await expect(
    page.getByRole("list", { name: "Robots that will move" }),
  ).toContainText("API UAV");
  await expect(strip.getByRole("button", { name: "Decide" })).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(strip.getByRole("button", { name: "Understand" })).toHaveClass(
    /done/,
  );
  // The per-proposal Send buttons are still there.
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toHaveCount(2);
  await strip.getByRole("button", { name: "Decide" }).click();
  await expect(page.getByRole("dialog", { name: "Decide" })).toContainText(
    "Waiting for approval",
  );
  await shot(page, "stage-decide");
  await strip.getByRole("button", { name: "Decide" }).click();
  await approve.click({ delay: 1100 });
  await expect
    .poll(() => stub.commands.filter((c) => c.command.case === "hold").length)
    .toBe(2);
  await expect(approve).toHaveCount(0);
  await expect(strip.getByRole("button", { name: "Command" })).toHaveClass(
    /done/,
  );
  // Feedback: a detection event arrives after the plan.
  rig.detection = true;
  await expect(strip.getByRole("button", { name: "Feedback" })).toHaveAttribute(
    "aria-current",
    "step",
    { timeout: 10_000 },
  );
  await strip.getByRole("button", { name: "Feedback" }).click();
  const panel = page.getByRole("dialog", { name: "Feedback" });
  await expect(panel).toContainText("person found");
  await shot(page, "stage-feedback");
  await panel.getByRole("button", { name: "Re-plan" }).click();
  await expect
    .poll(() => rig.texts)
    .toEqual(["hold everyone", "hold everyone"]);
  // Ending the team hides the strip.
  await panel.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "End team" }).click();
  await expect(strip).toHaveCount(0);
});
