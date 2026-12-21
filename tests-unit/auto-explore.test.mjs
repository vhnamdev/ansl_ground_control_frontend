import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import { test } from "node:test";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/lab-maps-20261204.json", import.meta.url),
    "utf8",
  ),
);

// Load the actual TS planner, schemas, stores and mission actions. Replace the backend
// IO boundaries and use deterministic zlib decoding under the simulated mission clock.
function modules(stubs) {
  const cache = new Map();
  function load(name, from = resolve(root, "src/lib/backend/auto-explore.ts")) {
    if (
      !name.startsWith(".") &&
      !name.startsWith("@/") &&
      !name.startsWith("/")
    )
      return require(name);
    let path = name.startsWith("@/")
      ? resolve(root, "src", name.slice(2))
      : resolve(dirname(from), name);
    if (!existsSync(path)) {
      if (existsSync(`${path}.ts`)) path += ".ts";
      else if (existsSync(`${path}.tsx`)) path += ".tsx";
    }
    if (stubs[path]) return stubs[path];
    if (cache.has(path)) return cache.get(path).exports;
    const loaded = { exports: {} };
    cache.set(path, loaded);
    const code = ts.transpileModule(readFileSync(path, "utf8"), {
      fileName: path,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    new Function("require", "module", "exports", code)(
      (id) => load(id, path),
      loaded,
      loaded.exports,
    );
    return loaded.exports;
  }
  return load;
}

function rig(
  t,
  {
    complete = true,
    delayCreate = false,
    missingMap,
    // Control-loop tests need room for a car to turn; real clutter geometry is tested in arc-planner.test.
    freeRoom = true,
    blockedRear = false,
    frontierAhead = false,
    blindSpot = false,
    ignoreReturnMoves = false,
    eventMode,
    stalledRobot,
    stopFailure,
    clearAlignment = true,
    resetMap = false,
    onboard = false,
    aiAnswer, // (event) => coordinator result for nav.request events
  } = {},
) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100_000 });
  const state = {
    registry: {},
    snapshots: {},
    health: {},
    arrivals: {},
    connected: { fleet: true, control: true, telemetry: true },
    principal: { subject: "operator", permissions: ["control.command"] },
  };
  const listeners = new Map(),
    maps = new Map(),
    frames = new Map(),
    homes = new Map();
  const calls = [],
    plans = new Map(),
    started = [],
    explains = [],
    events = [],
    deferred = [];
  const navEvents = new Map();
  let seq = 0;
  const store = { getState: () => state, subscribe: () => () => {} };
  const load = modules({
    [resolve(root, "src/lib/local-map.ts")]: {
      // Real DecompressionStream uses worker IO; simulated seconds must not outrun it
      // under CPU load. local-map.test.mjs covers that production decoder separately.
      decodeCells: async (bytes, width, height) => {
        const cells = inflateSync(bytes);
        assert.equal(cells.length, width * height);
        return new Uint8Array(cells);
      },
    },
    [resolve(root, "src/lib/backend/store.ts")]: {
      useBackend: store,
      newRequestId: () => `r-${++seq}`,
      dismissRuns: () => {},
      canDriveRobot: () => true,
    },
    [resolve(root, "src/lib/backend/local-map-feed.ts")]: {
      subscribeLocalMap: (_api, id, listener) => {
        listeners.set(id, listener);
        queueMicrotask(() => {
          if (id !== missingMap) listener({ robotId: id, map: maps.get(id) });
        });
        return () => listeners.delete(id);
      },
    },
    [resolve(root, "src/lib/backend/fleet-mission-session.ts")]: {
      fleetLease: (id) => ({ leaseId: `lease-${id}` }),
      releaseFleetLease: async () => {},
    },
  });
  const { VehicleType, Frame } = load("@/gen/orgcs/urp/v1/common_pb");
  const { CommandKind, MissionItemKind, OperatingModePolicy } = load(
    "@/gen/orgcs/urp/v1/identity_pb",
  );
  const { OperatingMode } = load("@/gen/orgcs/urp/v1/state_pb");
  const { MissionRunState } = load("@/gen/orgcs/urp/v1/mission_pb");
  const { UploadStatus } = load("@/gen/orgcs/api/v1/mission_service_pb");
  const { CommandStatus } = load("@/gen/orgcs/api/v1/control_service_pb");
  const { Freshness } = load("@/gen/orgcs/api/v1/telemetry_service_pb");
  for (const [i, m] of fixture.maps.entries()) {
    const id = m.robot_id;
    const pose = freeRoom
      ? { xM: 3, yM: 3, yawRad: i ? Math.PI : 0 }
      : { xM: m.pose.x_m, yM: m.pose.y_m, yawRad: m.pose.yaw_rad };
    let cellsZlib = Buffer.from(m.cells_zlib_b64, "base64");
    if (freeRoom) {
      const cells = new Uint8Array(60 * 60).fill(1);
      if ((blockedRear || frontierAhead) && i === 0)
        for (let j = 0; j < 60; j++)
          for (let x = 0; x < 60; x++)
            if (blockedRear && x < 23) cells[j * 60 + x] = 2;
            else if (x >= 50) cells[j * 60 + x] = 0;
      if (blindSpot)
        for (let j = 0; j < 60; j++)
          for (let x = 0; x < 60; x++)
            if (
              Math.hypot(
                (x + 0.5) * 0.1 - pose.xM,
                (j + 0.5) * 0.1 - pose.yM,
              ) <= 0.45
            )
              cells[j * 60 + x] = 0;
      cellsZlib = deflateSync(cells);
    }
    homes.set(id, { ...pose });
    maps.set(id, {
      width: freeRoom ? 60 : m.width,
      height: freeRoom ? 60 : m.height,
      resolutionM: freeRoom ? 0.1 : m.resolution_m,
      originXM: freeRoom ? 0 : m.origin_x_m,
      originYM: freeRoom ? 0 : m.origin_y_m,
      cellsZlib,
      pose,
      slamSession: 1,
    });
    const lat = 37 + i * 0.001,
      lon = 127 + i * 0.001;
    frames.set(id, {
      lat0: lat - pose.xM / 111320,
      lon0: lon + pose.yM / (111320 * Math.cos((lat * Math.PI) / 180)),
    });
    state.registry[id] = {
      vehicleType: VehicleType.UGV,
      enabled: true,
      connectivity: 2,
      capabilities: {
        modes: ["MANUAL", "HOLD", "MISSION"],
        operatingModePolicy: OperatingModePolicy.WEB_RC_EXCLUSIVE,
        controls: [
          CommandKind.HOLD,
          CommandKind.STOP_MOTION,
          CommandKind.ARM,
          CommandKind.MISSION_START,
          CommandKind.MISSION_PAUSE,
          CommandKind.MISSION_RESUME,
          CommandKind.SET_OPERATING_MODE,
          CommandKind.VELOCITY_SETPOINT,
          CommandKind.SET_FRAME_ALIGNMENT,
          ...(onboard ? [CommandKind.NAV_TASK, CommandKind.DISARM] : []),
          ...(resetMap ? [CommandKind.RESET_LOCAL_MAP] : []),
        ].map((kind) => ({
          kind,
          allowedModes: [],
          ...(kind === CommandKind.VELOCITY_SETPOINT
            ? {
                frame: Frame.BODY_FLU,
                setpointTimeoutMs: 250,
                limits: {
                  maxLinearXMps: 1,
                  maxLinearYMps: 0,
                  maxLinearZMps: 0,
                  maxAngularZRadps: 1,
                  minTurnRadiusM: 0.4,
                  forwardOnly: false,
                },
              }
            : {}),
        })),
        missions: {
          supported: true,
          itemKinds: [MissionItemKind.WAYPOINT],
          maxItems: 200,
        },
        telemetry: [],
        sensors: [],
        cameras: [],
      },
    };
    state.health[id] = {
      health: { adapters: [{ name: "frame_alignment", message: "own" }] },
    };
    if (onboard)
      state.health[id].health.adapters.push({
        name: "onboard_nav",
        message: "ok idle",
      });
    state.arrivals[id] = performance.now();
    state.snapshots[id] = {
      freshness: Freshness.FRESH,
      ageMs: 0n,
      state: {
        positionValid: true,
        headingDeg: 0,
        position: { latitudeDeg: lat, longitudeDeg: lon },
        mode: { armed: true, mode: "HOLD", operatingMode: OperatingMode.IDLE },
        control: { manualAuthorityEpoch: 1n },
        ...(onboard
          ? {
              navProgress: {
                taskId: "idle",
                state: "idle",
                pose: { x: pose.xM, y: pose.yM, yaw: pose.yawRad },
                path: [],
                distLeftM: 0,
                recoveries: 0,
              },
            }
          : {}),
      },
    };
  }
  const ids = fixture.maps.map((m) => m.robot_id);
  state.api = {
    audit: {
      async listRobotEvents({ robotId }) {
        return {
          events: [...(navEvents.get(robotId) || [])].reverse(),
          nextPageToken: "",
        };
      },
    },
    team: {
      postEvent(event) {
        events.push(event);
        if (eventMode === "throw") throw new Error("Log unavailable");
        if (eventMode === "reject")
          return Promise.reject(new Error("Log unavailable"));
        if (eventMode === "pending") return new Promise(() => {});
        if (aiAnswer && event.code === "nav.request")
          return Promise.resolve({ result: aiAnswer(event) });
        return Promise.resolve({});
      },
    },
    mission: {
      async createMission({ plan }) {
        calls.push({ action: "create", id: plan.robotId });
        if (delayCreate) await new Promise((done) => deferred.push(done));
        const missionId = `m-${++seq}`;
        plans.set(missionId, plan);
        return { mission: { missionId, revision: 1 } };
      },
      async publishMission({ missionId }) {
        calls.push({ action: "publish", missionId });
        return { version: { missionId, version: 1 } };
      },
      async uploadMission({ missionId, robotId }) {
        calls.push({ action: "upload", id: robotId });
        return {
          upload: {
            missionId,
            version: 1,
            checksum: "ok",
            status: UploadStatus.ACKNOWLEDGED,
          },
        };
      },
    },
    control: {
      async issueCommand({ robotId: id, command, confirmed, leaseId }) {
        calls.push({
          action: command.case,
          id,
          command,
          confirmed,
          leaseId,
          at: Date.now(),
        });
        if (command.case === "setFrameAlignment" && clearAlignment)
          state.health[id].health.adapters[0].message = "own";
        if (command.case === "stopMotion" && id === stopFailure)
          throw new Error("STOP rejected: " + "x".repeat(400));
        const st = state.snapshots[id].state;
        if (command.case === "setOperatingMode")
          st.mode = {
            armed: true,
            operatingMode: command.value.mode,
            mode:
              command.value.mode === OperatingMode.MANUAL
                ? "MANUAL"
                : "MISSION",
          };
        if (command.case === "hold" || command.case === "stopMotion")
          st.mode = {
            armed: true,
            mode: "HOLD",
            operatingMode: OperatingMode.IDLE,
          };
        if (command.case === "missionStart") {
          const missionId = command.value.missionId;
          started.push({ id, missionId });
          st.mission = { missionId, state: MissionRunState.ACTIVE };
          // Leave each first mission active until the test finishes it explicitly.
          if (
            complete &&
            id !== stalledRobot &&
            started.filter((s) => s.id === id).length > 1
          )
            finish(id, missionId);
        }
        return { command: { status: CommandStatus.APPLIED } };
      },
      async renewLease() {
        return { serverTimeUnixNs: 1_000_000_000n };
      },
      async sendSetpoint({ robotId: id, setpoint }) {
        calls.push({ action: "setpoint", id, setpoint });
        if (complete && id !== stalledRobot && setpoint.linearMps.x < 0) {
          const pose = maps.get(id).pose;
          pose.xM += 0.1 * setpoint.linearMps.x * Math.cos(pose.yawRad);
          pose.yM += 0.1 * setpoint.linearMps.x * Math.sin(pose.yawRad);
          const { lat0, lon0 } = frames.get(id);
          const latitudeDeg = lat0 + pose.xM / 111320;
          state.snapshots[id].state.position = {
            latitudeDeg,
            longitudeDeg:
              lon0 -
              pose.yM / (111320 * Math.cos((latitudeDeg * Math.PI) / 180)),
          };
        }
      },
    },
  };
  function finish(id, missionId) {
    if (ignoreReturnMoves && plans.get(missionId).name.includes("return")) {
      state.snapshots[id].state.mission = {
        missionId,
        state: MissionRunState.COMPLETED,
      };
      return;
    }
    const goal = plans.get(missionId).items.at(-1).position;
    const st = state.snapshots[id].state;
    const { lat0, lon0 } = frames.get(id);
    const pose = maps.get(id).pose;
    const x = (goal.latitudeDeg - lat0) * 111320;
    const y =
      (lon0 - goal.longitudeDeg) *
      111320 *
      Math.cos((goal.latitudeDeg * Math.PI) / 180);
    // A car arrives tangent to the final arc, rather than facing the start-to-end chord.
    const points = [
      [pose.xM, pose.yM],
      ...plans
        .get(missionId)
        .items.map(({ position: p }) => [
          (p.latitudeDeg - lat0) * 111320,
          (lon0 - p.longitudeDeg) *
            111320 *
            Math.cos((p.latitudeDeg * Math.PI) / 180),
        ]),
    ];
    const [a, b, c] = points.slice(-3);
    if (points.length === 2) {
      const chord = Math.atan2(y - pose.yM, x - pose.xM) - pose.yawRad;
      pose.yawRad += 2 * Math.atan2(Math.sin(chord), Math.cos(chord));
    } else {
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const ac = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const curvature =
        (2 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))) /
        (ab * bc * ac);
      pose.yawRad =
        Math.atan2(c[1] - b[1], c[0] - b[0]) +
        Math.asin(Math.max(-1, Math.min(1, (curvature * bc) / 2)));
    }
    pose.xM = x;
    pose.yM = y;
    st.position = {
      latitudeDeg: goal.latitudeDeg,
      longitudeDeg: goal.longitudeDeg,
    };
    st.mission = { missionId, state: MissionRunState.COMPLETED };
    listeners.get(id)?.({ robotId: id, map: maps.get(id) });
  }
  const explore = load("@/lib/backend/auto-explore");
  const actions = load("@/lib/backend/team-actions");
  const { useTeam } = load("@/lib/team-store");
  useTeam.getState().patch({
    started: true,
    sessionId: "session-explore",
    roles: Object.fromEntries(ids.map((id) => [id, "scout"])),
  });
  useTeam.subscribe((s) => {
    if (s.explain) explains.push(s.explain);
  });
  let run;
  t.after(async () => {
    explore.cancelAutoExplore();
    deferred.splice(0).forEach((done) => done());
    await run;
  });
  async function until(ok, ticks = 1000) {
    for (let i = 0; i < ticks; i++) {
      if (ok()) return;
      t.mock.timers.tick(100);
      for (const [id, listener] of listeners)
        if (id !== missingMap) listener({ robotId: id, map: maps.get(id) });
      await new Promise(setImmediate);
    }
    assert.fail(
      `condition timed out: ${JSON.stringify(useTeam.getState().explore)}; plans ${JSON.stringify(
        events
          .filter((e) => e.attributes.step === "plan")
          .slice(-6)
          .map((e) => e.attributes),
      )}; calls ${JSON.stringify(calls.map((c) => c.action))}`,
    );
  }
  return {
    ids,
    state,
    calls,
    plans,
    started,
    maps,
    homes,
    listeners,
    explains,
    events,
    useTeam,
    explore,
    actions,
    onboard: load("@/lib/backend/onboard-explore"),
    navEvents,
    MissionRunState,
    CommandStatus,
    OperatingMode,
    start: () => (run = explore.startAutoExplore()),
    until,
    advance: async (ms) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 100) {
        t.mock.timers.tick(100);
        for (const [id, listener] of listeners)
          if (id !== missingMap) listener({ robotId: id, map: maps.get(id) });
        await new Promise(setImmediate);
      }
    },
    finishFirst: (robotId) =>
      started
        .slice(0, 2)
        .filter(({ id }) => !robotId || id === robotId)
        .forEach(({ id, missionId }) => finish(id, missionId)),
    releaseCreates: () => deferred.splice(0).forEach((done) => done()),
  };
}

