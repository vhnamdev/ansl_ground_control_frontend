import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
// Exercise the real planner, stores and controller; only lease/mission RPCs are replaced.
function rig(t, options = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const state = {
    mode: "backend",
    sessionExpired: false,
    registry: {},
    snapshots: {},
    arrivals: {},
    health: {},
    connected: { fleet: true, control: true, telemetry: true },
    fleetMissions: {},
    principal: { subject: "u", permissions: ["control.command"] },
  };
  options.refusePauses ??= 0;
  const calls = [],
    held = new Set();
  let releaseUpload;
  const waiting = new Promise((resolve) => {
    releaseUpload = resolve;
  });
  const stubs = {
    [resolve(root, "src/lib/backend/store.ts")]: {
      useBackend: { getState: () => state },
      canDriveRobot: () => true,
      dismissRuns: () => {
        if (options.cleanupThrows) throw new Error("boom");
      },
    },
    [resolve(root, "src/lib/backend/fleet-mission-session.ts")]: {
      fleetLease: (id) => (held.has(id) ? { leaseId: id } : undefined),
      retainFleetLease: async (id) => {
        calls.push(["lease", id]);
        if (options.failLease === id) throw new Error("lease denied");
        held.add(id);
      },
      releaseFleetLease: async (id) => {
        calls.push(["release", id]);
        held.delete(id);
      },
    },
    [resolve(root, "src/lib/backend/teleop.ts")]: {
      currentTeleop: () => ({ interrupt: () => calls.push(["interrupt"]) }),
    },
    [resolve(root, "src/lib/backend/team-actions.ts")]: {
      disarmGround: async (ids) => {
        calls.push(["disarm", ...ids]);
        // A real DISARM round trip takes time; the run's cleanup must not drop the leases meanwhile.
        if (options.slowDisarm)
          for (let i = 0; i < 50; i++) await Promise.resolve();
      },
      setGroundManual: async (ids) => {
        calls.push(["manual", ...ids.filter((id) => held.has(id))]);
      },
      sendStop: async (ids) => {
        calls.push(["stop", ...ids]);
        if (options.stopFailure) throw new Error("STOP transport failed");
      },
      armInMissionMode: async (id) => {
        calls.push(["prearm", id]);
      },
      issue: async (id, command) => {
        calls.push([command.case, id]);
        if (command.case === "missionPause" && options.refusePauses-- > 0)
          throw new Error("REJECTED");
        if (command.case === "missionPause" && state.snapshots[id].state.mode)
          state.snapshots[id].state.mode.mode = "HOLD";
        if (command.case === "missionStart" && state.snapshots[id].state.mode)
          state.snapshots[id].state.mode.mode = "AUTO";
        if (command.case === "missionStart")
          state.snapshots[id].state.mission = {
            missionId: command.value.missionId,
            state: 3,
            currentIndex: 0,
          };
        else
          state.snapshots[id].state.mission.state =
            command.case === "missionPause" ? 4 : 3;
      },
      runMission: async (id, name, items, speed, { signal, deferStart }) => {
        calls.push(["mission", id, name, items, speed, signal]);
        if (options.delayUpload) await waiting;
        signal.throwIfAborted();
        const missionId = `${id}-${calls.filter((c) => c[0] === "mission").length}`;
        if (deferStart) {
          deferStart({ missionId, version: 1, checksum: "fc" });
          state.snapshots[id].state.mission = {
            missionId: "old",
            state: 5,
            currentIndex: 0,
          };
          return missionId;
        }
        state.snapshots[id].state.mission = {
          missionId,
          state: options.complete ? 5 : 3,
          currentIndex: 0,
        };
        return missionId;
      },
    },
  };
  const cache = new Map();
  function load(
    name,
    from = resolve(root, "src/lib/backend/swarm/controller.ts"),
  ) {
    if (
      !name.startsWith(".") &&
      !name.startsWith("@/") &&
      !name.startsWith("/")
    )
      return require(name);
    let path = name.startsWith("@/")
      ? resolve(root, "src", name.slice(2))
      : resolve(dirname(from), name);
    if (!existsSync(path)) path += ".ts";
    if (stubs[path]) return stubs[path];
    if (cache.has(path)) return cache.get(path).exports;
    const loaded = { exports: {} };
    cache.set(path, loaded);
    const code = ts.transpileModule(readFileSync(path, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    new Function("require", "module", "exports", code)(
      (id) => load(id, path),
      loaded,
      loaded.exports,
    );
    return loaded.exports;
  }
  const { fromENU } = load("@/lib/swarm-geometry");
  const { useSwarm } = load("@/lib/swarm-store");
  const geo = (p) => fromENU(p, [37, 127]);
  const at = (id, p) => {
    const ll = geo(p);
    state.snapshots[id].state.position = {
      latitudeDeg: ll[0],
      longitudeDeg: ll[1],
    };
    state.arrivals[id] = performance.now();
  };
  for (const [i, id] of ["a", "b"].entries()) {
    state.registry[id] = {
      robotId: id,
      enabled: true,
      vehicleType: 1,
      connectivity: 2,
      capabilities: {
        modes: ["MISSION"],
        controls: [7, 8, 9].map((kind) => ({ kind, allowedModes: [] })),
        missions: { supported: true, itemKinds: [1] },
        telemetry: [],
        sensors: [],
        cameras: [],
      },
    };
    state.snapshots[id] = {
      freshness: 1,
      ageMs: 0n,
      state: {
        positionValid: true,
        headingDeg: 0,
        mission: { missionId: "", state: 1 },
      },
    };
    state.health[id] = {
      health: { adapters: [{ name: "nav_source", message: "gps" }] },
    };
    at(id, [i ? 3 : -3, 0]);
  }
  const pos = (ll) => ({ latitudeDeg: ll[0], longitudeDeg: ll[1] });
  state.api = {
    mission: {
      listUploads: async () => ({ uploads: options.uploads ?? [] }),
      getMissionVersion: async () => ({
        version: {
          mission: {
            items: [
              { position: pos(geo([0, 0])) },
              { position: pos(geo([0, 12])) },
              {},
            ],
          },
        },
      }),
    },
    team: {
      startSession: async () => {
        calls.push(["session"]);
        return { sessionId: "swarm-session" };
      },
      postEvent: async (event) => {
        calls.push(["event", event]);
        return {};
      },
    },
  };
  useSwarm.getState().patch({ ids: ["a", "b"], target: geo([0, 12]) });
  const planModule = load("@/lib/backend/swarm/plan");
  const controller = load("@/lib/backend/swarm/controller");
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  const tick = async (ms = 250) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  return {
    state,
    calls,
    held,
    at,
    geo,
    useSwarm,
    ...planModule,
    ...controller,
    flush,
    tick,
    releaseUpload,
    plan: () => planModule.planSwarm(useSwarm.getState()),
  };
}
test("preflight rejects mixed, stale, unaligned or unsupported robots and caps speed", (t) => {
  const r = rig(t);
  assert.equal(r.plan().routes.length, 2);
  r.state.registry.b.vehicleType = 4;
  assert.match(r.swarmBlock(r.useSwarm.getState()), /same vehicle/);
  r.state.registry.b.vehicleType = 1;
  r.state.health.b.health.adapters[0].message = "slam";
  assert.match(r.swarmBlock(r.useSwarm.getState()), /GPS/);
  for (const id of ["a", "b"])
    r.state.health[id].health.adapters = [
      { name: "nav_source", message: "slam" },
      { name: "frame_alignment", message: "aligned ref=world session=1" },
    ];
  assert.equal(r.swarmBlock(r.useSwarm.getState()), undefined);
  r.state.health.b.health.adapters[1].message = "aligned ref=other session=1";
  assert.match(r.swarmBlock(r.useSwarm.getState()), /same reference/);
  r.state.health.b.health.adapters[1].message = "aligned ref=world session=1";
  r.state.snapshots.a.state.positionValid = false;
  assert.match(r.swarmBlock(r.useSwarm.getState()), /position/);
  r.state.snapshots.a.state.positionValid = true;
  r.useSwarm.getState().patch({ speed: 0.26 });
  assert.match(r.swarmBlock(r.useSwarm.getState()), /0.25/);
  r.useSwarm.getState().patch({ speed: 0.25 });
  r.state.registry.a.capabilities.controls.pop();
  assert.match(r.swarmBlock(r.useSwarm.getState()), /pause and resume/);
});
test("formation executes two waypoints each at 0.25 m/s, records logs, releases every lease", async (t) => {
  const r = rig(t, { complete: true });
  await r.startSwarm(r.plan());
  const missions = r.calls.filter((c) => c[0] === "mission");
  assert.equal(missions.length, 2);
  assert.ok(missions.every((m) => m[3].length === 2 && m[4] === 0.25));
  assert.equal(r.held.size, 0);
  assert.equal(r.useSwarm.getState().running, false);
  assert.ok(
    r.calls.some(
      (c) =>
        c[0] === "event" &&
        c[1].code === "swarm.log" &&
        c[1].sessionId === "swarm-session",
    ),
  );
  assert.ok(!r.calls.some((c) => c[0] === "arm"));
});
test("stop during upload aborts all pending work and prevents later missions", async (t) => {
  const r = rig(t, { delayUpload: true }),
    done = r.startSwarm(r.plan());
  await r.flush();
  const stopping = r.stopSwarm();
  await r.flush();
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
  r.releaseUpload();
  await stopping;
  await done;
  assert.equal(r.held.size, 0);
  assert.ok(
    r.calls.filter((c) => c[0] === "mission").every((c) => c[5].aborted),
  );
});
test("stop swarm sends STOP, then disarm, then MANUAL", async (t) => {
  const r = rig(t, { slowDisarm: true }),
    done = r.startSwarm(r.plan());
  await r.flush();
  await r.stopSwarm();
  await done;
  const order = r.calls.map((c) => c[0]);
  assert.ok(order.indexOf("stop") < order.indexOf("disarm"));
  assert.ok(order.indexOf("disarm") < order.indexOf("manual"));
  // MANUAL needs the leases: they may only be released after it was sent.
  assert.ok(order.includes("release"));
  assert.ok(order.indexOf("manual") < order.indexOf("release"));
  // Every robot still held its lease when MANUAL was sent.
  assert.equal(r.calls.find((c) => c[0] === "manual").length, 3);
  // The stopped run's routes leave the map.
  assert.deepEqual(r.useSwarm.getState().routes, []);
});
test("stop swarm still sends STOP when the map cleanup throws", async (t) => {
  const r = rig(t, { cleanupThrows: true }),
    done = r.startSwarm(r.plan());
  await r.flush();
  await r.stopSwarm();
  await done;
  assert.ok(r.calls.some((c) => c[0] === "stop"));
});
test("a failed run keeps the operator's drawing, a completed run clears it", async (t) => {
  const f = rig(t),
    fdone = f.startSwarm(f.plan());
  await f.flush();
  f.useSwarm.setState({ area: [[1, 1]], target: [2, 2] });
  f.state.snapshots.a.state.mission.state = 7;
  await f.tick();
  await fdone;
  assert.deepEqual(f.useSwarm.getState().routes, []);
  assert.deepEqual(f.useSwarm.getState().area, [[1, 1]]);
  assert.deepEqual(f.useSwarm.getState().target, [2, 2]);
});
test("a completed run clears the operator's drawing", async (t) => {
  const c = rig(t, { complete: true });
  const plan = c.plan();
  plan.config.area = [[1, 1]];
  await c.startSwarm(plan);
  assert.deepEqual(c.useSwarm.getState().area, []);
  assert.equal(c.useSwarm.getState().target, undefined);
});
test("formation mission failure stops the dependent partner", async (t) => {
  const r = rig(t),
    done = r.startSwarm(r.plan());
  await r.flush();
  r.state.snapshots.a.state.mission.state = 7;
  await r.tick();
  await done;
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
  assert.equal(r.useSwarm.getState().statuses.a, "Failed");
  assert.equal(r.held.size, 0);
});
test("formation sync pauses an advanced robot and resumes it after catch-up", async (t) => {
  const r = rig(t),
    done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [-3, 4]);
  await r.tick();
  assert.ok(r.calls.some((c) => c[0] === "missionPause" && c[1] === "a"));
  r.at("b", [3, 3.5]);
  await r.tick();
  assert.ok(r.calls.some((c) => c[0] === "missionResume" && c[1] === "a"));
  await r.stopSwarm();
  await done;
});
test("coverage creates a complete partition and concurrent surveys, then explicit returns", async (t) => {
  const r = rig(t, { complete: true });
  r.at("a", [3, -3]);
  r.at("b", [15, -3]);
  r.useSwarm.getState().patch({
    behaviour: "coverage",
    area: [
      [0, 0],
      [24, 0],
      [24, 12],
      [0, 12],
    ].map(r.geo),
  });
  const plan = r.plan();
  await r.startSwarm(plan);
  const missions = r.calls.filter((c) => c[0] === "mission");
  assert.equal(missions.length, 4);
  assert.equal(missions.filter((c) => c[2].includes("return")).length, 2);
  assert.ok(
    missions.every((c) =>
      c[3].every((p) => p.kind === "waypoint" && p.altM === 0),
    ),
  );
});
test("rendezvous failure stops that robot while the other can complete", async (t) => {
  const r = rig(t);
  r.useSwarm.getState().patch({ behaviour: "rendezvous" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.state.snapshots.a.state.mission.state = 6;
  await r.tick();
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.length === 2 && c[1] === "a"),
  );
  assert.equal(r.useSwarm.getState().running, true);
  r.state.snapshots.b.state.mission.state = 5;
  await r.tick();
  await done;
  assert.equal(r.useSwarm.getState().statuses.b, "Completed");
});
test("lease acquisition failure unwinds all acquired leases without motion", async (t) => {
  const r = rig(t, { failLease: "b" });
  await r.startSwarm(r.plan());
  assert.equal(r.held.size, 0);
  assert.ok(!r.calls.some((c) => c[0] === "mission"));
});
test("follow commands only the follower, waits inside 2 m and stops on stale leader", async (t) => {
  const r = rig(t);
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.useSwarm.getState().patch({ behaviour: "follow", leaderId: "a" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  assert.ok(
    r.calls.filter((c) => c[0] === "mission").every((c) => c[1] === "b"),
  );
  assert.equal(r.calls.filter((c) => c[0] === "mission").length, 1);
  r.at("b", [0, -1.5]);
  await r.tick();
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.length === 2 && c[1] === "b"),
  );
  r.state.snapshots.a.ageMs = 2100n;
  await r.tick();
  await done;
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
  assert.equal(r.held.size, 0);
});
const upload = {
  status: 2,
  missionId: "m1",
  version: 1,
  checksum: "abc",
};
const missionFollow = (r, extra = {}) => {
  r.at("a", [0, 0]);
  r.at("b", [0, -6]);
  r.state.snapshots.a.state.mode = { armed: true, operatingMode: 3 };
  r.state.snapshots.b.state.mode = { armed: true, operatingMode: 3 };
  r.useSwarm.getState().patch({
    behaviour: "follow",
    leaderId: "a",
    leaderMode: "mission",
    leaderMission: { missionId: "m1", version: 1 },
    followDistance: 4,
    ...extra,
  });
};
const of = (r, kind, id = "b") =>
  r.calls.filter((c) => c[0] === kind && c[1] === id).length;
test("mission follow: one upload, follower armed before the leader starts, starts after 0.5 m, never re-uploaded", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  const order = r.calls.map((c) => `${c[0]}:${c[1]}`);
  assert.ok(order.indexOf("mission:b") < order.indexOf("missionStart:a"));
  const up = r.calls.find((c) => c[0] === "mission");
  assert.equal(up[3].length, 2); // the leader route's two waypoints, no item without a position
  assert.ok(up[4] <= r.useSwarm.getState().speed);
  assert.equal(of(r, "missionStart"), 0);
  r.at("a", [0, 0.3]);
  await r.tick(2000);
  assert.equal(of(r, "missionStart"), 0);
  r.at("a", [0, 0.8]);
  await r.tick(2000);
  assert.equal(of(r, "missionStart"), 1);
  for (let i = 0; i < 10; i++) {
    r.at("a", [0, 2 + i]);
    await r.tick(2000);
  }
  assert.equal(of(r, "mission"), 1);
  await r.stopSwarm();
  await done;
});
test("mission follow: pauses under 2 m, resumes over the follow distance, no uploads", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  await r.tick(2000);
  assert.equal(of(r, "missionStart"), 1);
  r.at("b", [0, -0.5]);
  r.at("a", [0, 1]);
  await r.tick(2000);
  assert.equal(of(r, "missionPause"), 1);
  assert.equal(r.useSwarm.getState().statuses.b, "Waiting for the leader");
  r.at("b", [0, -0.5]);
  r.at("a", [0, 2.5]); // gap 3 m: still under the follow distance
  await r.tick(2000);
  assert.equal(of(r, "missionResume"), 0);
  r.at("a", [0, 5]); // gap 5.5 m
  await r.tick(2000);
  assert.equal(of(r, "missionResume"), 1);
  assert.equal(of(r, "mission"), 1);
  assert.equal(of(r, "stop"), 0);
  await r.stopSwarm();
  await done;
});
test("mission follow: leader ends in HOLD at its last item, follower within 2 m is paused and the run completes", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  await r.tick(2000);
  r.at("a", [0, 12]);
  r.at("b", [0, 11]);
  const m = r.state.snapshots.a.state.mission;
  Object.assign(m, { state: 4, currentIndex: 1, totalItems: 2 });
  r.state.snapshots.a.state.mode.mode = "HOLD";
  await r.tick(2000);
  await done;
  assert.equal(of(r, "missionPause"), 1);
  assert.equal(r.useSwarm.getState().statuses.b, "Completed");
  assert.ok(!r.useSwarm.getState().events.some((e) => e.step === "Failed"));
  assert.equal(r.held.size, 0);
});
test("manual follow: arms the follower at Start; replans only past 1.5 m as pause, upload, start", async (t) => {
  const r = rig(t);
  r.at("a", [0, 0]);
  r.at("b", [0, -6]);
  r.state.snapshots.b.state.mode = { armed: true, mode: "HOLD" };
  r.useSwarm.getState().patch({ behaviour: "follow", leaderId: "a" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  assert.equal(of(r, "prearm"), 1);
  assert.equal(of(r, "mission"), 1);
  assert.equal(of(r, "missionPause"), 0); // the first goal needs no pause
  r.state.snapshots.b.state.mode.mode = "AUTO"; // the robot is driving to it
  r.at("a", [0, 1]); // goal moved 1 m: no replan
  await r.tick(2000);
  assert.equal(of(r, "mission"), 1);
  r.at("a", [0, 4]);
  await r.tick(2000);
  assert.equal(of(r, "mission"), 2);
  const order = r.calls.map((c) => `${c[0]}:${c[1]}`);
  assert.ok(
    order.lastIndexOf("missionPause:b") < order.lastIndexOf("mission:b"),
  );
  await r.stopSwarm();
  await done;
});
test("a failed swarm disarms and returns the robots to MANUAL before the leases go", async (t) => {
  const r = rig(t);
  r.at("a", [0, 0]);
  r.at("b", [0, -6]);
  r.useSwarm.getState().patch({ behaviour: "follow", leaderId: "a" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.state.snapshots.a.ageMs = 2100n;
  await r.tick();
  await done;
  const names = r.calls.map((c) => c[0]);
  assert.ok(names.indexOf("disarm") > names.indexOf("stop"));
  assert.ok(names.indexOf("manual") > names.indexOf("disarm"));
  assert.ok(names.indexOf("manual") < names.lastIndexOf("release"));
});
test("mission leader without an uploaded mission fails the swarm and stops both", async (t) => {
  const r = rig(t);
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.useSwarm.getState().patch({
    behaviour: "follow",
    leaderId: "a",
    leaderMode: "mission",
    leaderMission: { missionId: "m1", version: 1 },
  });
  const done = r.startSwarm(r.plan());
  await r.flush();
  await r.tick();
  await done;
  assert.equal(r.calls.filter((c) => c[0] === "missionStart").length, 0);
  assert.equal(
    r.calls.filter((c) => c[0] === "missionStart" && c[1] === "b").length,
    0,
  );
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
});
test("mission leader completing ends the swarm normally with the follower stopped", async (t) => {
  const r = rig(t, { uploads: [upload] });
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.state.snapshots.a.state.mode = { armed: true, operatingMode: 3 };
  r.useSwarm.getState().patch({
    behaviour: "follow",
    leaderId: "a",
    leaderMode: "mission",
    leaderMission: { missionId: "m1", version: 1 },
  });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 3]);
  await r.tick(2000);
  r.state.snapshots.a.state.mission.state = 5;
  r.at("b", [0, 2.5]);
  r.state.snapshots.b.state.mission = { missionId: "", state: 5 };
  await r.tick(2000);
  await done;
  assert.equal(r.useSwarm.getState().statuses.b, "Completed");
  assert.equal(r.useSwarm.getState().statuses.a, "Leader mission running");
  assert.equal(r.held.size, 0);
});
test("mission leader: a different newest upload than the confirmed one is refused", async (t) => {
  const r = rig(t, { uploads: [{ ...upload, missionId: "other" }] });
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.state.snapshots.a.state.mode = { armed: true, operatingMode: 3 };
  r.useSwarm.getState().patch({
    behaviour: "follow",
    leaderId: "a",
    leaderMode: "mission",
    leaderMission: { missionId: "m1", version: 1 },
  });
  const done = r.startSwarm(r.plan());
  await r.flush();
  await r.tick();
  await done;
  assert.equal(r.calls.filter((c) => c[0] === "missionStart").length, 0);
  assert.ok(r.calls.some((c) => c[0] === "stop" && c.includes("a")));
});
for (const [name, mutate] of [
  [
    "an already ended mission",
    (r) =>
      (r.state.snapshots.a.state.mission = {
        missionId: "m1",
        version: 1,
        state: 7,
      }),
  ],
  ["stale telemetry", (r) => (r.state.snapshots.a.ageMs = 5000n)],
])
  test(`mission leader: ${name} blocks the start`, async (t) => {
    const r = rig(t, { uploads: [upload] });
    r.at("a", [0, 0]);
    r.at("b", [0, -4]);
    r.state.snapshots.a.state.mode = { armed: true, operatingMode: 3 };
    r.useSwarm.getState().patch({
      behaviour: "follow",
      leaderId: "a",
      leaderMode: "mission",
      leaderMission: { missionId: "m1", version: 1 },
    });
    const plan = r.plan();
    mutate(r);
    const done = r.startSwarm(plan);
    await r.flush();
    await r.tick();
    await done.catch(() => undefined);
    assert.equal(r.calls.filter((c) => c[0] === "missionStart").length, 0);
  });
test("stop swarm interrupts web teleop before the STOP", async (t) => {
  const r = rig(t);
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.useSwarm.getState().patch({ behaviour: "follow", leaderId: "a" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.calls.length = 0;
  const stopped = r.stopSwarm();
  assert.equal(r.calls[0][0], "interrupt");
  await r.flush();
  await stopped.catch(() => undefined);
  await done;
});
test("mission leader that never moves fails the run after 120 s", async (t) => {
  const r = rig(t, { uploads: [upload] });
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.state.snapshots.a.state.mode = { armed: true, operatingMode: 3 };
  r.useSwarm.getState().patch({
    behaviour: "follow",
    leaderId: "a",
    leaderMode: "mission",
    leaderMission: { missionId: "m1", version: 1 },
  });
  const done = r.startSwarm(r.plan());
  await r.flush();
  for (let i = 0; i < 50; i++) {
    r.at("a", [0, 0]);
    r.at("b", [0, -4]);
    await r.tick(2500);
  }
  await done;
  assert.equal(
    r.calls.filter((c) => c[0] === "missionStart" && c[1] === "b").length,
    0,
  );
  assert.ok(
    r.useSwarm
      .getState()
      .events.some((e) => /did not move/.test(e.detail ?? "")),
  );
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
});
test("mission leader completed: a follower that cannot settle still ends after the grace period", async (t) => {
  const r = rig(t, { uploads: [upload] });
  r.at("a", [0, 0]);
  r.at("b", [0, -8]);
  r.state.snapshots.a.state.mode = { armed: true, operatingMode: 3 };
  r.useSwarm.getState().patch({
    behaviour: "follow",
    leaderId: "a",
    leaderMode: "mission",
    leaderMission: { missionId: "m1", version: 1 },
  });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 3]);
  await r.tick(2000);
  r.state.snapshots.a.state.mission.state = 5;
  for (let i = 0; i < 32; i++) {
    r.at("a", [0, 3]);
    r.at("b", [0, -8 + i * 0.2]);
    await r.tick(2000);
  }
  await done;
  assert.ok(!r.useSwarm.getState().events.some((e) => e.step === "Failed"));
});
test("changed navigation frame stops the swarm", async (t) => {
  const r = rig(t),
    done = r.startSwarm(r.plan());
  await r.flush();
  r.state.health.a.health.adapters[0].message = "switching to slam";
  await r.tick();
  await done;
  assert.ok(r.calls.some((c) => c[0] === "stop"));
});
test("invalid position lasting over 3 s stops both formation partners", async (t) => {
  const r = rig(t),
    done = r.startSwarm(r.plan());
  await r.flush();
  r.state.snapshots.a.state.positionValid = false;
  await r.tick();
  assert.equal(r.useSwarm.getState().running, true);
  await r.tick(3250);
  await done;
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
});
test("waypoint timeout stops a robot even when it is still moving slowly", async (t) => {
  const r = rig(t);
  r.useSwarm.getState().patch({ behaviour: "rendezvous" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [-3, 0.2]);
  r.at("b", [3, 0.2]);
  await r.tick(200000);
  await done;
  assert.ok(
    r.useSwarm.getState().events.some((e) => e.detail === "Waypoint timeout."),
  );
});
test("follow respects the 1.5 m goal threshold and uses motion course", async (t) => {
  const r = rig(t);
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.useSwarm.getState().patch({ behaviour: "follow", leaderId: "a" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  await r.tick(2000);
  assert.equal(r.calls.filter((c) => c[0] === "mission").length, 1);
  r.at("a", [0, 0.5]);
  await r.tick(2000);
  assert.equal(r.calls.filter((c) => c[0] === "mission").length, 1);
  r.at("a", [3, 0.5]);
  await r.tick(2000);
  const missions = r.calls.filter((c) => c[0] === "mission");
  assert.equal(missions.length, 2);
  const goal = missions[1][3][0],
    expected = r.geo([0.5, 0.5]);
  assert.ok(
    Math.abs(goal.lat - expected[0]) < 1e-7 &&
      Math.abs(goal.lon - expected[1]) < 1e-7,
  );
  await r.stopSwarm();
  await done;
});
test("confirmation is invalidated when a robot moves or its frame changes", async (t) => {
  const r = rig(t),
    plan = r.plan();
  r.at("a", [-3, 1]);
  await assert.rejects(r.startSwarm(plan), /moved or their frame/);
  assert.ok(!r.calls.some((c) => c[0] === "lease"));
});
test("leader mission failure ends follow and stops both robots", async (t) => {
  const r = rig(t);
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.state.snapshots.a.state.mission = {
    missionId: "leader-own-mission",
    state: 3,
  };
  r.useSwarm.getState().patch({ behaviour: "follow", leaderId: "a" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.state.snapshots.a.state.mission.state = 7;
  await r.tick();
  await done;
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
  assert.equal(r.useSwarm.getState().statuses.a, "Failed");
  assert.equal(r.useSwarm.getState().statuses.b, "Stopped");
});
test("failed proximity STOP aborts follow and reports the failed command", async (t) => {
  const r = rig(t, { stopFailure: true });
  r.at("a", [0, 0]);
  r.at("b", [0, -4]);
  r.useSwarm.getState().patch({ behaviour: "follow", leaderId: "a" });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("b", [0, -1.5]);
  await r.tick();
  await done;
  assert.equal(r.useSwarm.getState().running, false);
  assert.ok(r.useSwarm.getState().events.some((e) => e.step === "STOP failed"));
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
});
test("coverage refuses lawnmower connectors that leave a concave polygon", (t) => {
  const r = rig(t);
  r.at("a", [3, -3]);
  r.at("b", [15, -3]);
  r.useSwarm.getState().patch({
    behaviour: "coverage",
    area: [
      [0, 0],
      [24, 0],
      [24, 6],
      [6, 6],
      [6, 18],
      [24, 18],
      [24, 24],
      [0, 24],
    ].map(r.geo),
  });
  assert.throws(() => r.plan(), /Coverage turns leave the polygon/);
});
test("surround starts and runs with robots 1.7 m apart (owner field case)", async (t) => {
  const r = rig(t);
  r.at("a", [0, -0.85]);
  r.at("b", [0, 0.85]);
  r.useSwarm.getState().patch({
    behaviour: "rendezvous",
    meetMode: "surround",
    radius: 3,
    spacing: 2,
    target: r.geo([10, 0]),
  });
  const done = r.startSwarm(r.plan());
  await r.flush();
  assert.equal(r.calls.filter((c) => c[0] === "mission").length, 2);
  // Both creep toward the slots at 0.8 m/s: no separation abort.
  r.at("a", [0.8, -1]);
  r.at("b", [0.8, 1]);
  await r.tick();
  assert.equal(r.useSwarm.getState().running, true);
  // Moving back inside their starting gap is still refused.
  r.at("a", [0.8, -0.2]);
  r.at("b", [0.8, 0.2]);
  await r.tick();
  await done;
  assert.equal(r.useSwarm.getState().running, false);
  assert.ok(r.calls.some((c) => c[0] === "stop"));
});
test("coverage defaults to 2 m lanes, reports lanes and uploads every lane waypoint inside the field", async (t) => {
  const r = rig(t, { complete: true });
  r.at("a", [4, -2]);
  r.at("b", [14, -2]);
  const field = [
    [0, 0],
    [20, 0],
    [20, 15],
    [0, 15],
  ];
  assert.equal(r.useSwarm.getState().laneSpacing, 2);
  r.useSwarm
    .getState()
    .patch({ behaviour: "coverage", area: field.map(r.geo) });
  const plan = r.plan();
  assert.deepEqual(
    plan.routes.map((x) => x.lanes),
    [5, 5],
  );
  await r.startSwarm(plan);
  const sweeps = r.calls.filter(
    (c) => c[0] === "mission" && !c[2].includes("return"),
  );
  assert.equal(sweeps.length, 2);
  for (const m of sweeps) {
    assert.equal(m[3].length, 10);
    for (const p of m[3]) {
      const [e, n] = [
        (p.lon - 127) * 111320 * Math.cos((37 * Math.PI) / 180),
        (p.lat - 37) * 111320,
      ];
      assert.ok(e > -0.05 && e < 20.05 && n > -0.05 && n < 15.05);
    }
  }
});
test("close starts: a route passing near the other robot's parked slot is refused, symmetric surround passes", (t) => {
  const r = rig(t);
  r.useSwarm.getState().patch({
    behaviour: "rendezvous",
    meetMode: "surround",
    radius: 3,
    spacing: 2,
    target: r.geo([10, 0]),
  });
  r.at("a", [0, -0.85]);
  r.at("b", [0, 0.85]);
  assert.equal(r.plan().routes.length, 2);
  // Asymmetric: a's long route runs through b's slot while b is still far from it.
  assert.throws(
    () =>
      r.pairsClear(
        [
          [
            [0, 0],
            [20, 0],
          ],
          [
            [0, 1.5],
            [10, 0],
          ],
        ],
        2,
      ),
    /separation/,
  );
  r.pairsClear(
    [
      [
        [0, -0.85],
        [10, -3],
      ],
      [
        [0, 0.85],
        [10, 3],
      ],
    ],
    2,
  );
});
test("a pair that started 1.0 m apart aborts when it closes to 0.8 m", async (t) => {
  const r = rig(t);
  r.at("a", [0, -0.5]);
  r.at("b", [0, 0.5]);
  r.useSwarm.getState().patch({
    behaviour: "rendezvous",
    meetMode: "surround",
    radius: 3,
    spacing: 2,
    target: r.geo([10, 0]),
  });
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [1, -0.4]);
  r.at("b", [1, 0.4]);
  await r.tick();
  await done;
  assert.equal(r.useSwarm.getState().running, false);
  assert.ok(r.calls.some((c) => c[0] === "stop"));
});

test("mission follow: does not start while closer than 2 m; transient pause refusals are retried, three fail", async (t) => {
  const r = rig(t, { uploads: [upload], refusePauses: 2 });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  r.at("b", [0, 0.5]);
  await r.tick(2000);
  assert.equal(of(r, "missionStart"), 0);
  r.at("a", [0, 4]);
  r.at("b", [0, 0.5]);
  await r.tick(1000);
  assert.equal(of(r, "missionStart"), 1);
  r.at("a", [0, 4]);
  r.at("b", [0, 2.5]); // gap 1.5 m: pause refused twice, accepted on the third try
  for (let i = 0; i < 4; i++) {
    r.at("a", [0, 4]);
    r.at("b", [0, 2.5]);
    await r.tick(500);
  }
  assert.equal(of(r, "missionPause"), 3);
  assert.ok(!r.useSwarm.getState().events.some((e) => e.step === "Failed"));
  await r.stopSwarm();
  await done;
});
test("mission follow: three consecutive pause refusals fail the run and stop both", async (t) => {
  const f = rig(t, { uploads: [upload], refusePauses: 9 });
  missionFollow(f);
  const d2 = f.startSwarm(f.plan());
  await f.flush();
  f.at("a", [0, 1]);
  await f.tick(2000);
  for (let i = 0; i < 4; i++) {
    f.at("a", [0, 1]);
    f.at("b", [0, -0.3]);
    await f.tick(500);
  }
  await d2;
  assert.ok(f.useSwarm.getState().events.some((e) => e.step === "Failed"));
  assert.ok(f.calls.some((c) => c[0] === "stop" && c.includes("a")));
});
test("mission follow: leader paused mid-route pauses the follower at once and fails after 10 s", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 3]);
  await r.tick(1000);
  assert.equal(of(r, "missionStart"), 1);
  // Operator STOP / RC takeover: leader PAUSED on the second-to-last leg, far from its last waypoint.
  Object.assign(r.state.snapshots.a.state.mission, {
    state: 4,
    currentIndex: 1,
    totalItems: 2,
  });
  r.state.snapshots.a.state.mode.mode = "HOLD";
  await r.tick(500);
  assert.equal(of(r, "missionPause"), 1);
  assert.ok(!r.useSwarm.getState().events.some((e) => e.step === "Failed"));
  for (let i = 0; i < 24; i++) {
    r.at("a", [0, 3]);
    r.at("b", [0, -3]);
    await r.tick(500);
  }
  await done;
  assert.ok(r.useSwarm.getState().events.some((e) => e.step === "Failed"));
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
  const names = r.calls.map((c) => c[0]);
  assert.ok(names.indexOf("disarm") > names.indexOf("stop"));
});
test("mission follow: follower within 1 m of the leader gets STOP, not only a pause", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  await r.tick(1000);
  assert.equal(of(r, "missionStart"), 1);
  r.at("a", [0, 1]);
  r.at("b", [0, 0.4]);
  await r.tick(500);
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.length === 2 && c[1] === "b"),
  );
  r.state.snapshots.b.state.mission = { missionId: "b-1", state: 6 };
  await r.tick(500);
  await r.stopSwarm();
  await done;
});
test("a completed swarm also disarms and returns the robots to MANUAL", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 3]);
  await r.tick(1000);
  r.state.snapshots.a.state.mission.state = 5;
  r.at("b", [0, 2]);
  await r.tick(1000);
  await done;
  const names = r.calls.map((c) => c[0]);
  assert.ok(names.includes("disarm") && names.includes("manual"));
  assert.ok(names.indexOf("manual") < names.lastIndexOf("release"));
});
test("mission follow: a trailing item without a position does not hide the leader's end", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  await r.tick(2000);
  r.at("a", [0, 12]);
  r.at("b", [0, 11]);
  // 3 items (the last is a RETURN_HOME): PX4 holds after the last positional item, index 1.
  Object.assign(r.state.snapshots.a.state.mission, {
    state: 4,
    currentIndex: 1,
    totalItems: 3,
  });
  r.state.snapshots.a.state.mode.mode = "HOLD";
  await r.tick(1000);
  await done;
  assert.ok(!r.useSwarm.getState().events.some((e) => e.step === "Failed"));
  assert.equal(r.useSwarm.getState().statuses.b, "Completed");
});
test("normal end sends STOP to every robot before disarm and MANUAL", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 3]);
  await r.tick(1000);
  r.state.snapshots.a.state.mission.state = 5;
  r.at("b", [0, 2]);
  await r.tick(1000);
  await done;
  const stops = r.calls
    .map((c, i) => [c, i])
    .filter(([c]) => c[0] === "stop" && c.includes("a") && c.includes("b"));
  assert.ok(stops.length > 0);
  assert.ok(stops[0][1] < r.calls.findIndex((c) => c[0] === "disarm"));
});
test("mission follow: the 1 m STOP backstop does not end the run; it continues by the gap rule", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  await r.tick(1000);
  r.at("a", [0, 1]);
  r.at("b", [0, 0.4]);
  await r.tick(500);
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.length === 2 && c[1] === "b"),
  );
  assert.equal(r.useSwarm.getState().running, true);
  r.at("a", [0, 8]);
  r.at("b", [0, 0.4]);
  await r.tick(500);
  assert.equal(of(r, "missionResume"), 1);
  assert.equal(r.useSwarm.getState().running, true);
  await r.stopSwarm();
  await done;
});
test("mission follow: follower mission ABORTED after the backstop STOP fails the run and stops both", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  await r.tick(1000);
  r.at("a", [0, 1]);
  r.at("b", [0, 0.4]);
  await r.tick(500);
  r.state.snapshots.b.state.mission = { missionId: "b-1", state: 7 };
  r.at("a", [0, 1]);
  r.at("b", [0, 0.4]);
  await r.tick(500);
  await done;
  assert.ok(r.useSwarm.getState().events.some((e) => e.step === "Failed"));
  assert.ok(
    r.calls.some((c) => c[0] === "stop" && c.includes("a") && c.includes("b")),
  );
});
test("mission follow: an unstarted follower waiting inside 2 m fails after 10 s of a stopped leader", async (t) => {
  const r = rig(t, { uploads: [upload] });
  missionFollow(r);
  const done = r.startSwarm(r.plan());
  await r.flush();
  r.at("a", [0, 1]);
  r.at("b", [0, 0.3]);
  Object.assign(r.state.snapshots.a.state.mission, {
    state: 4,
    currentIndex: 0,
    totalItems: 3,
  });
  r.state.snapshots.a.state.mode.mode = "HOLD";
  for (let i = 0; i < 26; i++) {
    r.at("a", [0, 1]);
    r.at("b", [0, 0.3]);
    await r.tick(500);
  }
  await done;
  assert.equal(of(r, "missionStart"), 0);
  assert.ok(r.useSwarm.getState().events.some((e) => e.step === "Failed"));
});
