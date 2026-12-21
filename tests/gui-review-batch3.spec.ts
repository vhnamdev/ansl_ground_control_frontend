import { test, expect, type Page } from "@playwright/test";
import { fromBinary, type MessageInitShape } from "@bufbuild/protobuf";
import {
  GetLeaseRequestSchema,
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
import { stubBackend, login, binary, type StubOptions } from "./backend-stub";
import { openStreams } from "./open-streams";
import {
  WatchTelemetryResponseSchema,
  StateSnapshotSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchControlResponseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";

// GUI review 2026-12, batch 3: top bar, M plan cards, H plan table, I swarm, J checklist, O detections, R voice.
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
async function tiles(page: Page) {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      path: "tests/fixtures/map-tile.png",
      headers: { "access-control-allow-origin": "*" },
    }),
  );
}

const extra = [
  {
    robotId: "api-uav",
    displayName: "API UAV",
    vehicleType: 3,
    lat: 21.0295,
    lng: 105.8535,
    valid: true,
    missionCapable: true,
  },
];
const lease = (robotId: string) => ({
  leaseId: `L-${robotId}`,
  robotId,
  operatorId: "user-test",
  operatorName: "member",
  renewIntervalMs: 3000,
  expiresAt: { seconds: BigInt(Math.floor(Date.now() / 1000) + 600), nanos: 0 },
});
export type Rig = {
  requests: ReturnType<typeof fromInterpret>[];
  interpret: (req: ReturnType<typeof fromInterpret>) => Record<string, unknown>;
  events: unknown[];
  cameras: { cameraId: string; name: string }[];
};
function fromInterpret(b: Uint8Array) {
  return fromBinary(InterpretRequestSchema, b);
}
const twoHolds = {
  reply: "Two tasks ready",
  outcome: "call",
  proposals: [
    { id: "a", tool: "hold", robotId: "api-ugv", args: {} },
    { id: "b", tool: "hold", robotId: "api-uav", args: {} },
  ],
};
const fresh = (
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
/** Fresh telemetry for both robots, held open like production. */
async function liveStreams(page: Page) {
  const states = [
    fresh("api-ugv", 21.029, 105.853),
    fresh("api-uav", 21.0295, 105.8535),
  ];
  let i = 0;
  return openStreams(page, (method) => ({
    WatchFleet: binary(WatchFleetResponseSchema, {}),
    WatchControl: binary(WatchControlResponseSchema, {}),
    ...(method === "WatchTelemetry"
      ? {
          WatchTelemetry: binary(WatchTelemetryResponseSchema, {
            update: { case: "state", value: states[i++ % states.length] },
          }),
        }
      : {}),
  }));
}
async function startTeamPage(
  page: Page,
  rig: Partial<Rig> = {},
  manual = true,
) {
  const requests: Rig["requests"] = rig.requests ?? [];
  const handlers: StubOptions["handlers"] = {
    AcquireLease: (b) => {
      const id = fromBinary(GetLeaseRequestSchema, b).robotId;
      return binary(AcquireLeaseResponseSchema, {
        lease: lease(id),
        serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
      });
    },
    RenewLease: () =>
      binary(RenewLeaseResponseSchema, { lease: lease("api-ugv") }),
    GetLease: () => Buffer.alloc(0),
    ReleaseLease: () => Buffer.alloc(0),
    StartSession: () =>
      binary(StartSessionResponseSchema, { sessionId: "s-1" }),
    Interpret: (b) => {
      const req = fromInterpret(b);
      requests.push(req);
      const out = rig.interpret?.(req) ?? twoHolds;
      if ("expired" in out)
        return {
          code: "invalid_argument",
          message: "unknown or expired plan option",
        };
      return binary(InterpretResponseSchema, out as never);
    },
    PostEvent: () => binary(PostEventResponseSchema, {}),
    ListRobotEvents: () =>
      binary(ListRobotEventsResponseSchema, {
        events: (rig.events ?? []) as never,
      }),
  };
  const stub = await stubBackend(page, driver, {
    ownerSubject: "user-test",
    controls: [2],
    extraRobots: extra,
    handlers,
    cameras: rig.cameras,
  });
  await liveStreams(page);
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
  if (manual) {
    await page.locator(".team-details > summary").click();
    await page
      .getByRole("checkbox", { name: "AI sends tasks itself (no Send)" })
      .uncheck();
    await page.locator(".team-details > summary").click();
  }
  return { stub, requests };
}
async function shot(page: Page, name: string) {
  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/batch3-${name}-${w}.png` });
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
}

test("top bar: the status strip keeps name, mode, battery and link at 1920 and name, battery, link at 1366, with the stage strip showing", async ({
  page,
}) => {
  await tiles(page);
  await startTeamPage(page);
  await page.getByLabel("Team command").fill("hold everyone");
  await page.getByRole("button", { name: "Interpret" }).click();
  await expect(
    page.getByRole("group", { name: "Mission stage" }),
  ).toBeVisible();
  for (const [w, h] of [
    [1920, 1080],
    [1600, 900],
    [1366, 768],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    const strip = page.locator(".robot-strip");
    await expect(strip).toBeVisible();
    const box = (await strip.boundingBox())!;
    expect(box.width, `strip width at ${w}`).toBeGreaterThan(190);
    await expect(strip.locator(".strip-name")).toBeVisible();
    await expect(strip.locator(".strip-battery")).toBeVisible();
    await expect(strip.locator(".strip-link")).toBeVisible();
    if (w >= 1600) await expect(strip.locator(".strip-mode")).toBeVisible();
    for (const part of ["strip-name", "strip-battery", "strip-link"]) {
      const b = (await strip.locator(`.${part}`).boundingBox())!;
      expect(b.x + b.width, `${part} inside strip at ${w}`).toBeLessThanOrEqual(
        box.x + box.width + 1,
      );
    }
    const avatar = (await page.locator(".user-avatar").boundingBox())!;
    expect(
      avatar.x + avatar.width,
      `avatar inside at ${w}`,
    ).toBeLessThanOrEqual(w);
    await page.screenshot({
      path: `${SHOTS}/batch3-topbar-${w}.png`,
      clip: { x: 0, y: 0, width: w, height: 70 },
    });
  }
});

const opt = (
  id: string,
  summary: string,
  robotIds: string[],
  proposals: unknown[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  label: `Plan ${id}`,
  summary,
  robotIds,
  estTimeS: 125,
  risk: "low",
  riskWhy: "all robots online",
  confidence: 0.9,
  confidenceBasis: "NLU kind probability 0.90",
  proposals,
  ...extra,
});
const pathB = [
  [21.029, 105.853],
  [21.0301, 105.8541],
];

test("M: three plan cards, A selected, B replaces the proposals through selectOption", async ({
  page,
}) => {
  await tiles(page);
  const requests: Rig["requests"] = [];
  const A = [
    { id: "a1", tool: "hold", robotId: "api-ugv", args: {} },
    { id: "a2", tool: "hold", robotId: "api-uav", args: {} },
  ];
  const B = [
    {
      id: "b1",
      tool: "go_to",
      robotId: "api-ugv",
      args: { target: "point:21.0301,105.8541", path: pathB },
    },
  ];
  await startTeamPage(page, {
    requests,
    interpret: (req) =>
      req.selectOption === "B"
        ? {
            reply: "Plan B",
            outcome: "call",
            proposals: B,
            superseded: ["a1", "a2"],
          }
        : {
            reply: "Two plans",
            outcome: "call",
            proposals: A,
            options: [
              opt("A", "UAV and UGV together", ["api-ugv", "api-uav"], A),
              opt("B", "Ground robot only", ["api-ugv"], B, {
                risk: "medium",
                riskWhy: "single robot",
                confidence: -1,
                confidenceBasis: "rule parser, no probability",
              }),
              opt("C", "UAV only", ["api-uav"], [A[1]], { estTimeS: 0 }),
            ],
          },
  });
  await page.getByLabel("Team command").fill("search the area");
  await page.getByRole("button", { name: "Interpret" }).click();
  const cards = page.locator(".plan-card");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(cards.nth(0)).toContainText("2:05");
  await expect(cards.nth(1)).toContainText("Confidence —");
  await expect(cards.nth(2)).toContainText("Time —");
  await expect(cards.nth(1).locator("[data-risk]")).toHaveAttribute(
    "title",
    "single robot",
  );
  await expect(cards.nth(0).locator(".plan-chips i")).toHaveCount(2);
  await cards.nth(1).hover();
  await shot(page, "plan-cards");
  await cards.nth(1).click();
  await expect.poll(() => requests.at(-1)?.selectOption).toBe("B");
  expect(requests.at(-1)?.sessionId).toBe("s-1");
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true");
  // The proposals now are plan B's; A's were withdrawn.
  const rows = page.locator(".task-table tbody tr");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("go_to");
  await expect(
    page.getByRole("button", { name: /Approve and start/ }),
  ).toContainText("(1 robot)");
});

test("M: a select that fails keeps the plan and says the plans changed", async ({
  page,
}) => {
  await tiles(page);
  const A = [{ id: "a1", tool: "hold", robotId: "api-ugv", args: {} }];
  await startTeamPage(page, {
    interpret: (req) => {
      if (req.selectOption) return { expired: true } as never;
      return {
        reply: "Plans",
        outcome: "call",
        proposals: A,
        options: [opt("A", "x", ["api-ugv"], A), opt("B", "y", ["api-uav"], A)],
      };
    },
  });
  await page.getByLabel("Team command").fill("go");
  await page.getByRole("button", { name: "Interpret" }).click();
  await page.locator(".plan-card").nth(1).click();
  await expect(page.getByText("Plans changed, ask again")).toBeVisible();
  await expect(page.locator(".task-table tbody tr")).toHaveCount(1);
});

test("H: task table, low-confidence banner disables Approve, reasoning starts collapsed", async ({
  page,
}) => {
  await tiles(page);
  await startTeamPage(page, {
    interpret: () => ({
      ...twoHolds,
      nlu: { source: "nlu", kind: "hold", confidence: 0.4 },
      steps: [{ kind: "tool", name: "hold", ok: true, detail: "x" }],
    }),
  });
  await page.getByLabel("Team command").fill("maybe hold");
  await page.getByRole("button", { name: "Interpret" }).click();
  await expect(page.locator(".task-table tbody tr")).toHaveCount(2);
  await expect(page.locator(".task-table tbody tr").first()).toContainText(
    "pending",
  );
  await expect(
    page.getByRole("alert").filter({ hasText: "Low confidence" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Approve and start/ }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Expand panel" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reject" }).click();
  await expect(page.locator(".task-table")).toHaveCount(0);
});

test("J: Start team stays off until both manual items are ticked", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, {
    ownerSubject: "user-test",
    controls: [2],
    extraRobots: extra,
    handlers: { GetLease: () => Buffer.alloc(0) },
  });
  await liveStreams(page);
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("button", { name: /Team robots/ }).click();
  await page.getByRole("checkbox", { name: "API ROBOT" }).check();
  await page.keyboard.press("Escape");
  const start = page.getByRole("button", { name: "Start team" });
  const list = page.getByRole("list", { name: "Checklist api-ugv" });
  await expect(list).toContainText("Link fresh");
  await expect(list.locator('[data-status="fail"]')).toHaveCount(0);
  await expect(start).toBeDisabled();
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await expect(start).toBeDisabled();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await expect(start).toBeEnabled();
  await shot(page, "checklist-team");
});

test("O: detections feed, click selects, Send a robot here waits for approval", async ({
  page,
}) => {
  await tiles(page);
  const requests: Rig["requests"] = [];
  await startTeamPage(
    page,
    {
      requests,
      events: [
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
              confidence: "0.91",
              image_url: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
            },
          },
        },
      ],
      interpret: () => ({
        reply: "Going",
        outcome: "call",
        proposals: [
          {
            id: "g1",
            tool: "go_to",
            robotId: "api-ugv",
            args: { target: "point:21.0301,105.8541" },
          },
        ],
      }),
    },
    false, // the AI sends tasks itself: Send a robot here must still wait
  );
  const panel = page.getByRole("region", { name: "Detections" });
  const card = panel.locator(".detection-card");
  await expect(card).toHaveCount(1, { timeout: 10_000 });
  await expect(card).toContainText("person");
  await expect(card).toContainText("91 %");
  await expect(card).toContainText("21.03010, 105.85410");
  await expect(card.locator("img")).toBeVisible();
  await card.getByRole("button", { name: /Show on map/ }).click();
  await expect(card).toHaveClass(/selected/);
  await expect(page.locator(".team-detection.selected")).toHaveCount(1);
  await shot(page, "detections");
  await card.getByRole("button", { name: "Send a robot here" }).click();
  await expect
    .poll(() => requests.at(-1)?.text)
    .toBe("go to 21.030100, 105.854100");
  await expect(page.locator(".task-table tbody tr")).toContainText("pending");
  // Still pending a moment later: nothing moved on its own.
  await page.waitForTimeout(800);
  await expect(page.locator(".task-table tbody tr")).toContainText("pending");
});

test("I + J: swarm slot rings, optional UAV scout, checklist gates Confirm start swarm", async ({
  page,
}) => {
  await tiles(page);
  const robots = [
    ["g1", "G ONE", 1, 21.0, 105.0],
    ["g2", "G TWO", 1, 21.0, 105.00004],
    ["u1", "SCOUT UAV", 3, 21.0003, 105.0],
  ] as const;
  await stubBackend(page, ["robot.view", "mission.view", "control.command"], {
    ownerSubject: "user-test",
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: robots.map(
      ([robotId, displayName, vehicleType, lat, lng]) => ({
        robotId,
        displayName,
        vehicleType,
        lat,
        lng,
        missionCapable: true,
      }),
    ),
  });
  const msgs = robots.flatMap(([id, , , lat, lng]) => [
    binary(WatchTelemetryResponseSchema, {
      update: { case: "state", value: fresh(id, lat, lng) },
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
  await page.getByRole("button", { name: /Swarm robots/ }).click();
  // The UAV is in the same picker, tagged S, and is never given a ground slot.
  await expect(page.getByRole("checkbox", { name: "SCOUT UAV" })).toBeVisible();
  await expect(page.locator(".robot-picker-tag")).toHaveText("S");
  await page.getByRole("checkbox", { name: "G ONE" }).check();
  await page.getByRole("checkbox", { name: "G TWO" }).check();
  await page.getByRole("checkbox", { name: "SCOUT UAV" }).check();
  await page.keyboard.press("Escape");
  await expect(page.locator(".swarm-robot")).toHaveCount(2);
  await page.getByRole("button", { name: "Collapse settings panel" }).click();
  const canvas = page.locator(".maplibregl-canvas").first();
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width / 2, y: box.height / 3 } });
  await page.getByRole("button", { name: "Expand settings panel" }).click();
  await expect(page.locator(".swarm-slot-ring")).toHaveCount(3);
  await expect(page.locator(".swarm-slot-ring").last()).toHaveText("S1");
  await shot(page, "swarm-slots");
  await page.getByRole("button", { name: "Start swarm", exact: true }).click();
  const confirm = page.getByRole("button", { name: "Confirm start swarm" });
  await expect(page.getByRole("list", { name: "Checklist u1" })).toBeVisible();
  await expect(confirm).toBeDisabled();
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await expect(confirm).toBeEnabled();
  await shot(page, "swarm-checklist");
});

// Gaps round 1, O: robots send no image, so a new detection grabs a real camera frame.
const GAPS_SHOTS = SHOTS;
const detectionEvent = {
  event: {
    eventId: "ev-t",
    code: "detection.found",
    message: "person found",
    attributes: {
      lat: "21.0301",
      lon: "105.8541",
      label: "person",
      target_id: "det-t",
      confidence: "0.8",
    },
  },
};
test("O gap: detection thumbnail is a labelled camera frame; no frame keeps the placeholder", async ({
  page,
}) => {
  await tiles(page);
  const events: unknown[] = [];
  await startTeamPage(page, {
    events,
    cameras: [{ cameraId: "front", name: "Front camera" }],
  });
  const tile = page
    .locator(".camera-tile")
    .filter({ hasText: "API ROBOT" })
    .locator("video");
  await expect(tile).toHaveCount(1);
  // LiveKit cannot be stubbed: feed the open camera tile from a canvas stream instead.
  await tile.evaluate(async (v: HTMLVideoElement) => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 360;
    const g = c.getContext("2d")!;
    let n = 0;
    setInterval(() => {
      g.fillStyle = `hsl(${(n += 7) % 360} 70% 40%)`;
      g.fillRect(0, 0, 640, 360);
    }, 50);
    v.srcObject = c.captureStream(20);
    await v.play();
  });
  await expect
    .poll(() => tile.evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThan(1);
  events.push(detectionEvent);
  const card = page
    .getByRole("region", { name: "Detections" })
    .locator(".detection-card");
  await expect(card).toHaveCount(1, { timeout: 10_000 });
  const img = card.locator(".detection-thumb img");
  await expect(img).toBeVisible();
  await expect(card.locator(".detection-thumb")).toContainText(
    /camera frame at \d\d:\d\d:\d\d/,
  );
  const size = await img.evaluate((i: HTMLImageElement) => ({
    w: i.naturalWidth,
    src: i.src.slice(0, 22),
  }));
  expect(size.src).toBe("data:image/jpeg;base64");
  expect(size.w).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.screenshot({
    path: `${GAPS_SHOTS}/gaps-detection-thumb-1920.png`,
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.screenshot({
    path: `${GAPS_SHOTS}/gaps-detection-thumb-1366.png`,
  });
});

test("O gap: no camera frame available keeps the placeholder", async ({
  page,
}) => {
  await tiles(page);
  const events: unknown[] = [detectionEvent];
  await startTeamPage(page, { events });
  const card = page
    .getByRole("region", { name: "Detections" })
    .locator(".detection-card");
  await expect(card).toHaveCount(1, { timeout: 10_000 });
  await page.waitForTimeout(1500);
  await expect(card.locator(".detection-icon")).toBeVisible();
  await expect(card.locator(".detection-thumb")).toHaveCount(0);
});