test("both own-frame robots explore concurrently, publish reasoning/routes, return and HOLD", async (t) => {
  const r = rig(t);
  r.start();
  await r.until(() => r.started.length === 2);
  assert.deepEqual(new Set(r.started.map((p) => p.id)), new Set(r.ids));
  assert.ok(
    r.ids.every((id) => r.state.snapshots[id].state.mission.state === 3),
  );
  await r.until(() => r.useTeam.getState().proposals.length === 2);
  assert.equal(r.useTeam.getState().explain.nlu, undefined);
  const steps = r.useTeam.getState().explain.steps;
  assert.deepEqual(
    steps.map((s) => s.name),
    ["explore", "read_map", "plan", "go_to", "mission_state"],
  );
  assert.ok(steps.every((s) => s.$typeName === "orgcs.api.v1.Step" && s.ok));
  assert.match(
    steps[1].detail,
    /own SLAM map; known free .* m², unknown .* m²/,
  );
  assert.match(steps[2].detail, /Arc curvature .*length .*clearance/);
  // Coordinator polling and a response already in flight cannot replace local reasoning.
  const seq = r.useTeam.getState().explain.seq;
  await r.actions.pollDetections(new Date(), new Set());
  const { InterpretResponseSchema } = modules({})(
    "@/gen/orgcs/api/v1/team_service_pb",
  );
  await r.actions.applyResult(
    require("@bufbuild/protobuf").create(InterpretResponseSchema, {
      reply: "old coordinator result",
      goal: { name: "other" },
    }),
    "map.tick",
  );
  assert.equal(r.useTeam.getState().explain.seq, seq);
  assert.equal(r.useTeam.getState().goal, "explore");
  r.finishFirst();
  await r.until(() => !r.useTeam.getState().explore.running);
  assert.equal(
    r.useTeam.getState().explore.message,
    "Explore finished: ugv-201 home; ugv-202 home",
    JSON.stringify(
      r.events
        .filter((e) => e.attributes.step === "plan")
        .map((e) => e.attributes.detail),
    ),
  );
  assert.equal(r.useTeam.getState().explore.finished, true);
  assert.equal(r.listeners.size, 0);
  for (const id of r.ids) {
    assert.equal(r.state.snapshots[id].state.mode.mode, "HOLD");
    const cards = r.useTeam
      .getState()
      .proposals.filter((p) => p.robotId === id);
    assert.ok(cards.some((p) => p.args.phase === "return"));
    assert.ok(cards.length <= 4);
    assert.ok(
      cards.every(
        (p) =>
          !p.sendable && p.state === "done" && p.route.length > 1 && p.reason,
      ),
    );
    const original = r.homes.get(id);
    const home = r.maps.get(id).pose;
    assert.ok(Math.hypot(original.xM - home.xM, original.yM - home.yM) <= 0.4);
  }
  assert.ok(
    [...r.plans.values()].every(
      (p) =>
        p.defaults.speedMps === 0.25 && p.defaults.acceptanceRadiusM === 0.2,
    ),
  );
});

