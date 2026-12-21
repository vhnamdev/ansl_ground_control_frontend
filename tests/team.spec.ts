import { test, expect } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import {
  CreateMissionResponseSchema,
  CreateMissionRequestSchema,
  PublishMissionResponseSchema,
  UploadMissionResponseSchema,
  ListUploadsResponseSchema,
  UploadStatus,
} from "../src/gen/orgcs/api/v1/mission_service_pb";
import {
  AcquireLeaseRequestSchema,
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { ListRobotEventsResponseSchema } from "../src/gen/orgcs/api/v1/audit_service_pb";
import {
  InterpretRequestSchema,
  InterpretResponseSchema,
  GetCatalogResponseSchema,
  PostEventRequestSchema,
  PostEventResponseSchema,
  StartSessionRequestSchema,
  StartSessionResponseSchema,
  TranscribeRequestSchema,
  TranscribeResponseSchema,
} from "../src/gen/orgcs/api/v1/team_service_pb";
import { OperatingMode } from "../src/gen/orgcs/urp/v1/state_pb";
import { stubBackend, login, binary, type StubOptions } from "./backend-stub";
import { connectedStreamMessages, openStreams } from "./open-streams";

const member = [
  "robot.view",
  "robot.create",
  "robot.share",
  "mission.view",
  "mission.edit",
  "mission.publish",
  "mission.upload",
  "control.lease",
  "control.command",
  "control.stop",
];

type Rig = {
  calls: string[];
  interpret: Record<string, unknown>;
  /** Response to the next PostEvent. */
  eventReply: Record<string, unknown>;
  events: {
    code: string;
    robotId: string;
    attributes?: Record<string, string>;
  }[];
  started: { mode: string; exploreRadiusM: number }[];
  catalogCalls: number;
  sessions: number;
  transcript: string;
  audioBytes: number;
  detection: boolean;
  failLeaseFor?: string;
  texts: string[];
};

function server(rig: Rig) {
  const upload = {
    uploadId: "u-1",
    missionId: "m-1",
    version: 1,
    robotId: "api-ugv",
    checksum: "abc123",
    status: UploadStatus.ACKNOWLEDGED,
  };
  const lease = (robotId: string) => ({
    lease: {
      leaseId: `L-${robotId}`,
      robotId,
      operatorId: "user-test",
      operatorName: "member",
      renewIntervalMs: 3000,
      expiresAt: {
        seconds: BigInt(Math.floor(Date.now() / 1000) + 30),
        nanos: 0,
      },
    },
    serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
  });
  const handlers: StubOptions["handlers"] = {
    AcquireLease: (b) => {
      const id = fromBinary(AcquireLeaseRequestSchema, b).robotId;
      rig.calls.push(`acquire:${id}`);
      if (id === rig.failLeaseFor)
        return { code: "permission_denied", message: "held by someone else" };
      return binary(AcquireLeaseResponseSchema, lease(id));
    },
    RenewLease: () => binary(RenewLeaseResponseSchema, lease("api-ugv")),
    ReleaseLease: () => {
      rig.calls.push("release");
      return Buffer.alloc(0);
    },
    StartSession: (b) => {
      const r = fromBinary(StartSessionRequestSchema, b);
      rig.started.push({ mode: r.mode, exploreRadiusM: r.exploreRadiusM });
      rig.sessions++;
      return binary(StartSessionResponseSchema, { sessionId: "s-1" });
    },
    Interpret: (b) => {
      const r = fromBinary(InterpretRequestSchema, b);
      if (r.sessionId !== "s-1")
        return { code: "not_found", message: "no session" };
      rig.texts.push(r.text);
      return binary(InterpretResponseSchema, { reply: "ok", ...rig.interpret });
    },
    PostEvent: (b) => {
      const r = fromBinary(PostEventRequestSchema, b);
      rig.events.push({
        code: r.code,
        robotId: r.robotId,
        attributes: r.attributes,
      });
      return binary(PostEventResponseSchema, { result: rig.eventReply });
    },
    GetCatalog: () => {
      rig.catalogCalls++;
      return binary(GetCatalogResponseSchema, {
        skills: [
          { name: "rescue", description: "Rescue a victim" },
          { name: "explore", description: "Scout an area" },
        ],
        tools: [
          {
            name: "get_team",
            description: "Read the team",
            permission: "READ",
          },
          {
            name: "scout_area",
            description: "Fly a scan",
            permission: "PROPOSE",
          },
        ],
      });
    },
    Transcribe: (b) => {
      rig.audioBytes = fromBinary(TranscribeRequestSchema, b).audio.length;
      return binary(TranscribeResponseSchema, {
        text: rig.transcript,
        lang: "en",
      });
    },
    ListRobotEvents: () =>
      binary(ListRobotEventsResponseSchema, {
        events: rig.detection
          ? [
              {
                event: {
                  eventId: "ev-1",
                  code: "detection.found",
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
    CreateMission: (b) => {
      const r = fromBinary(CreateMissionRequestSchema, b);
      rig.calls.push(`create:${r.plan?.items.map((i) => i.kind).join(",")}`);
      return binary(CreateMissionResponseSchema, {
        mission: { missionId: "m-1", revision: 1, status: 2, plan: r.plan },
      });
    },
    PublishMission: () => {
      rig.calls.push("publish");
      return binary(PublishMissionResponseSchema, {
        version: {
          missionId: "m-1",
          version: 1,
          mission: { checksum: "abc123" },
        },
      });
    },
    UploadMission: () => {
      rig.calls.push("upload");
      return binary(UploadMissionResponseSchema, { upload });
    },
    ListUploads: () => binary(ListUploadsResponseSchema, { uploads: [upload] }),
  };
  return handlers;
}

async function setup(
  page: import("@playwright/test").Page,
  rig: Rig,
  secondMission = false,
  positionValid = true,
) {
  const stub = await stubBackend(page, member, {
    ownerSubject: "user-test",
    operatingMode: OperatingMode.MISSION,
    armed: true,
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: [
      {
        robotId: "second",
        displayName: "SECOND",
        lat: 21,
        lng: 105,
        missionCapable: secondMission,
      },
    ],
    handlers: server(rig),
  });
  const close = await openStreams(
    page,
    connectedStreamMessages(
      ["api-ugv", "second"].map((robotId) => ({
        robotId,
        freshness: 1,
        ageMs: 25n,
        state: {
          header: { robotId, sessionId: "test", sequence: 1n },
          position: { latitudeDeg: 21.029, longitudeDeg: 105.853 },
          positionValid,
          // GUI review J: the pre-start checklist needs a battery reading, and SLAM stands in for GNSS.
          battery: { availability: 1, percent: 80 },
          ...(positionValid ? {} : { navProgress: { state: "idle" } }),
          quality: 3,
          mode: {
            mode: "AUTO",
            operatingMode: OperatingMode.MISSION,
            armed: true,
          },
        },
      })),
    ),
  );
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("button", { name: /Team robots/ }).click();
  await page.getByRole("checkbox", { name: "API ROBOT" }).check();
  await page.getByRole("checkbox", { name: "SECOND" }).check();
  await page.keyboard.press("Escape");
  await page
    .getByRole("combobox", { name: "Role second" })
    .selectOption("approach");
  return { stub, close };
}

/** The AI now sends tasks itself by default; turn that off to exercise the manual Send path. */
async function autoDispatchOff(page: import("@playwright/test").Page) {
  const summary = page.locator(".team-details > summary");
  await summary.click();
  await page
    .getByRole("checkbox", { name: "AI sends tasks itself (no Send)" })
    .uncheck();
  await summary.click();
}

const newRig = (): Rig => ({
  calls: [],
  interpret: { outcome: "call" },
  eventReply: {},
  events: [],
  started: [],
  catalogCalls: 0,
  sessions: 0,
  transcript: "",
  audioBytes: 0,
  detection: false,
  texts: [],
});

test("start team, interpret, Send the survey proposal", async ({ page }) => {
  const rig = newRig();
  rig.interpret = {
    outcome: "call",
    goal: { name: "search" },
    plan: {
      tree: [
        {
          id: "n1",
          label: "Survey the area",
          status: "active",
          children: [
            { id: "n2", label: "Fly the lawnmower", status: "pending" },
          ],
        },
      ],
    },
    proposals: [
      {
        id: "a",
        tool: "scout_area",
        robotId: "api-ugv",
        reason: "only scout in the team",
        args: {},
      },
    ],
    trace: [
      { tool: "get_team", permission: "READ" },
      { tool: "scout_area", permission: "PROPOSE" },
    ],
  };
  const { stub, close } = await setup(page, rig);
  // Draw a search area on the map.
  await page.getByRole("button", { name: "Draw search area" }).click();
  const canvas = page.locator(".maplibregl-canvas").first();
  for (const [x, y] of [
    [200, 40],
    [400, 40],
    [400, 120],
    [200, 120],
  ])
    await canvas.click({ position: { x, y } });
  await expect(page.getByText("4 points")).toBeVisible();
  await page.getByRole("button", { name: "Finish area" }).click();
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await autoDispatchOff(page);
  expect(rig.calls).toEqual(["acquire:api-ugv", "acquire:second"]);
  expect(rig.sessions).toBe(1);
  // No team change while started: the picker options are disabled.
  await page.getByRole("button", { name: /Team robots/ }).click();
  await expect(
    page.getByRole("checkbox", { name: "API ROBOT" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");

  await page
    .getByRole("textbox", { name: "Team command" })
    .fill("search the area");
  await page.getByRole("button", { name: "Interpret" }).click();
  const card = page.locator(".team-card").first();
  await expect(card).toContainText("scout_area");
  await expect(card).toContainText("only scout in the team");
  await page.locator(".team-details > summary").click();
  const plan = page.locator(".team-plan");
  await expect(plan).toContainText("Survey the area");
  await expect(plan).toContainText("Fly the lawnmower");
  await page.locator(".team-trace summary").click();
  await expect(
    page.locator(".team-perm", { hasText: "PROPOSE" }),
  ).toBeVisible();
  await expect(page.locator(".team-perm", { hasText: "READ" })).toBeVisible();
  // Nothing was sent by interpreting alone.
  expect(stub.commands).toHaveLength(0);
  await card.getByRole("button", { name: "Send" }).click();
  await expect(card).toContainText("Sent");
  expect(rig.texts).toEqual(["search the area"]);
  expect(rig.calls.slice(2)).toEqual([
    expect.stringMatching(/^create:(1,)+5$/),
    "publish",
    "upload",
  ]);
  const start = stub.commands.at(-1)!;
  expect(start.command.case).toBe("missionStart");
  expect(start.confirmed).toBe(true);
  expect(start.leaseId).toBe("L-api-ugv");
  // Dismiss removes a card.
  rig.interpret = {
    outcome: "call",
    proposals: [{ id: "b", tool: "hold", robotId: "all", args: {} }],
  };
  await page.getByRole("textbox", { name: "Team command" }).fill("hold");
  await page.getByRole("button", { name: "Interpret" }).click();
  const hold = page.locator(".team-card", { hasText: "hold" });
  await hold.getByRole("button", { name: "Dismiss" }).click();
  await expect(hold).toHaveCount(0);
  await close();
});

test("a detection shows a marker, is posted as an event and renders the planner's cards, not sent when auto-dispatch is off", async ({
  page,
}) => {
  const rig = newRig();
  rig.eventReply = {
    reply: "target found",
    proposals: [
      {
        id: "e1",
        tool: "go_to",
        robotId: "second",
        reason: "second is closest",
        args: { lat: 21.0301, lon: 105.8541 },
      },
    ],
  };
  const { stub, close } = await setup(page, rig);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await autoDispatchOff(page);
  rig.detection = true;
  const card = page.locator(".team-card", { hasText: "second is closest" });
  await expect(card).toContainText("go_to");
  await expect(page.locator(".team-detection")).toHaveCount(1);
  // Either robot may be the first to see the event, depending on poll timing.
  expect(rig.events.find((e) => e.code !== "map.tick")).toMatchObject({
    code: "detection.found",
    attributes: { target_id: "det-1" },
  });
  // Each poll also nudges the map agent (no robot: it reads the UAV positions server side).
  expect(rig.events).toContainEqual(
    expect.objectContaining({ code: "map.tick", robotId: "" }),
  );
  expect(stub.commands).toHaveLength(0);
  await expect(
    card.first().getByRole("button", { name: "Send" }),
  ).toBeVisible();
  await close();
});

test("auto-dispatch: a detection's proposal for a simulated robot is sent without Send", async ({
  page,
}) => {
  const rig = newRig();
  rig.eventReply = {
    reply: "target found",
    proposals: [
      {
        id: "e1",
        tool: "go_to",
        robotId: "second",
        reason: "second is closest",
        args: { lat: 21.0301, lon: 105.8541 },
      },
    ],
  };
  const { close } = await setup(page, rig, true);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  rig.detection = true;
  const card = page.locator(".team-card", { hasText: "second is closest" });
  // Each team robot polls the same event, so the stub answers twice.
  await expect(card.first()).toBeVisible();
  // Nobody clicks Send: the web runs the mission flow by itself, so the card leaves "pending".
  await expect(card.first()).not.toHaveAttribute("data-state", "pending");
  await close();
});

test("voice mode: record, transcript fills the box, then Interpret", async ({
  page,
}) => {
  await page.addInitScript(() => {
    class FakeRecorder {
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array(10)]) });
        this.onstop?.();
      }
    }
    Object.assign(window, { MediaRecorder: FakeRecorder });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      },
    });
  });
  const rig = newRig();
  rig.transcript = "stop the team";
  rig.interpret = { outcome: "stop" };
  const { stub, close } = await setup(page, rig);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await page.getByRole("button", { name: "Voice", exact: true }).click();
  await page.getByRole("button", { name: "Record" }).click();
  await expect(page.getByRole("timer")).toBeVisible();
  await page.getByRole("button", { name: "Stop recording" }).click();
  const box = page.getByRole("textbox", { name: "Team command" });
  await expect(box).toHaveValue("stop the team");
  expect(rig.audioBytes).toBe(10);
  // Nothing acted on the audio itself.
  expect(stub.commands).toHaveLength(0);
  await page.getByRole("button", { name: "Interpret" }).click();
  // interpret 'stop' = STOP to both team robots + DISARM of the ground robot (stopTeam).
  await expect.poll(() => stub.commands.length).toBe(3);
  const kinds = stub.commands.map((c) => c.command.case);
  expect(kinds.filter((k) => k === "stopMotion")).toHaveLength(2);
  expect(kinds.filter((k) => k === "disarm")).toHaveLength(1);
  await close();
});

test("Stop team sends stop_motion to every team robot without a lease; interpret 'stop' does too", async ({
  page,
}) => {
  const rig = newRig();
  const { stub, close } = await setup(page, rig);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  const stops = () =>
    stub.commands.filter((c) => c.command.case === "stopMotion");
  // Interpreting "stop" first: stop_motion to every robot, the team keeps running.
  rig.interpret = {
    outcome: "stop",
    proposals: [{ id: "s", tool: "stop", robotId: "all", args: {} }],
  };
  await page.getByRole("textbox", { name: "Team command" }).fill("dung lai");
  await page.getByRole("button", { name: "Interpret" }).click();
  await expect
    .poll(() =>
      stops()
        .map((c) => c.robotId)
        .sort(),
    )
    .toEqual(["api-ugv", "second"]);
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  // Stop team: STOP again, plus disarm and ground robots back to MANUAL, then the team ends.
  await page.getByRole("button", { name: "Stop team" }).click();
  await expect(page.getByRole("button", { name: "Start team" })).toBeVisible();
  await expect.poll(() => stops().length).toBe(4);
  expect(stops().every((c) => !c.leaseId && !c.confirmed)).toBe(true);
  const count = (k: string) =>
    stub.commands.filter((c) => c.command.case === k).length;
  // Only the ground robot (api-ugv; "second" is a UAV) is disarmed and put in MANUAL.
  expect(count("disarm")).toBe(2);
  expect(count("setOperatingMode")).toBe(1);
  expect(rig.calls.filter((c) => c === "release")).toHaveLength(2);
  await close();
});

test("a failed lease acquires nothing further and releases the earlier ones", async ({
  page,
}) => {
  const rig = newRig();
  rig.failLeaseFor = "second";
  const { close } = await setup(page, rig);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.locator(".team-panel .backend-error")).toContainText(
    "Could not take control of SECOND",
  );
  await expect(page.getByRole("button", { name: "Start team" })).toBeVisible();
  expect(rig.calls).toEqual(["acquire:api-ugv", "acquire:second", "release"]);
  await close();
});