test("Stop team stops, disarms, puts ground robots in MANUAL and ends the team", async (t) => {
  const r = rig(t);
  await r.actions.stopAndEndTeam();
  for (const id of r.ids) {
    const seq = r.calls.filter((c) => c.id === id).map((c) => c.action);
    // The rig robots lack the disarm capability (issue() refuses it); real UGVs disarm before MANUAL.
    assert.ok(
      seq.indexOf("stopMotion") < seq.lastIndexOf("setOperatingMode"),
      seq.join(),
    );
    if (seq.includes("disarm"))
      assert.ok(
        seq.indexOf("disarm") < seq.lastIndexOf("setOperatingMode"),
        seq.join(),
      );
    const manual = r.calls
      .filter((c) => c.id === id && c.action === "setOperatingMode")
      .at(-1);
    assert.equal(manual.command.value.mode, r.OperatingMode.MANUAL);
  }
  assert.equal(r.useTeam.getState().started, false);
  assert.equal(r.useTeam.getState().mergeReady, true);
});

test("Stop team drops the proposals' routes but keeps the pending cards", async (t) => {
  const r = rig(t);
  const [a] = r.ids;
  r.useTeam.getState().patch({
    proposals: [
      {
        id: "c1",
        pid: "p1",
        tool: "go_to",
        robotId: a,
        args: {},
        text: "x",
        state: "pending",
        route: [
          [1, 2],
          [3, 4],
        ],
      },
    ],
  });
  await r.actions.stopTeam();
  const [card] = r.useTeam.getState().proposals;
  assert.equal(card.route, undefined);
  assert.equal(card.state, "pending");
});

test("Stop team still sends STOP when the map cleanup throws", async (t) => {
  const r = rig(t);
  r.useTeam.getState().patch({
    proposals: [
      {
        robotId: r.ids[0],
        route: [[1, 2]],
        some() {
          throw new Error("boom");
        },
      },
    ],
  });
  await r.actions.stopTeam();
  assert.ok(
    r.calls.some((c) => c.action === "stopMotion" && c.id === r.ids[0]),
  );
});

test("AI tasks are sent without Send, a later step only after the earlier one finished", async (t) => {
  const r = rig(t);
  const [a] = r.ids;
  const card = (id, pid, tool, after) => ({
    id,
    pid,
    tool,
    robotId: a,
    args: {},
    text: tool,
    sendable: true,
    state: "pending",
    after,
  });
  r.useTeam.getState().patch({
    proposals: [card("c1", "p1", "hold", []), card("c2", "p2", "hold", ["p1"])],
  });
  r.state.snapshots[a].state.mission = {
    state: r.MissionRunState.ACTIVE,
    missionId: "m",
  };
  r.actions.pumpDispatch();
  await r.until(() => r.useTeam.getState().proposals[0].state === "done");
  r.actions.pumpDispatch();
  assert.equal(
    r.calls.filter((c) => c.action === "hold").length,
    1,
    "step 2 waits while the robot is busy",
  );
  r.state.snapshots[a].state.mission = {
    state: r.MissionRunState.COMPLETED,
    missionId: "m",
  };
  r.actions.pumpDispatch();
  await r.until(() => r.useTeam.getState().proposals[1].state === "done");
  assert.equal(r.calls.filter((c) => c.action === "hold").length, 2);
});

test("Stop during mission creation cancels both and never publishes/uploads/starts a later hop", async (t) => {
  const r = rig(t, { delayCreate: true });
  r.start();
  await r.until(
    () => r.calls.filter((c) => c.action === "create").length === 2,
  );
  await r.actions.stopTeam();
  r.releaseCreates();
  await r.until(() => r.listeners.size === 0);
  assert.equal(r.useTeam.getState().explore.finished, false);
  assert.deepEqual(
    new Set(r.calls.filter((c) => c.action === "stopMotion").map((c) => c.id)),
    new Set(r.ids),
  );
  assert.ok(
    !r.calls.some((c) =>
      ["publish", "upload", "missionStart"].includes(c.action),
    ),
  );
  assert.match(
    r.useTeam.getState().explore.message,
    /Explore finished: ugv-201 stopped: Auto explore stopped\.; ugv-202 stopped: Auto explore stopped\./,
  );
});

test("aligned disarmed robots automatically clear alignment before recording homes and explore together", async (t) => {
  const r = rig(t);
  for (const id of r.ids) {
    r.state.health[id].health.adapters[0].message =
      "aligned ref=ugv-201 session=1";
    r.state.snapshots[id].state.mode.armed = false;
  }
  r.start();
  await r.until(() => r.started.length === 2);
  const clears = r.calls.filter((c) => c.action === "setFrameAlignment");
  assert.deepEqual(new Set(clears.map((c) => c.id)), new Set(r.ids));
  for (const c of clears) {
    assert.equal(c.confirmed, true);
    assert.deepEqual(c.command, {
      case: "setFrameAlignment",
      value: { clear: true },
    });
    const events = r.events.filter((e) => e.robotId === c.id);
    const cleared = events.findIndex(
      (e) => e.attributes.step === "clear_alignment",
    );
    const home = events.findIndex((e) => e.attributes.step === "home");
    assert.ok(cleared >= 0 && home > cleared);
  }
  assert.ok(!r.calls.some((c) => c.action === "mergeLocalMaps"));
  r.finishFirst();
  await r.until(() => !r.useTeam.getState().explore.running);
  assert.equal(r.useTeam.getState().explore.finished, true);
});

for (const failure of ["armed", "timeout"]) {
  test(`alignment preparation ${failure} excludes only that robot`, async (t) => {
    const r = rig(t, { clearAlignment: false });
    const [id, peer] = r.ids;
    r.state.health[id].health.adapters[0].message =
      "aligned ref=ugv-201 session=1";
    r.state.snapshots[id].state.mode.armed = failure === "armed";
    r.start();
    await r.until(() => r.started.some((s) => s.id === peer));
    assert.ok(!r.started.some((s) => s.id === id));
    const clears = r.calls.filter((c) => c.action === "setFrameAlignment");
    assert.equal(clears.length, failure === "armed" ? 0 : 1);
    assert.equal(r.useTeam.getState().explore.running, true);
    r.finishFirst(peer);
    await r.until(() => !r.useTeam.getState().explore.running);
    assert.match(
      r.useTeam.getState().explore.message,
      failure === "armed"
        ? /while this robot is armed/
        : /did not become own within 5 s/,
    );
    assert.match(r.useTeam.getState().explore.message, /ugv-202 home/);
    assert.equal(r.useTeam.getState().explore.finished, true);
    assert.ok(
      r.events.some(
        (e) =>
          e.robotId === id &&
          e.attributes.step === "clear_alignment" &&
          e.attributes.ok === "false",
      ),
    );
    assert.ok(
      !r.events.some((e) => e.attributes.step === "stop" && e.robotId === peer),
    );
  });
}

test("SLAM session change requires two different known non-zero sessions", () => {
  const { slamSessionChanged } = modules({})("@/lib/backend/auto-explore");
  assert.equal(slamSessionChanged(1, 2), true);
  assert.equal(slamSessionChanged(2, 1), true);
  for (const [home, next] of [
    [1, 1],
    [0, 1],
    [1, 0],
    [0, 0],
    [undefined, 1],
    [1, undefined],
  ])
    assert.equal(slamSessionChanged(home, next), false);
});

for (const frame of ["full map", "pose only", "initially unknown session"]) {
  test(`SLAM restart in a ${frame} stops only that robot and its peer returns home`, async (t) => {
    const r = rig(t);
    const [id, peer] = r.ids;
    if (frame === "initially unknown session") r.maps.get(id).slamSession = 0;
    r.start();
    await r.until(() => r.started.length === 2);
    // An unknown session between known sessions must not erase the home's baseline.
    r.listeners.get(id)({
      robotId: id,
      map: { pose: r.maps.get(id).pose, slamSession: 0 },
    });
    if (frame === "initially unknown session")
      r.listeners.get(id)({
        robotId: id,
        map: { pose: r.maps.get(id).pose, slamSession: 1 },
      });
    const map =
      frame === "full map"
        ? { ...r.maps.get(id), slamSession: 2 }
        : { pose: r.maps.get(id).pose, slamSession: 2 };
    r.listeners.get(id)({ robotId: id, map });
    // Even a later old-session frame cannot undo the reset failure.
    await r.until(() =>
      r.calls.some((c) => c.action === "stopMotion" && c.id === id),
    );
    assert.equal(r.useTeam.getState().explore.running, true);
    assert.ok(
      !r.events.some((e) => e.attributes.step === "stop" && e.robotId === peer),
    );
    r.finishFirst(peer);
    await r.until(() => !r.useTeam.getState().explore.running);
    assert.equal(
      r.useTeam.getState().explore.message,
      "Explore finished: ugv-201 stopped: SLAM restarted: its map and start position were lost; ugv-202 home",
    );
    assert.equal(r.useTeam.getState().explore.finished, true);
  });
}

test("a frame change stops only its robot while its peer returns home", async (t) => {
  const r = rig(t);
  r.start();
  await r.until(() => r.started.length === 2);
  r.state.health[r.ids[0]].health.adapters[0].message =
    "aligned ref=ugv-201 session=1";
  await r.until(() =>
    r.calls.some((c) => c.id === r.ids[0] && c.action === "stopMotion"),
  );
  assert.equal(r.useTeam.getState().explore.running, true);
  assert.ok(
    !r.calls.some((c) => c.id === r.ids[1] && c.action === "stopMotion"),
  );
  r.finishFirst(r.ids[1]);
  await r.until(() => !r.useTeam.getState().explore.running);
  await r.until(() => r.listeners.size === 0);
  assert.match(
    r.useTeam.getState().explore.message,
    /Explore finished: ugv-201 stopped: Frame alignment.*; ugv-202 home/,
  );
  const error = r.explains
    .flatMap((e) => e.steps)
    .find((s) => s.name === "stop" && !s.ok);
  assert.equal(error.name, "stop");
  assert.equal(error.ok, false);
  assert.match(error.detail, /ugv-201/);
  assert.deepEqual(
    new Set(
      r.events
        .filter((e) => e.attributes.step === "stop")
        .map((e) => e.robotId),
    ),
    new Set([r.ids[0]]),
  );
});

test("first local map timeout excludes only its robot", async (t) => {
  const r = rig(t, { missingMap: "ugv-202" });
  r.start();
  await r.until(() => r.started.length === 1, 200);
  assert.equal(r.started[0].id, r.ids[0]);
  r.finishFirst(r.ids[0]);
  await r.until(() => !r.useTeam.getState().explore.running);
  assert.match(
    r.useTeam.getState().explore.message,
    /ugv-201 home; ugv-202 stopped: No own local map received within 10 s/,
  );
  assert.deepEqual(
    new Set(
      r.events
        .filter((e) => e.attributes.step === "stop")
        .map((e) => e.robotId),
    ),
    new Set([r.ids[1]]),
  );
  await r.until(() => r.listeners.size === 0);
});

test("blocked rear skips three targets before stopping only its robot", async (t) => {
  const r = rig(t, {
    freeRoom: true,
    blockedRear: true,
    stalledRobot: "ugv-201",
  });
  r.start();
  await r.until(() => r.started.length === 2);
  r.finishFirst(r.ids[1]);
  await r.until(() => !r.useTeam.getState().explore.running, 1500);
  assert.match(
    r.useTeam.getState().explore.message,
    /ugv-201 stopped: Stuck and an obstacle is mapped behind it after 3 replans.*; ugv-202 home/,
  );
  assert.ok(
    r.explains.some((e) => e.steps.some((s) => s.name === "back_up" && !s.ok)),
  );
  assert.ok(
    !r.calls.some((c) => c.action === "setpoint" && c.id === "ugv-201"),
  );
  assert.equal(
    r.events.filter(
      (e) =>
        e.attributes.step === "back_up" &&
        e.attributes.detail.includes("skipping target"),
    ).length,
    3,
  );
  assert.equal(r.started.filter((s) => s.id === r.ids[0]).length, 4);
  assert.ok(
    !r.events.some(
      (e) => e.attributes.step === "stop" && e.robotId === r.ids[1],
    ),
  );
});

test("no forward arc requests immediate straight reverse, ignores the rear blind spot, and Stop ends input", async (t) => {
  const r = rig(t, { complete: false, freeRoom: true, blindSpot: true });
  r.start();
  await r.until(
    () =>
      r.calls.some(
        (c) => c.action === "setpoint" && c.setpoint.linearMps.x < 0,
      ),
    250,
  );
  const reverse = r.calls.find(
    (c) => c.action === "setpoint" && c.setpoint.linearMps.x < 0,
  );
  assert.equal(
    r.started.length,
    0,
    "reverse without waiting for a blocked mission",
  );
  assert.ok(
    r.events.some(
      (e) =>
        e.attributes.step === "plan" &&
        /No collision-free forward arc/.test(e.attributes.detail),
    ),
  );
  assert.equal(r.state.snapshots[reverse.id].state.mode.mode, "MANUAL");
  assert.deepEqual(reverse.setpoint.angularRadps, { x: 0, y: 0, z: 0 });
  assert.deepEqual(reverse.setpoint.linearMps, { x: -0.25, y: 0, z: 0 });
  await r.actions.stopTeam();
  await r.until(() => r.listeners.size === 0);
  assert.ok(
    r.calls.some(
      (c) =>
        c.action === "setpoint" &&
        c.id === reverse.id &&
        c.setpoint.inputEnd &&
        c.setpoint.linearMps.x === 0,
    ),
  );
});

test("after arc-planner reverse, exploration reads the refreshed map and replans", async (t) => {
  const r = rig(t, { complete: false, blindSpot: true });
  r.start();
  await r.until(() =>
    r.calls.some((c) => c.action === "setpoint" && c.setpoint.linearMps.x < 0),
  );
  assert.equal(r.started.length, 0);
  for (const m of r.maps.values())
    m.cellsZlib = deflateSync(new Uint8Array(m.width * m.height).fill(1));
  await r.until(() => r.started.length === 2);
  const end = r.calls.findIndex(
    (c) => c.action === "setpoint" && c.setpoint.inputEnd,
  );
  const start = r.calls.findIndex((c) => c.action === "missionStart");
  assert.ok(end >= 0 && start > end);
  assert.ok(
    r.explains.some((e) =>
      e.steps.some(
        (s) => s.name === "plan" && s.ok && /Arc curvature/.test(s.detail),
      ),
    ),
  );
});

test("stuck rule requires eight ACTIVE seconds and strictly less than 0.05 m", () => {
  const load = modules({});
  const { isExploreStuck } = load("@/lib/backend/auto-explore");
  const { MissionRunState: S } = load("@/gen/orgcs/urp/v1/mission_pb");
  assert.equal(isExploreStuck(S.ACTIVE, 7999, 0), false);
  assert.equal(isExploreStuck(S.ACTIVE, 8000, 0.049), true);
  assert.equal(isExploreStuck(S.ACTIVE, 8000, 0.05), false);
  assert.equal(isExploreStuck(S.ACTIVE, 9000, 0.1), false);
  for (const state of [
    undefined,
    S.IDLE,
    S.UPLOADED,
    S.PAUSED,
    S.COMPLETED,
    S.ABORTED,
    S.FAILED,
  ])
    assert.equal(isExploreStuck(state, 20_000, 0), false);
});

test("pausing resets the stuck window and CA has eight fresh ACTIVE seconds to recover", async (t) => {
  const r = rig(t, { complete: false, freeRoom: true });
  r.start();
  await r.until(() => r.started.length === 2);
  await r.advance(4000);
  assert.ok(!r.calls.some((c) => c.action === "stopMotion"));
  for (const id of r.ids)
    r.state.snapshots[id].state.mission.state = r.MissionRunState.PAUSED;
  await r.advance(5000);
  r.state.snapshots[r.ids[0]].state.mission.state = r.MissionRunState.ACTIVE;
  await r.advance(7500);
  assert.ok(
    !r.calls.some((c) => c.id === r.ids[0] && c.action === "stopMotion"),
  );
  await r.until(() =>
    r.calls.some((c) => c.id === r.ids[0] && c.action === "stopMotion"),
  );
  await r.actions.stopTeam();
});