test("mode toggle, explore radius, pins before and after Start", async ({
  page,
}) => {
  const rig = newRig();
  const { close } = await setup(page, rig);
  const canvas = page.locator(".maplibregl-canvas").first();
  // Explore is the default and needs no area.
  await expect(
    page.getByRole("button", { name: "Explore", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("spinbutton", { name: /Explore radius/ }).fill("350");
  await page.getByRole("button", { name: "Known position" }).click();
  await expect(page.getByRole("spinbutton")).toHaveCount(0);
  await canvas.click({ position: { x: 300, y: 100 } });
  await canvas.click({ position: { x: 360, y: 140 } });
  await expect(page.locator(".team-detection")).toHaveCount(2);
  await page.getByRole("button", { name: "Remove pin-2" }).click();
  await expect(page.locator(".team-detection")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  expect(rig.started).toEqual([{ mode: "known", exploreRadiusM: 350 }]);
  await expect(
    page.getByRole("button", { name: "Known position" }),
  ).toBeDisabled();
  // Pin placed after Start is posted as detection.found from the scout.
  await canvas.click({ position: { x: 420, y: 160 } });
  await expect
    .poll(() => rig.events.find((e) => e.code === "detection.found"))
    .toMatchObject({
      robotId: "api-ugv",
      attributes: { target_id: "pin-2", label: "person" },
    });
  const at = rig.events.find((e) => e.code === "detection.found")!.attributes!;
  expect(Number.isFinite(Number(at.lat))).toBe(true);
  expect(Number.isFinite(Number(at.lon))).toBe(true);
  await close();
});

test("a pin and an area vertex can be dragged until the team starts", async ({
  page,
}) => {
  const rig = newRig();
  const { close } = await setup(page, rig);
  const canvas = page.locator(".maplibregl-canvas").first();
  await page.getByRole("button", { name: "Known position" }).click();
  await canvas.click({ position: { x: 300, y: 100 } });
  const pin = page.locator(".team-detection.map-point-draggable");
  await expect(pin).toHaveCount(1);
  const row = page.locator(".team-name", { hasText: "pin-1" });
  const before = await row.textContent();
  const drag = async (loc: import("@playwright/test").Locator) => {
    const b = (await loc.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 40, b.y + b.height / 2 + 30, {
      steps: 6,
    });
    await page.mouse.up();
  };
  await drag(pin);
  await expect(row).not.toHaveText(before!);
  // Area vertices move too, and keep their order.
  await page.getByRole("button", { name: "Draw search area" }).click();
  for (const [x, y] of [
    [200, 40],
    [400, 40],
    [400, 120],
  ])
    await canvas.click({ position: { x, y } });
  const vertex = page.locator(".map-vertex").first();
  const v0 = (await vertex.boundingBox())!;
  await drag(vertex);
  const v1 = (await page.locator(".map-vertex").first().boundingBox())!;
  expect(Math.abs(v1.x - v0.x)).toBeGreaterThan(20);
  await expect(page.locator(".map-vertex")).toHaveCount(3);
  await page.getByRole("button", { name: "Finish area" }).click();
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await expect(page.locator(".map-point-draggable")).toHaveCount(0);
  const after = await row.textContent();
  await drag(page.locator(".team-detection").first());
  await expect(row).toHaveText(after!);
  await close();
});

test("reasoning panel: plays by itself in the map corner, pauses, collapses, never a dialog", async ({
  page,
}) => {
  const rig = newRig();
  rig.interpret = {
    outcome: "call",
    lang: "en",
    goal: {
      name: "rescue",
      args: { target: "pin-1" },
      constraints: { max_m: 100 },
    },
    nlu: {
      source: "nlu",
      lang: "en",
      kind: "command",
      confidence: 0.92,
      acts: [{ name: "rescue", score: 0.8 }],
      slots: [{ text: "victim", label: "target" }],
    },
    steps: [
      { kind: "skill", name: "rescue", detail: "goal rescue" },
      {
        kind: "tool",
        name: "get_team",
        permission: "READ",
        detail: "read the roster",
        ok: true,
      },
      {
        kind: "tool",
        name: "scout_area",
        permission: "PROPOSE",
        detail: "too far",
        ok: false,
      },
    ],
    plan: { tree: [{ id: "n1", label: "Find the victim", status: "active" }] },
    proposals: [
      { id: "a", tool: "hold", robotId: "all", reason: "wait here", args: {} },
    ],
  };
  rig.interpret.steps = (rig.interpret.steps as Record<string, unknown>[]).map(
    (st) => ({ ok: true, ...st }),
  );
  const { stub, close } = await setup(page, rig);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await autoDispatchOff(page);
  await page
    .getByRole("textbox", { name: "Team command" })
    .fill("save the victim");
  await page.getByRole("button", { name: "Interpret" }).click();
  const panel = page.getByRole("region", { name: "Reasoning" });
  // GUI review H: the panel starts collapsed to a pill.
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Expand panel" }).click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("save the victim");
  // The chat names the engine that answered.
  await expect(page.locator(".chat-engine").last()).toHaveText("NLU");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Advances on its own: NLU, then goal, then the steps one by one.
  await expect(panel.locator("mark")).toHaveText(/victim/);
  await expect(
    panel.getByRole("progressbar", { name: "Confidence" }),
  ).toHaveAttribute("aria-valuenow", "92");
  await expect(panel).toContainText("max_m = 100");
  const rows = panel.locator(".xp-steps li");
  await expect(rows).toHaveCount(1);
  await expect(panel.locator("[aria-live=polite]")).toContainText("rescue");
  // Pause holds the current step.
  await panel.getByRole("button", { name: "Pause" }).click();
  const held = await panel.locator(".xp-count").textContent();
  await page.waitForTimeout(2600);
  await expect(panel.locator(".xp-count")).toHaveText(held!);
  await panel.getByRole("button", { name: "Resume" }).click();
  await expect(rows.nth(1)).toContainText("read the roster");
  await expect(rows.nth(2)).toHaveAttribute("data-ok", "false");
  await expect(rows.nth(2)).toContainText("too far");
  await expect(panel).toContainText("hold → all");
  // Ends on the compact chain summary.
  await expect(panel.locator("[aria-live=polite]")).toHaveText("Finished");
  await expect(panel.locator(".xp-chain")).toContainText("command");
  await expect(panel.locator('.xp-chips li[data-ok="false"]')).toContainText(
    "scout_area",
  );
  await expect(panel.getByRole("button", { name: "Resume" })).toBeDisabled();
  expect(rig.catalogCalls).toBe(1);
  // Replay starts over.
  await panel.getByRole("button", { name: "Replay" }).click();
  await expect(rows).toHaveCount(0);
  // Collapse to a pill and back.
  await panel.getByRole("button", { name: "Collapse panel" }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Expand panel" }).click();
  await expect(panel).toBeVisible();
  expect(rig.catalogCalls).toBe(1);
  expect(stub.commands).toHaveLength(0);
  // The toggle hides the panel, also for the next answer.
  await page.locator(".team-details > summary").click();
  await page.getByRole("checkbox", { name: "Show reasoning" }).uncheck();
  await expect(panel).toHaveCount(0);
  await page.getByRole("textbox", { name: "Team command" }).fill("again");
  await page.getByRole("button", { name: "Interpret" }).click();
  await expect(page.getByText("wait here").first()).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await close();
});

test("the fleet sidebar has no simulated-robot toggle", async ({ page }) => {
  await stubBackend(page, member, { ownerSubject: "user-test" });
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Show simulated robots" }),
  ).toHaveCount(0);
});

test("Multi-robot page: Team/Swarm tabs, indoor map, persisted swarm and draw", async ({
  page,
}) => {
  await stubBackend(page, member, { ownerSubject: "user-test" });
  await login(page, "member1");
  // A persisted "Draw map" must open Multi-robot as the satellite map.
  await page.getByRole("radio", { name: "Draw map", exact: true }).click();
  const rail = page.getByRole("button", { name: "Multi-robot", exact: true });
  await rail.click();
  await expect(rail).toHaveAttribute("aria-current", "page");
  const team = page.getByRole("tab", { name: "Team", exact: true });
  const swarm = page.getByRole("tab", { name: "Swarm", exact: true });
  await expect(team).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("radio", { name: "Outdoor map", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Draw map" })).toHaveCount(0);
  await expect(page.getByTestId("indoor-tiles")).toBeHidden();
  await expect(page.locator(".map-canvas")).toBeVisible();
  await page.getByRole("radio", { name: "SLAM", exact: true }).click();
  await expect(page.getByTestId("indoor-tiles")).toBeVisible();
  // Indoor map = the merged result only.
  await page.getByRole("radio", { name: "Indoor map", exact: true }).click();
  await expect(page.getByTestId("merged-indoor-map")).toBeVisible();
  await expect(page.getByTestId("indoor-tile")).toHaveCount(0);
  await swarm.click();
  await expect(swarm).toHaveAttribute("aria-selected", "true");
  await rail.click();
  await expect(swarm).toHaveAttribute("aria-selected", "true");
  // Rail stays selected on the Swarm tab (section itself is not persisted across reloads).
  await expect(rail).toHaveAttribute("aria-current", "page");
});

test("team chat shows Qwen when the LLM answered", async ({ page }) => {
  const rig = newRig();
  rig.interpret = {
    outcome: "answer",
    lang: "en",
    reply: "Two robots are ready.",
    source: "llm",
    nlu: { source: "llm", lang: "en", kind: "status", confidence: 1 },
  };
  const { close } = await setup(page, rig);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Team command" })
    .fill("who is ready?");
  await page.getByRole("button", { name: "Interpret" }).click();
  await expect(page.locator(".chat-engine").last()).toHaveText("Qwen");
  await close();
});

test("without GPS a ground survey becomes SLAM explore, never a GPS mission", async ({
  page,
}) => {
  const rig = newRig();
  rig.interpret = {
    outcome: "call",
    goal: { name: "search" },
    proposals: [
      {
        id: "a",
        tool: "survey_area",
        robotId: "api-ugv",
        reason: "ground strip",
        args: {
          area: [
            [21.03, 105.85],
            [21.03, 105.851],
            [21.031, 105.851],
          ],
        },
      },
    ],
  };
  const { stub, close } = await setup(page, rig, false, false);
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page.getByRole("button", { name: "Start team" }).click({ delay: 1100 });
  await expect(page.getByRole("button", { name: "End team" })).toBeVisible();
  stub.setNoGps();
  await page.waitForTimeout(1500);
  await page
    .getByRole("textbox", { name: "Team command" })
    .fill("explore this area and find the victim");
  await page.getByRole("button", { name: "Interpret" }).click();
  // The dispatch goes to explore (it starts, or explore itself explains why it cannot), never a GPS mission.
  await expect(
    page.getByText(/no GPS, exploring with SLAM|Auto explore/).first(),
  ).toBeVisible();
  await page.waitForTimeout(1500);
  expect(rig.calls.some((c) => c.startsWith("create:"))).toBe(false);
  await close();
});

test("the chosen mission mode (Explore / Known position) is bold", async ({
  page,
}) => {
  const { close } = await setup(page, newRig());
  const group = page.getByRole("group", { name: "Search mode" });
  const weight = (name: string) =>
    group
      .getByRole("button", { name, exact: true })
      .evaluate((el) => Number(getComputedStyle(el).fontWeight));
  await group.getByRole("button", { name: "Explore", exact: true }).click();
  expect(await weight("Explore")).toBeGreaterThanOrEqual(700);
  expect(await weight("Known position")).toBeLessThan(700);
  await group
    .getByRole("button", { name: "Known position", exact: true })
    .click();
  expect(await weight("Known position")).toBeGreaterThanOrEqual(700);
  expect(await weight("Explore")).toBeLessThan(700);
  await close();
});