for (const failure of [
  "position",
  "ABORTED",
  "FAILED",
  "stale map",
  "timeout",
  "no route",
  "STOP rejected",
]) {
  test(`${failure} is isolated to its robot and its peer still reaches home`, async (t) => {
    const r = rig(t, {
      stopFailure: failure === "STOP rejected" ? "ugv-201" : undefined,
    });
    r.start();
    await r.until(() => r.started.length === 2);
    const id = r.ids[0],
      peer = r.ids[1];
    const st = r.state.snapshots[id].state;
    r.state.snapshots[peer].state.mission.state = r.MissionRunState.PAUSED;
    let reason;
    if (failure === "position" || failure === "STOP rejected") {
      st.positionValid = false;
      reason = /LiDAR\/position lost/;
    } else if (failure === "ABORTED" || failure === "FAILED") {
      st.mission.state = r.MissionRunState[failure];
      reason = /mission stopped/;
    } else if (failure === "stale map") {
      st.mission.state = r.MissionRunState.PAUSED;
      r.listeners.delete(id);
      reason = /local map stopped updating/;
    } else if (failure === "timeout") {
      st.mission.state = r.MissionRunState.PAUSED;
      r.finishFirst(peer);
      reason = /waypoint in time/;
    } else {
      r.finishFirst(id);
      const m = r.maps.get(id);
      m.pose.xM += 2;
      st.position.latitudeDeg += 2 / 111320;
      const cells = new Uint8Array(m.width * m.height).fill(2);
      const home = r.homes.get(id);
      for (let j = 0; j < m.height; j++)
        for (let i = 0; i < m.width; i++)
          if (
            Math.hypot(
              m.originXM + (i + 0.5) * m.resolutionM - home.xM,
              m.originYM + (j + 0.5) * m.resolutionM - home.yM,
            ) < 0.7
          )
            cells[j * m.width + i] = 1;
      m.cellsZlib = deflateSync(cells);
      reason = /No passable route home/;
    }
    await r.until(
      () => r.calls.some((c) => c.action === "stopMotion" && c.id === id),
      600,
    );
    if (failure !== "timeout")
      assert.equal(r.useTeam.getState().explore.running, true);
    assert.ok(
      !r.events.some((e) => e.attributes.step === "stop" && e.robotId === peer),
    );
    r.finishFirst(peer);
    await r.until(() => !r.useTeam.getState().explore.running);
    const message = r.useTeam.getState().explore.message;
    assert.match(
      message,
      /Explore finished: ugv-201 stopped: .*; ugv-202 home/,
    );
    assert.match(message, reason);
    assert.doesNotMatch(message, /complete/i);
    assert.ok(
      !r.events.some((e) => e.attributes.step === "stop" && e.robotId === peer),
    );
    if (failure === "STOP rejected") {
      const event = r.events.find((e) =>
        e.attributes.detail.includes("STOP failed"),
      );
      assert.ok(event.attributes.detail.length <= 300); // capped; STOP now goes through sendStop
      assert.equal(event.attributes.ok, "false");
    }
  });
}

test("more than three consecutive backups stops only that robot", async (t) => {
  const r = rig(t, {
    freeRoom: true,
    frontierAhead: true,
    stalledRobot: "ugv-201",
  });
  r.start();
  await r.until(() => r.started.length === 2);
  r.finishFirst(r.ids[1]);
  await r.until(() => !r.useTeam.getState().explore.running, 1500);
  assert.match(
    r.useTeam.getState().explore.message,
    /ugv-201 stopped: Stuck again after 3 back-ups.*; ugv-202 home/,
  );
  assert.equal(
    r.events.filter(
      (e) =>
        e.robotId === r.ids[0] &&
        e.attributes.step === "back_up" &&
        e.attributes.ok === "true",
    ).length,
    3,
  );
  assert.ok(
    !r.events.some(
      (e) => e.attributes.step === "stop" && e.robotId === r.ids[1],
    ),
  );
});

for (const failure of [
  "cancel",
  "session ended",
  "session changed",
  "backend stream disconnected",
  "backend removed",
]) {
  test(`${failure} stops both robots`, async (t) => {
    const r = rig(t, { complete: false });
    r.start();
    await r.until(() => r.started.length === 2);
    if (failure === "cancel") r.explore.cancelAutoExplore();
    else if (failure === "session ended")
      r.useTeam.getState().patch({ started: false });
    else if (failure === "session changed")
      r.useTeam.getState().patch({ sessionId: "different" });
    else if (failure === "backend stream disconnected")
      r.state.connected.telemetry = false;
    else r.state.api = null;
    await r.until(() => !r.useTeam.getState().explore.running);
    await r.until(() => r.listeners.size === 0);
    assert.equal(r.useTeam.getState().explore.finished, false);
    if (failure !== "backend removed")
      assert.deepEqual(
        new Set(
          r.calls.filter((c) => c.action === "stopMotion").map((c) => c.id),
        ),
        new Set(r.ids),
      );
    assert.match(
      r.useTeam.getState().explore.message,
      /ugv-201 stopped: .*; ugv-202 stopped:/,
    );
    assert.doesNotMatch(r.useTeam.getState().explore.message, /complete/i);
  });
}

for (const eventMode of ["throw", "reject", "pending"]) {
  test(`explore.log ${eventMode} cannot block or fail exploration`, async (t) => {
    const r = rig(t, { eventMode });
    r.start();
    await r.until(() => r.started.length === 2);
    r.finishFirst();
    await r.until(() => !r.useTeam.getState().explore.running);
    assert.equal(
      r.useTeam.getState().explore.message,
      "Explore finished: ugv-201 home; ugv-202 home",
    );
    for (const id of r.ids) {
      const events = r.events.filter((e) => e.robotId === id);
      for (const name of [
        "explore",
        "home",
        "read_map",
        "plan",
        "go_to",
        "mission_state",
        "status",
      ])
        assert.ok(events.some((e) => e.attributes.step === name));
      assert.ok(events.some((e) => e.attributes.phase === "return"));
      assert.equal(events.at(-1).attributes.phase, "home");
    }
    for (const event of r.events) {
      assert.equal(event.sessionId, "session-explore");
      assert.equal(event.code, "explore.log");
      assert.deepEqual(Object.keys(event.attributes).sort(), [
        "detail",
        "hop",
        "ok",
        "phase",
        "step",
      ]);
      assert.ok(
        Object.values(event.attributes).every((v) => typeof v === "string"),
      );
      assert.ok(["true", "false"].includes(event.attributes.ok));
      assert.ok(event.attributes.detail.length <= 300);
      assert.deepEqual(event.detections, []);
      assert.deepEqual(event.area, []);
    }
  });
}

test("explore command gates require two UGVs and a started team, with no alignment prep", (t) => {
  const r = rig(t);
  assert.equal(r.explore.isExploreCommand("khám phá"), true);
  assert.equal(r.explore.isExploreCommand("explore"), true);
  assert.equal(r.explore.autoExploreBlock(), undefined);
  r.useTeam.getState().patch({ started: false });
  assert.match(r.explore.autoExploreBlock(), /Start the team/);
  r.useTeam.getState().patch({ started: true });
  for (const status of [
    "aligned ref=ugv-201 session=1",
    "stale ref=ugv-201 session=1 current=2",
    "unknown",
  ]) {
    r.state.health[r.ids[1]].health.adapters[0].message = status;
    assert.equal(r.explore.autoExploreBlock(), undefined);
  }
  r.state.health[r.ids[1]].health.adapters[0].message = "own";
  r.state.registry[r.ids[1]].vehicleType = 3;
  assert.match(r.explore.autoExploreBlock(), /ground UGVs/);
  r.useTeam.getState().patch({ roles: { [r.ids[0]]: "scout" } });
  assert.match(r.explore.autoExploreBlock(), /exactly two/);
});

test("hop cards retain only the last four routes per robot", async (t) => {
  const r = rig(t, { freeRoom: true });
  r.start();
  await r.until(() => r.started.length === 2);
  r.finishFirst();
  await r.until(
    () => r.ids.every((id) => r.started.filter((p) => p.id === id).length >= 6),
    1000,
  );
  await r.until(() =>
    r.ids.every(
      (id) =>
        r.useTeam.getState().proposals.filter((p) => p.robotId === id)
          .length === 4,
    ),
  );
  for (const id of r.ids) {
    const cards = r.useTeam
      .getState()
      .proposals.filter((p) => p.robotId === id);
    assert.ok(cards.every((p) => p.args.hop > 2));
  }
  await r.actions.stopTeam();
});

test("each return gives up after its own ten unsuccessful home hops", async (t) => {
  const r = rig(t, { ignoreReturnMoves: true });
  r.start();
  await r.until(() => r.started.length === 2);
  r.finishFirst();
  await r.until(() => !r.useTeam.getState().explore.running, 1500);
  assert.match(
    r.useTeam.getState().explore.message,
    /Could not get within 0.4 m of home after 10 return hops/,
  );
  assert.ok(
    r.ids.some(
      (id) =>
        [...r.plans.values()].filter(
          (p) => p.robotId === id && p.name.includes("return"),
        ).length === 10,
    ),
  );
  assert.deepEqual(
    new Set(r.calls.filter((c) => c.action === "stopMotion").map((c) => c.id)),
    new Set(r.ids),
  );
});

test("reasoning panel renders generated explore steps when NLU is absent", () => {
  const { create } = require("@bufbuild/protobuf");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { StepSchema } = modules({})("@/gen/orgcs/api/v1/team_service_pb");
  const state = {
    explainShow: true,
    goal: "explore",
    proposals: [],
    explain: {
      seq: 1,
      input: "explore: ugv-201 hop 1",
      lang: "en",
      steps: [
        create(StepSchema, {
          kind: "skill",
          name: "explore",
          ok: true,
          detail: "ugv-201: phase explore, hop 1",
        }),
        create(StepSchema, {
          kind: "tool",
          name: "read_map",
          permission: "READ",
          ok: true,
          detail: "Own map: known free 10 m², unknown 20 m²",
        }),
        create(StepSchema, {
          kind: "tool",
          name: "go_to",
          permission: "PROPOSE",
          ok: true,
          detail: "ugv-201 → target, 0.25 m/s",
        }),
      ],
    },
  };
  const load = modules({
    [resolve(root, "src/lib/team-store.ts")]: {
      useTeam: (select) => select(state),
    },
    [resolve(root, "src/lib/backend/team-actions.ts")]: {
      loadCatalog: async () => {},
    },
    [resolve(root, "src/lib/store.ts")]: {
      useGcs: (select) => select({ language: "en" }),
    },
    [resolve(root, "src/lib/i18n.ts")]: { useI18n: () => (text) => text },
  });
  const { TeamExplain } = load(
    resolve(root, "src/components/backend/team-explain.tsx"),
  );
  // Reduced-motion playback shows all steps immediately, without browser timers or NLU.
  const original = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    const html = renderToStaticMarkup(createElement(TeamExplain));
    assert.match(html, /read_map/);
    assert.match(html, /go_to/);
    assert.match(html, /Own map: known free/);
    assert.doesNotMatch(html, /undefined/);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});

test("reset wait requires a full grid received at least 1.2 s after the command", () => {
  const { isResetMapReady } = modules({})("@/lib/backend/auto-explore");
  assert.equal(isResetMapReady(undefined, 2200, 1000), false);
  assert.equal(isResetMapReady({ width: 0 }, 2200, 1000), false);
  assert.equal(isResetMapReady({ width: 4 }, 999, 1000), false);
  assert.equal(isResetMapReady({ width: 4 }, 2199, 1000), false);
  assert.equal(isResetMapReady({ width: 4 }, 2200, 1000), true);
  assert.equal(isResetMapReady({ width: 4 }, 2300, 1000), true);
});

test("explore resets each capable robot before recording home, preserving SLAM session", async (t) => {
  const r = rig(t, { resetMap: true });
  r.start();
  await r.until(
    () => r.calls.filter((c) => c.action === "resetLocalMap").length === 2,
  );
  assert.equal(
    r.calls.some((c) => c.action === "create"),
    false,
  );
  assert.equal(
    r.events.some((e) => e.attributes.step === "home"),
    false,
  );
  await r.advance(1000);
  assert.equal(
    r.events.some((e) => e.attributes.step === "home"),
    false,
  );
  await r.until(() => r.started.length === 2);
  for (const id of r.ids) {
    const reset = r.calls.find(
      (c) => c.id === id && c.action === "resetLocalMap",
    );
    assert.deepEqual(reset.command, { case: "resetLocalMap", value: {} });
    assert.ok(
      r.calls.find((c) => c.id === id && c.action === "missionStart").at >=
        reset.at + 1200,
    );
    assert.equal(r.maps.get(id).slamSession, 1);
    const steps = r.events
      .filter((e) => e.robotId === id)
      .map((e) => e.attributes.step);
    assert.ok(steps.indexOf("reset_map") < steps.indexOf("home"));
  }
  assert.ok(
    r.explains.some((e) =>
      e.steps.some((s) => s.name === "reset_map" && s.permission === "PROPOSE"),
    ),
  );
  assert.ok(
    r.explains.some((e) =>
      e.steps.some(
        (s) => s.name === "reset_map" && s.permission === "READ" && s.ok,
      ),
    ),
  );
});

test("pose-only traffic after reset fails only that robot after 6 s", async (t) => {
  const r = rig(t, { resetMap: true });
  r.start();
  await r.until(
    () => r.calls.filter((c) => c.action === "resetLocalMap").length === 2,
  );
  const id = r.ids[0];
  // The initial full grid is retained, but subsequent pose-only receipts cannot refresh it.
  r.maps.set(id, {
    ...r.maps.get(id),
    width: 0,
    height: 0,
    cellsZlib: new Uint8Array(),
  });
  await r.advance(6500);
  assert.ok(
    r.events.some(
      (e) =>
        e.robotId === id &&
        e.attributes.step === "reset_map" &&
        e.attributes.ok === "false" &&
        /local map did not restart/.test(e.attributes.detail),
    ),
  );
  assert.equal(
    r.started.some((s) => s.id === id),
    false,
  );
  assert.ok(r.started.some((s) => s.id === r.ids[1]));
  assert.ok(r.calls.some((c) => c.id === id && c.action === "stopMotion"));
});

test("older edges explain that explore did not clear their maps and continue", async (t) => {
  const r = rig(t);
  r.start();
  await r.until(() => r.started.length === 2);
  assert.equal(
    r.calls.some((c) => c.action === "resetLocalMap"),
    false,
  );
  for (const id of r.ids)
    assert.ok(
      r.events.some(
        (e) =>
          e.robotId === id &&
          e.attributes.step === "reset_map" &&
          /map was not cleared \(older edge\)/.test(e.attributes.detail),
      ),
    );
});

test("auto explore blocks a robot reporting GPS navigation", (t) => {
  const r = rig(t);
  const id = r.ids[0];
  r.state.health[id].health.adapters.push({
    name: "nav_source",
    message: "gps",
  });
  assert.equal(
    r.explore.autoExploreBlock(),
    `${id} is on GPS (outdoor); explore needs SLAM`,
  );
  r.state.health[id].health.adapters.at(-1).message = "slam";
  assert.equal(r.explore.autoExploreBlock(), undefined);
});

test("auto explore allows GPS navigation when both robots run onboard nav", (t) => {
  const r = rig(t, { onboard: true });
  r.state.health[r.ids[0]].health.adapters.push({
    name: "nav_source",
    message: "gps",
  });
  assert.equal(r.explore.autoExploreBlock(), undefined);
});

const navTasks = (r) => r.calls.filter((c) => c.action === "navTask");
function queueNav(
  r,
  id,
  kind,
  requestId,
  taskId = r.useTeam.getState().onboard[id].taskId,
) {
  const navRequest = {
    taskId,
    requestId,
    kind,
    reason: `${kind} reason`,
    options: [],
  };
  const event = {
    eventId: `event-${requestId}`,
    code: `nav.request.${kind}`,
    navRequest,
  };
  r.navEvents.set(id, [...(r.navEvents.get(id) || []), { event }]);
  return navRequest;
}

test("onboard Start sends own-pose explore tasks with lease, speed and expiry, then a 2 m bootstrap mission", async (t) => {
  const r = rig(t, { onboard: true });
  r.start();
  await r.until(() => navTasks(r).length === 2);
  assert.equal(r.useTeam.getState().explore.mode, "onboard");
  for (const id of r.ids) {
    const call = navTasks(r).find((c) => c.id === id);
    const task = call.command.value;
    assert.equal(task.kind, 1);
    assert.deepEqual(task.sector, r.state.snapshots[id].state.navProgress.pose);
    assert.equal(task.speedMps, 0.25);
    assert.ok(task.expiresUnixMs > BigInt(Date.now()));
    assert.ok(task.taskId);
    assert.equal(call.confirmed, true);
    assert.equal(call.leaseId, `lease-${id}`);
  }
  await r.advance(5000);
  assert.equal(navTasks(r).length, 2);
  // No per-hop missions: one never-completing hold mission per robot keeps PX4 in AUTO.MISSION for the guided mode.
  assert.equal(r.started.length, 2);
  assert.equal(r.plans.size, 2);
  for (const plan of r.plans.values()) {
    assert.equal(plan.items.length, 1);
    assert.equal(plan.defaults.speedMps, 0.25);
    // Anchor ~20 m ahead so PX4 stays in AUTO.MISSION (a waypoint at the robot completes at once).
    const id = plan.robotId;
    const pos = r.state.snapshots[id].state.position;
    const at = plan.items[0].position;
    const m = Math.hypot(
      (at.latitudeDeg - pos.latitudeDeg) * 111320,
      (at.longitudeDeg - pos.longitudeDeg) *
        111320 *
        Math.cos((pos.latitudeDeg * Math.PI) / 180),
    );
    assert.ok(Math.abs(m - 2) < 0.5, `anchor ${m} m`);
  }
  assert.equal(
    r.calls.some((c) => c.action === "setpoint"),
    false,
  );
});

test("mixed onboard health keeps the existing web exploration path", async (t) => {
  const r = rig(t, { onboard: true });
  r.state.health[r.ids[1]].health.adapters.at(-1).message = "stale";
  r.start();
  await r.until(() => r.started.length === 2);
  assert.equal(r.useTeam.getState().explore.mode, "web");
  assert.equal(navTasks(r).length, 0);
});

test("onboard requests deduplicate and require Send; only return-home done on both robots finishes", async (t) => {
  const r = rig(t, { onboard: true });
  r.start();
  await r.until(() => navTasks(r).length === 2);
  const oldTask = r.useTeam.getState().onboard[r.ids[0]].taskId;
  // Progress and requests for an old task cannot drive the coordinator.
  queueNav(r, r.ids[0], "done", "old", "previous-run");
  r.state.snapshots[r.ids[0]].state.navProgress.state = "waiting";
  await r.advance(2000);
  assert.equal(r.useTeam.getState().onboard[r.ids[0]].request, undefined);
  for (const id of r.ids) queueNav(r, id, "done", `explored-${id}`);
  await r.until(() =>
    r.ids.every(
      (id) => r.useTeam.getState().onboard[id].decision?.outcome === "propose",
    ),
  );
  assert.equal(r.useTeam.getState().explore.finished, false);
  assert.equal(navTasks(r).length, 2);
  for (const id of r.ids) {
    const robot = r.useTeam.getState().onboard[id];
    assert.equal(robot.decision.requiresConfirmation, true);
    const decision = robot.decision;
    r.onboard.receiveOnboardRequest(id, robot.request);
    assert.equal(r.useTeam.getState().onboard[id].decision, decision);
    await r.onboard.sendOnboardChoice(
      id,
      robot.request.requestId,
      "return_home",
    );
  }
  assert.equal(navTasks(r).length, 4);
  assert.ok(
    navTasks(r)
      .slice(2)
      .every((c) => c.command.value.kind === 3),
  );
  queueNav(r, r.ids[0], "done", "late-explore", oldTask);
  await r.advance(1000);
  assert.equal(r.useTeam.getState().onboard[r.ids[0]].finished, false);
  queueNav(r, r.ids[0], "done", "home-1");
  await r.until(() => r.useTeam.getState().onboard[r.ids[0]].finished);
  assert.equal(r.useTeam.getState().explore.finished, false);
  queueNav(r, r.ids[1], "done", "home-2");
  await r.until(() => r.useTeam.getState().explore.finished);
  assert.equal(r.useTeam.getState().explore.running, false);
  assert.equal(navTasks(r).length, 4);
});

test("link-loss request warns without sending; error can send a bounded HOLD task", async (t) => {
  const r = rig(t, { onboard: true });
  r.start();
  await r.until(() => navTasks(r).length === 2);
  const id = r.ids[0];
  queueNav(r, id, "link_lost_returning", "lost");
  await r.until(
    () => r.useTeam.getState().onboard[id].decision?.outcome === "warning",
  );
  assert.equal(navTasks(r).length, 2);
  assert.equal(
    r.calls.some((c) => c.action === "stopMotion"),
    false,
  );
  queueNav(r, id, "error", "error");
  await r.until(
    () => r.useTeam.getState().onboard[id].request?.requestId === "error",
  );
  await r.onboard.sendOnboardChoice(id, "error", "hold");
  const hold = navTasks(r).at(-1).command.value;
  assert.equal(hold.kind, 4);
  assert.equal(hold.speedMps, 0.25);
  assert.ok(hold.expiresUnixMs > BigInt(Date.now()));
});

test("Stop invalidates onboard proposals and sends STOP plus disarm to both", async (t) => {
  const r = rig(t, { onboard: true });
  r.start();
  await r.until(() => navTasks(r).length === 2);
  const id = r.ids[0];
  queueNav(r, id, "stuck", "stuck");
  await r.until(
    () => r.useTeam.getState().onboard[id].decision?.outcome === "propose",
  );
  await r.actions.stopTeam();
  await r.until(() => !r.useTeam.getState().explore.running);
  await assert.rejects(
    r.onboard.sendOnboardChoice(id, "stuck", "return_home"),
    /no longer running/,
  );
  assert.equal(r.useTeam.getState().onboard[id].decision, undefined);
  assert.equal(navTasks(r).length, 2);
  for (const action of ["stopMotion", "disarm"])
    assert.deepEqual(
      new Set(r.calls.filter((c) => c.action === action).map((c) => c.id)),
      new Set(r.ids),
    );
});

test("onboard newest request wins across descending audit pages", async (t) => {
  const r = rig(t, { onboard: true });
  r.start();
  await r.until(() => navTasks(r).length === 2);
  const id = r.ids[0];
  queueNav(r, id, "stuck", "older");
  queueNav(r, id, "link_lost_returning", "newer");
  r.state.api.audit.listRobotEvents = async ({ robotId, pageToken }) => {
    const events = [...(r.navEvents.get(robotId) || [])].reverse();
    if (robotId !== id) return { events: [], nextPageToken: "" };
    return pageToken
      ? { events: events.slice(1), nextPageToken: "" }
      : { events: events.slice(0, 1), nextPageToken: "older-page" };
  };
  await r.until(
    () => r.useTeam.getState().onboard[id].request?.requestId === "newer",
  );
  assert.equal(r.useTeam.getState().onboard[id].decision.outcome, "warning");
  assert.equal(navTasks(r).length, 2);
});

test("onboard rejected choices retain a reviewable proposal; other Team motion cannot bypass the pull flow", async (t) => {
  const r = rig(t, { onboard: true });
  r.start();
  await r.until(() => navTasks(r).length === 2);
  const id = r.ids[0];
  queueNav(r, id, "battery", "battery");
  await r.until(
    () => r.useTeam.getState().onboard[id].decision?.outcome === "propose",
  );
  const taskId = r.useTeam.getState().onboard[id].taskId;
  const issue = r.state.api.control.issueCommand;
  r.state.api.control.issueCommand = async (req) =>
    req.command.case === "navTask"
      ? {
          command: {
            status: r.CommandStatus.REJECTED,
            message: "rejected by robot",
          },
        }
      : issue(req);
  await assert.rejects(
    r.onboard.sendOnboardChoice(id, "battery", "return_home"),
    /rejected by robot/,
  );
  const robot = r.useTeam.getState().onboard[id];
  assert.equal(robot.taskId, taskId);
  assert.equal(robot.decision.outcome, "propose");
  assert.equal(robot.sending, false);
  assert.match(robot.message, /rejected by robot/);
  await assert.rejects(
    r.actions.sendProposal({ tool: "go_to", robotId: id }),
    /navigation request/,
  );
});

test("onboard Stop while a task ACK is in flight prevents all later tasks", async (t) => {
  const r = rig(t, { onboard: true });
  let resolveNav;
  const issue = r.state.api.control.issueCommand;
  r.state.api.control.issueCommand = async (req) => {
    const ack = await issue(req);
    if (req.command.case === "navTask" && req.robotId === r.ids[0])
      await new Promise((resolve) => {
        resolveNav = resolve;
      });
    return ack;
  };
  r.start();
  await r.until(() => !!resolveNav);
  await r.actions.stopTeam();
  resolveNav();
  await r.until(() => !r.useTeam.getState().explore.running);
  assert.equal(navTasks(r).length, 2);
  assert.equal(r.useTeam.getState().explore.finished, false);
  for (const id of r.ids)
    assert.equal(r.useTeam.getState().onboard[id].decision, undefined);
});

test("onboard Team UI renders progress, reason, choices and confirmation", () => {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const backend = {
    health: {
      r1: {
        health: { adapters: [{ name: "onboard_nav", message: "ok waiting" }] },
      },
    },
    snapshots: {
      r1: {
        state: {
          navProgress: { taskId: "t1", distLeftM: 1.25, recoveries: 3 },
        },
      },
    },
  };
  const robot = {
    taskId: "t1",
    kind: "explore",
    finished: false,
    request: {
      requestId: "req",
      kind: "stuck",
      reason: "Blocked after recovery",
    },
    decision: {
      outcome: "propose",
      reason: "Blocked after recovery",
      suggested: "return_home",
      requiresConfirmation: true,
      choices: [
        { id: "skip", label: "Skip area", unavailable: "Unsupported option" },
        { id: "return_home", label: "Return home", task: "return_home" },
        { id: "hold", label: "Hold", task: "hold" },
      ],
    },
  };
  const load = modules({
    [resolve(root, "src/lib/backend/store.ts")]: {
      useBackend: (select) => select(backend),
    },
    [resolve(root, "src/lib/team-store.ts")]: {
      useTeam: (select) =>
        select({ onboard: { r1: robot }, explore: { running: true } }),
    },
    [resolve(root, "src/lib/backend/onboard-explore.ts")]: {
      sendOnboardChoice: () => assert.fail("render must not send commands"),
    },
    [resolve(root, "src/lib/i18n.ts")]: { useI18n: () => (text) => text },
  });
  const { OnboardNavigation } = load(
    resolve(root, "src/components/backend/onboard-navigation.tsx"),
  );
  const html = renderToStaticMarkup(
    createElement(OnboardNavigation, { robotId: "r1" }),
  );
  for (const text of [
    "Onboard state",
    "waiting",
    "Distance left",
    "1.25 m",
    "Recoveries",
    "Blocked after recovery",
    "Skip area",
    "Return home",
    "Send",
    "Pick another option",
    "Hold",
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /undefined/);
});

test("onboard reverse automatically STOPs, checks own map, backs up turning, and restarts with a new task", async (t) => {
  const r = rig(t, { onboard: true, complete: false });
  r.start();
  await r.until(() => r.started.length === 2);
  const id = r.ids[0];
  const before = navTasks(r).find((c) => c.id === id).command.value.taskId;
  const request = queueNav(r, id, "reverse", "reverse-1");
  r.onboard.receiveOnboardRequest(id, request);
  r.onboard.receiveOnboardRequest(id, request);
  await r.until(() =>
    r.events.some((e) => e.robotId === id && e.attributes.step === "restart"),
  );
  const setpoints = r.calls.filter(
    (c) => c.id === id && c.action === "setpoint",
  );
  // The fake map pose never moves, so the measured reverse runs to its 8 s cap (80 setpoints).
  assert.equal(setpoints.filter((c) => c.setpoint.linearMps.x < 0).length, 80);
  // Turning reverse: one steering side held at full lock while moving, zero when stopped.
  const steer = setpoints[0].setpoint.angularRadps.z;
  assert.ok(Math.abs(steer) === 0.29 || steer === 0);
  for (const { setpoint: p } of setpoints) {
    assert.equal(p.angularRadps.z, p.linearMps.x === 0 ? 0 : steer);
    assert.ok(p.linearMps.x === -0.25 || p.linearMps.x === 0);
    assert.equal(p.authorityEpoch, 1n);
  }
  assert.equal(setpoints.at(-1).setpoint.inputEnd, true);
  const tasks = navTasks(r).filter((c) => c.id === id);
  assert.equal(tasks.length, 2);
  assert.notEqual(tasks[1].command.value.taskId, before);
  assert.equal(tasks[1].command.value.sector, undefined);
  // Still armed after the back-up: only the initial Start runs a bootstrap mission.
  assert.equal(r.started.filter((c) => c.id === id).length, 1);
  const commands = r.calls.filter((c) => c.id === id).map((c) => c.action);
  assert.ok(commands.indexOf("stopMotion") < commands.indexOf("setpoint"));
  assert.equal(
    r.calls.some((c) => c.id === r.ids[1] && c.action === "setpoint"),
    false,
  );
});

test("onboard reverse refuses a mapped rear obstacle and asks the AI coordinator", async (t) => {
  const r = rig(t, { onboard: true, blockedRear: true });
  r.start();
  await r.until(() => r.started.length === 2);
  const id = r.ids[0];
  r.onboard.receiveOnboardRequest(
    id,
    queueNav(r, id, "reverse", "rear-blocked"),
  );
  // No back-up into the obstacle: the robot cannot solve it, so the AI is asked as "stuck".
  await r.until(() =>
    r.events.some((e) => e.code === "nav.request" && e.robotId === id),
  );
  const asked = r.events.find((e) => e.code === "nav.request");
  assert.equal(asked.attributes.kind, "stuck");
  // This rig's AI gives no task, so the operator's choices are the fallback.
  await r.until(
    () => r.useTeam.getState().onboard[id].decision?.outcome === "propose",
  );
  assert.equal(
    r.calls.some((c) => c.action === "setpoint"),
    false,
  );
  assert.equal(navTasks(r).length, 2);
  assert.ok(
    r.events.some((e) => e.robotId === id && e.attributes.ok === "false"),
  );
});

test("onboard caps consecutive reverse requests at three and ignores old tasks", async (t) => {
  const r = rig(t, { onboard: true, complete: false });
  r.start();
  await r.until(() => r.started.length === 2);
  const id = r.ids[0];
  r.onboard.receiveOnboardRequest(
    id,
    queueNav(r, id, "reverse", "old", "obsolete"),
  );
  assert.equal(
    r.calls.some((c) => c.action === "setpoint"),
    false,
  );
  for (let i = 1; i <= 3; i++) {
    r.onboard.receiveOnboardRequest(
      id,
      queueNav(r, id, "reverse", `back-${i}`),
    );
    await r.until(
      () =>
        r.events.filter(
          (e) => e.robotId === id && e.attributes.step === "restart",
        ).length === i,
    );
  }
  r.onboard.receiveOnboardRequest(id, queueNav(r, id, "reverse", "back-4"));
  // A fourth reverse at the same spot is not attempted: the AI is asked instead.
  await r.until(() =>
    r.events.some(
      (e) => e.code === "nav.request" && e.attributes.kind === "stuck",
    ),
  );
  assert.equal(
    r.calls.filter((c) => c.action === "setpoint" && c.setpoint.linearMps.x < 0)
      .length,
    240, // 3 reverses x 80: fake pose never moves, so each runs to the 8 s cap
  );
  assert.equal(navTasks(r).filter((c) => c.id === id).length, 4);
});

test("Stop during onboard reverse ends manual input and cannot restart a task", async (t) => {
  const r = rig(t, { onboard: true });
  r.start();
  await r.until(() => r.started.length === 2);
  const id = r.ids[0];
  r.onboard.receiveOnboardRequest(
    id,
    queueNav(r, id, "reverse", "cancel-reverse"),
  );
  await r.until(() => r.calls.some((c) => c.action === "setpoint"));
  await r.actions.stopTeam();
  await r.advance(5000);
  assert.equal(navTasks(r).length, 2);
  const sp = r.calls.filter((c) => c.action === "setpoint");
  assert.equal(sp.at(-1).setpoint.inputEnd, true);
  assert.equal(sp.at(-1).setpoint.linearMps.x, 0);
});

test("a robot request goes to the AI coordinator, whose task is sent without an operator card", async (t) => {
  const r = rig(t, {
    onboard: true,
    aiAnswer: (e) => ({
      reply: `${e.robotId}: re-plan`,
      steps: [{ kind: "read", name: "nav.request", detail: "stuck", ok: true }],
      proposals: [
        {
          id: "p1",
          tool: "explore",
          robotId: e.robotId,
          reason: "re-plan from here",
          args: {},
        },
      ],
    }),
  });
  r.start();
  await r.until(() => navTasks(r).length === 2);
  const id = r.ids[0];
  queueNav(r, id, "stuck", "stuck-1");
  await r.until(() => navTasks(r).filter((c) => c.id === id).length === 2);
  const asked = r.events.find((e) => e.code === "nav.request");
  assert.equal(asked.robotId, id);
  assert.equal(asked.attributes.kind, "stuck");
  assert.equal(asked.attributes.task_kind, "explore");
  const robot = r.useTeam.getState().onboard[id];
  assert.equal(robot.decision, undefined); // the AI answered: no operator card
  assert.equal(robot.kind, "explore");
  assert.ok(
    r.useTeam
      .getState()
      .explain.steps.some((st) => st.name.includes("AI answer")),
  );
});

test("new coordinator tools run on the robot: a pattern becomes a mission, takeoff/pause become commands", async (t) => {
  const r = rig(t, {});
  const id = r.ids[0];
  const path = [
    [10.0001, 106.0],
    [10.0, 106.0001],
    [9.9999, 106.0],
    [10.0001, 106.0],
  ];
  await r.actions.sendProposal({ tool: "orbit", robotId: id, args: { path } });
  const plan = [...r.plans.values()].at(-1);
  assert.equal(plan.robotId, id);
  const points =
    JSON.stringify(plan).match(/10\.0001|9\.9999|106\.0001/g) ?? [];
  assert.ok(points.length >= 4, "every orbit waypoint is in the mission");
  const seen = [];
  const issue = r.state.api.control.issueCommand;
  r.state.api.control.issueCommand = (req) => {
    seen.push(req.command.case);
    return issue(req);
  };
  await r.actions.sendProposal({
    tool: "pause_mission",
    robotId: id,
    args: {},
  });
  await r.actions.sendProposal({
    tool: "resume_mission",
    robotId: id,
    args: {},
  });
  assert.deepEqual(seen, ["missionPause", "missionResume"]);
  await assert.rejects(
    r.actions.sendProposal({ tool: "deliver", robotId: id, args: {} }),
    /no route/,
  );
});
