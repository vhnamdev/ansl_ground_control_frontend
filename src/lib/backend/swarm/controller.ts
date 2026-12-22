/** Browser-owned controllers. The coordinator records diagnostics only; it never dispatches. */
import { MissionRunState as M } from "@/gen/orgcs/urp/v1/mission_pb";
import { UploadStatus } from "@/gen/orgcs/api/v1/mission_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { missionStartBlock } from "../mission-readiness";
import { currentTeleop } from "../teleop";
import { supportsCommand } from "@/lib/robot-contract";
import { webSelectableModes } from "@/lib/manual-authority";
import { Connectivity } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { useSwarm } from "@/lib/swarm-store";
import { useTeam } from "@/lib/team-store";
import {
  toENU,
  distance,
  headingTo,
  followGoal,
  alongTrack,
  syncPauseRule,
  routesSeparated,
  fromENU,
  type Point,
  type LatLon,
} from "@/lib/swarm-geometry";
import {
  fleetLease,
  retainFleetLease,
  releaseFleetLease,
} from "../fleet-mission-session";
import {
  armInMissionMode,
  disarmGround,
  issue,
  runMission,
  sendStop,
  setGroundManual,
} from "../team-actions";
import { dismissRuns, useBackend } from "../store";
import {
  commonFrameBlock,
  frameSignature,
  positionOf,
  swarmBlock,
  type SwarmPlan,
} from "./plan";

type Run = {
  abort: AbortController;
  ids: string[];
  done?: Promise<void>;
  /** Stop swarm holds the leases until its MANUAL switch is sent. */
  hold?: Promise<void>;
};
let active: Run | undefined;
/** The follower waits until the leader's mission has carried it this far from where it started. */
const LEADER_MOVED_M = 0.5;
const LEADER_MOVE_TIMEOUT_MS = 120_000;
/** After the leader's mission completes the follower gets this long to settle before the run ends. */
const LEADER_DONE_GRACE_MS = 20_000;
/** Mission follow: pause the follower under this gap, resume it over the follow distance. */
const FOLLOW_PAUSE_M = 2;
/** Manual follow: a new goal is uploaded only when it moved this far from the current one. */
const GOAL_MOVED_M = 1.5;
/** Mission follow: closer than this the follower gets STOP, whatever its pause state. */
const FOLLOW_STOP_M = 1;
/** The leader counts as having reached its last waypoint inside this radius. */
const LAST_REACHED_M = 2.5;
const LEADER_STOPPED_MAX_MS = 10_000;
const MAX_REFUSALS = 3;
/** Stops web manual input at once (Stop swarm or a failure), before any cleanup RPC. */
const haltTeleop = () => {
  try {
    currentTeleop()?.interrupt();
  } catch {
    /* never blocks STOP */
  }
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
function log(id: string, step: string, detail = "", ok = true) {
  const t = useSwarm.getState();
  t.patch({
    events: [...t.events, { at: Date.now(), id, step, detail }].slice(-30),
  });
  try {
    if (!t.sessionId) return;
    void useBackend
      .getState()
      .api?.team.postEvent({
        sessionId: t.sessionId,
        robotId: id,
        code: "swarm.log",
        attributes: {
          step,
          detail: detail.slice(0, 300),
          ok: String(ok),
          behaviour: t.behaviour,
        },
        detections: [],
        area: [],
      })
      .catch(() => undefined);
  } catch {
    /* Diagnostics cannot interrupt STOP or motion. */
  }
}
function status(id: string, step: string, detail = "", ok = true) {
  const t = useSwarm.getState();
  t.patch({ statuses: { ...t.statuses, [id]: step } });
  log(id, step, detail, ok);
}
async function stopIds(ids: string[]) {
  try {
    await sendStop(ids);
    ids.forEach((id) => log(id, "STOP sent"));
    return true;
  } catch (e) {
    ids.forEach((id) => log(id, "STOP failed", message(e), false));
    return false;
  }
}
/** Immediate STOP even before Start, plus abort and a final STOP after in-flight work settles. */
export async function stopSwarm() {
  haltTeleop();
  const run = active;
  const ids = run?.ids ?? useSwarm.getState().ids;
  let release = () => {};
  if (run) run.hold = new Promise<void>((r) => (release = r));
  run?.abort.abort(new Error("Swarm stopped by operator."));
  let stopped = false;
  const scouts = useSwarm.getState().scoutIds;
  // STOP goes out before any cleanup can fail; the optional UAV scouts are stopped too.
  const stopping = stopIds([...ids, ...scouts]);
  try {
    // Operator stop: the swarm's routes, goal and slots leave the map.
    dismissRuns(ids);
    useSwarm
      .getState()
      .patch({ routes: [], target: undefined, waypoints: [], area: [] });
  } catch {
    // map cleanup never blocks STOP
  }
  try {
    stopped = await stopping;
    await disarmGround(ids);
    // The run's cleanup waits on `hold`, so the leases MANUAL needs are still held here.
    await setGroundManual(ids);
  } finally {
    release();
  }
  await run?.done;
  if (!stopped) throw new Error("STOP failed");
}
export function startSwarm(plan: SwarmPlan): Promise<void> {
  if (active) return Promise.reject(new Error("Stop the current swarm first."));
  const block = swarmBlock(plan.config);
  if (block) return Promise.reject(new Error(block));
  if (
    frameSignature(plan.config.ids) !== plan.frame ||
    plan.routes.some((r) => {
      const at = positionOf(r.id);
      return (
        !at || distance(toENU(at, plan.ref), toENU(r.home, plan.ref)) > 0.5
      );
    })
  )
    return Promise.reject(
      new Error("Robots moved or their frame changed. Review a new plan."),
    );
  const run: Run = { abort: new AbortController(), ids: [...plan.config.ids] };
  active = run;
  useSwarm.getState().patch({
    ...plan.config,
    running: true,
    routes: plan.routes,
    events: [],
    statuses: {},
    drawing: false,
  });
  run.done = execute(plan, run);
  return run.done;
}

async function execute(plan: SwarmPlan, run: Run) {
  const c = plan.config,
    signal = run.abort.signal;
  const acquired: string[] = [],
    jobs: Promise<void>[] = [];
  const children = new Map(c.ids.map((id) => [id, new AbortController()]));
  const done = new Set<string>(),
    failed = new Set<string>();
  const invalid = new Map<string, number>();
  const missionIds = new Map<string, string>(),
    paused = new Set<string>();
  const dependent = c.behaviour === "formation" || c.behaviour === "follow";
  let ready = false,
    allJobsDone = false;
  let followCommand: AbortController | undefined;
  let followTooClose = false;
  let leaderMissionId: string | undefined;
  const robotSignal = (id: string) =>
    AbortSignal.any([signal, children.get(id)!.signal]);
  const fail = async (id: string, e: unknown) => {
    if (failed.has(id)) return;
    failed.add(id);
    haltTeleop();
    status(id, "Failed", message(e), false);
    children.get(id)!.abort(e);
    if (dependent) run.abort.abort(e);
    await stopIds(dependent ? c.ids : [id]);
  };
  const guard = async (id: string, work: () => Promise<void>) => {
    try {
      await work();
      if (!failed.has(id)) status(id, "Completed");
    } catch (e) {
      if (!signal.aborted && !failed.has(id)) await fail(id, e);
      else if (!failed.has(id))
        status(id, "Stopped", message(signal.reason ?? e), false);
    } finally {
      done.add(id);
    }
  };
  const point = (id: string): Point | undefined => {
    const at = positionOf(id, useBackend.getState(), 3000);
    return at && toENU(at, plan.ref);
  };
  const reportRoute = (id: string, path: LatLon[]) => {
    const t = useSwarm.getState();
    t.patch({
      routes: t.routes.map((r) => (r.id === id ? { ...r, path } : r)),
    });
  };
  const travel = async (id: string, path: LatLon[], name: string) => {
    const ownSignal = robotSignal(id);
    ownSignal.throwIfAborted();
    const start = positionOf(id);
    if (!start) throw new Error("Position unavailable before upload.");
    status(id, "Uploading mission", name);
    const missionId = await runMission(
      id,
      `Swarm ${name}`,
      path.map(([lat, lon]) => ({ kind: "waypoint", lat, lon, altM: 0 })),
      c.speed,
      { signal: ownSignal, acceptanceRadiusM: 0.3 },
    );
    ownSignal.throwIfAborted();
    missionIds.set(id, missionId);
    log(id, "Mission started", missionId);
    let index = -1,
      deadline = Date.now() + 30_000,
      previous: M | undefined;
    let lastMoved = Date.now(),
      lastPoint = point(id),
      seen = false;
    for (;;) {
      ownSignal.throwIfAborted();
      const m = useBackend.getState().snapshots[id]?.state?.mission;
      const state = m?.missionId === missionId ? m.state : undefined;
      if (state !== previous) {
        status(
          id,
          state === undefined
            ? "Waiting for mission"
            : M[state] === "ACTIVE"
              ? "Moving"
              : M[state] === "PAUSED"
                ? "Paused"
                : state === M.COMPLETED
                  ? "Completed"
                  : "Mission state",
          state === undefined ? missionId : M[state],
        );
        previous = state;
      }
      if (state === M.ABORTED || state === M.FAILED)
        throw new Error(`Mission ${M[state]}.`);
      if (state === M.COMPLETED) {
        missionIds.delete(id);
        paused.delete(id);
        return;
      }
      if (state === M.ACTIVE || state === M.PAUSED) seen = true;
      if (seen && m?.missionId && m.missionId !== missionId)
        throw new Error("Mission was replaced outside Swarm.");
      const now = Date.now();
      if (m?.missionId === missionId && m.currentIndex !== index) {
        index = m.currentIndex;
        const at = point(id) ?? toENU(start, plan.ref);
        const goal = path[Math.min(index, path.length - 1)];
        deadline =
          now + 30_000 + (distance(at, toENU(goal, plan.ref)) / c.speed) * 3000;
        lastMoved = now;
        lastPoint = at;
        log(id, "Waypoint", `${index + 1}/${path.length}`);
      }
      const at = point(id);
      if (at && lastPoint && distance(at, lastPoint) > 0.1) {
        lastMoved = now;
        lastPoint = at;
      }
      if (paused.has(id)) {
        deadline += 250;
        lastMoved = now;
      } else if (state === M.ACTIVE && now - lastMoved > 30_000)
        throw new Error("No position progress for 30 s.");
      if (now > deadline) throw new Error("Waypoint timeout.");
      await delay(250, ownSignal);
    }
  };
  const goalBehind = (lead: Point, heading: number) =>
    followGoal(lead, heading, c.followDistance);
  /** Mission leader: arm if allowed, Mission mode, then start its newest uploaded mission. */
  const startLeaderMission = async (sig: AbortSignal) => {
    const leader = c.leaderId,
      s = () => useBackend.getState();
    const upload = (
      await s().api!.mission.listUploads(
        { robotId: leader, limit: 10 },
        { signal: sig },
      )
    ).uploads[0];
    if (
      !upload ||
      upload.status !== UploadStatus.ACKNOWLEDGED ||
      !upload.missionId ||
      !upload.checksum
    )
      throw new Error(
        "Upload a mission to the leader in Single robot → Missions first.",
      );
    if (
      upload.missionId !== c.leaderMission?.missionId ||
      upload.version !== c.leaderMission.version
    )
      throw new Error(
        "The leader's newest uploaded mission is not the one you confirmed. Review a new plan.",
      );
    const ended = () => {
      const m = s().snapshots[leader]?.state?.mission;
      return (
        m?.missionId === upload.missionId &&
        m.version === upload.version &&
        [M.COMPLETED, M.ABORTED, M.FAILED].includes(m.state)
      );
    };
    const block = missionStartBlock(s(), leader, upload);
    if (block) throw new Error(block);
    if (ended())
      throw new Error("The leader's uploaded mission already ended.");
    const raw = s().registry[leader],
      live = () => s().snapshots[leader]?.state?.mode;
    const wait = async (ok: () => boolean, what: string) => {
      for (let i = 0; i < 30 && !ok(); i++) await delay(100, sig);
      if (!ok()) throw new Error(what);
    };
    if (!live()?.armed) {
      if (!supportsCommand(raw, CommandKind.ARM))
        throw new Error("Arm the leader with the RC transmitter first.");
      if (webSelectableModes(raw)) {
        // PX4 left in MANUAL refuses to arm: HOLD first, as runMission does.
        if (live()?.mode === "MANUAL") {
          await issue(
            leader,
            { case: "setMode", value: { mode: "HOLD" } },
            sig,
          );
          await wait(
            () => live()?.mode === "HOLD",
            "PX4 did not leave MANUAL.",
          );
        }
        await issue(
          leader,
          { case: "setOperatingMode", value: { mode: OperatingMode.MANUAL } },
          sig,
        );
        await wait(
          () => live()?.mode === "MANUAL",
          "PX4 did not enter MANUAL.",
        );
      }
      await issue(leader, { case: "arm", value: {} }, sig);
      await wait(() => !!live()?.armed, "The leader did not report armed.");
    }
    if (live()?.operatingMode !== OperatingMode.MISSION) {
      await issue(
        leader,
        { case: "setOperatingMode", value: { mode: OperatingMode.MISSION } },
        sig,
      );
      await wait(
        () => live()?.operatingMode === OperatingMode.MISSION,
        "The leader did not enter Mission mode.",
      );
    }
    const start = point(leader);
    if (ended())
      throw new Error("The leader's uploaded mission already ended.");
    await issue(
      leader,
      {
        case: "missionStart",
        value: {
          missionId: upload.missionId,
          version: upload.version,
          checksum: upload.checksum,
        },
      },
      sig,
    );
    leaderMissionId = upload.missionId;
    log(leader, "Mission started", upload.missionId);
    return start;
  };
  const follow = async () => {
    const leader = c.leaderId,
      follower = c.ids.find((id) => id !== leader)!;
    const ownSignal = robotSignal(follower);
    let lastLeader: Point | undefined,
      lastGoal: Point | undefined,
      lastCommandAt = 0,
      deadline = 0;
    let close = false;
    let progressAt = Date.now(),
      progressPoint = point(follower);
    let leaderStart: Point | undefined,
      leaderMoved = c.leaderMode !== "mission",
      gateAt = Date.now(),
      doneAt = 0;
    const fMode = () => useBackend.getState().snapshots[follower]?.state?.mode;
    const fMission = () =>
      useBackend.getState().snapshots[follower]?.state?.mission;
    let route: Point[] = [],
      lastIdx = -1,
      refused = 0,
      stopAt = 0,
      backstop = false,
      pauseTries = 0;
    let fUpload:
        { missionId: string; version: number; checksum: string } | undefined,
      fStarted = false,
      fPaused = false;
    // The follower is armed in Mission mode before the leader moves, so it can start at once.
    if (c.leaderMode === "mission") {
      const lv = await useBackend.getState().api!.mission.getMissionVersion(
        {
          missionId: c.leaderMission!.missionId,
          version: c.leaderMission!.version,
        },
        { signal: ownSignal },
      );
      // Same waypoints as the leader's confirmed mission (items without a position are skipped).
      const items = (lv.version?.mission?.items ?? []).flatMap((i) =>
        i.position
          ? [
              {
                kind: "waypoint" as const,
                lat: i.position.latitudeDeg,
                lon: i.position.longitudeDeg,
                altM: 0,
              },
            ]
          : [],
      );
      if (!items.length)
        throw new Error("The leader's mission has no waypoints to follow.");
      // Index of the leader's last item with a position (a trailing RETURN_HOME has none).
      lastIdx = (lv.version?.mission?.items ?? []).findLastIndex(
        (i) => !!i.position,
      );
      route = items.map((i) => toENU([i.lat, i.lon], plan.ref));
      status(follower, "Preparing follower");
      missionIds.set(
        follower,
        await runMission(follower, "Swarm follow", items, c.speed, {
          signal: ownSignal,
          acceptanceRadiusM: 0.3,
          deferStart: (up) => (fUpload = up),
        }),
      );
    } else {
      status(follower, "Preparing follower");
      await armInMissionMode(follower, ownSignal);
    }
    if (c.leaderMode === "mission") {
      leaderStart = await startLeaderMission(ownSignal);
      gateAt = Date.now();
      status(leader, "Leader mission running");
    } else status(leader, "Leader under operator control");
    for (;;) {
      ownSignal.throwIfAborted();
      const lead = point(leader),
        at = point(follower);
      if (!lead || !at) {
        await delay(250, ownSignal);
        continue;
      }
      leaderStart ??= lead;
      const lm = useBackend.getState().snapshots[leader]?.state?.mission;
      // PX4 holds by itself at the last item and the edge reports that as paused, not completed.
      const leaderDone =
        c.leaderMode === "mission" &&
        lm?.missionId === leaderMissionId &&
        (lm?.state === M.COMPLETED ||
          (lm?.state === M.PAUSED &&
            lastIdx >= 0 &&
            lm.currentIndex >= lastIdx &&
            // Last item actually reached, not just the last leg: a pause mid-leg is a stop, not the end.
            route.length > 0 &&
            distance(lead, route[route.length - 1]) < LAST_REACHED_M &&
            useBackend.getState().snapshots[leader]?.state?.mode?.mode !==
              "AUTO"));
      const leaderMode =
        useBackend.getState().snapshots[leader]?.state?.mode?.mode;
      const leaderStopped =
        c.leaderMode === "mission" &&
        lm?.missionId === leaderMissionId &&
        !leaderDone &&
        lm?.state !== M.COMPLETED &&
        (lm?.state === M.PAUSED || (!!leaderMode && leaderMode !== "AUTO"));
      if (leaderDone && !doneAt) doneAt = Date.now();
      if (
        !leaderMoved &&
        leaderStart &&
        distance(lead, leaderStart) > LEADER_MOVED_M
      )
        leaderMoved = true;
      if (!leaderMoved) {
        // Mission over without carrying the leader out of the gate, or it never moved: end cleanly or fail.
        if (leaderDone) {
          if (!(await stopIds([follower]))) throw new Error("STOP failed");
          return;
        }
        if (Date.now() - gateAt > LEADER_MOVE_TIMEOUT_MS)
          throw new Error("The leader did not move within 120 s.");
        if (
          useSwarm.getState().statuses[follower] !==
          "Waiting for the leader to move"
        )
          status(follower, "Waiting for the leader to move");
        await delay(250, ownSignal);
        continue;
      }
      if (c.leaderMode === "mission") {
        // The follower runs its own copy of the route: only pause and resume, never re-upload.
        const gap = distance(lead, at);
        // A refused pause/resume is retried next tick; only repeated refusals fail the run.
        const command = async (kind: "missionPause" | "missionResume") => {
          try {
            await issue(follower, { case: kind, value: {} }, ownSignal);
            refused = 0;
            return true;
          } catch (e) {
            ownSignal.throwIfAborted();
            if (++refused >= MAX_REFUSALS) throw e;
            return false;
          }
        };
        if (!fStarted) {
          if (gap < FOLLOW_PAUSE_M) {
            stopAt = leaderStopped ? stopAt || Date.now() : 0;
            if (leaderStopped && Date.now() - stopAt > LEADER_STOPPED_MAX_MS)
              throw new Error("Leader mission stopped.");
            if (leaderDone) {
              if (!(await stopIds([follower]))) throw new Error("STOP failed");
              return;
            }
            status(follower, "Waiting for the leader");
            await delay(500, ownSignal);
            continue;
          }
          const send = () =>
            issue(
              follower,
              {
                case: "missionStart",
                value: {
                  missionId: fUpload!.missionId,
                  version: fUpload!.version,
                  checksum: fUpload!.checksum,
                },
              },
              ownSignal,
            );
          try {
            await send();
          } catch (e) {
            if (!String(e).includes("TEMPORARILY_REJECTED")) throw e;
            await delay(700, ownSignal);
            await send();
          }
          fStarted = true;
          progressAt = Date.now();
          status(follower, "Following", fUpload!.missionId);
        }
        const fm = fMission();
        if (fm?.missionId === fUpload?.missionId) {
          if (fm?.state === M.FAILED || fm?.state === M.ABORTED)
            throw new Error(`Follower mission ${M[fm.state]}.`);
          if (fm?.state === M.COMPLETED) return;
        } else if (fm?.missionId && Date.now() - progressAt > 10_000)
          throw new Error("Follower mission was replaced.");
        // Backstop: PX4 HOLD may not stop a UGV, so very close means STOP, whatever the pause state.
        if (gap < FOLLOW_STOP_M && !backstop) {
          backstop = true;
          fPaused = true;
          status(follower, "Stopped: too close to the leader");
          if (!(await stopIds([follower]))) throw new Error("STOP failed");
        } else if (gap >= FOLLOW_PAUSE_M) backstop = false;
        if (leaderStopped) {
          // Operator STOP, RC takeover or pause on the leader: hold the follower, then fail.
          if (!fPaused && (await command("missionPause"))) fPaused = true;
          stopAt ||= Date.now();
          status(follower, "Waiting for the leader");
          if (Date.now() - stopAt > LEADER_STOPPED_MAX_MS)
            throw new Error("Leader mission stopped.");
          await delay(500, ownSignal);
          continue;
        }
        stopAt = 0;
        if (
          leaderDone &&
          (gap < FOLLOW_PAUSE_M ||
            Date.now() - doneAt > LEADER_DONE_GRACE_MS * 3)
        ) {
          if (!fPaused)
            await issue(
              follower,
              { case: "missionPause", value: {} },
              ownSignal,
            ).catch(() => stopIds([follower]));
          return;
        }
        if (!fPaused && gap < FOLLOW_PAUSE_M) {
          if (await command("missionPause")) {
            fPaused = true;
            status(follower, "Waiting for the leader");
          }
        } else if (
          fPaused &&
          gap > Math.max(c.followDistance, FOLLOW_PAUSE_M + 0.5)
        ) {
          if (await command("missionResume")) {
            fPaused = false;
            progressAt = Date.now();
            status(follower, "Following", fUpload!.missionId);
          }
        }
        if (!progressPoint || distance(at, progressPoint) > 0.1 || fPaused) {
          progressAt = Date.now();
          progressPoint = at;
        }
        if (Date.now() - progressAt > 30_000)
          throw new Error("No position progress for 30 s.");
        await delay(500, ownSignal);
        continue;
      }
      const headingDeg =
        useBackend.getState().snapshots[leader]?.state?.headingDeg;
      const heading =
        lastLeader && distance(lastLeader, lead) > 0.05
          ? headingTo(lastLeader, lead)
          : (Number(headingDeg) * Math.PI) / 180;
      lastLeader = lead;
      if (!Number.isFinite(heading))
        throw new Error("Leader heading is invalid.");
      // The leader's mission ended: the follower stops at its last slot and the run ends.
      if (
        leaderDone &&
        (followTooClose ||
          distance(at, goalBehind(lead, heading)) <= 1 ||
          Date.now() - doneAt > LEADER_DONE_GRACE_MS)
      ) {
        if (!(await stopIds([follower]))) throw new Error("STOP failed");
        return;
      }
      if (followTooClose || distance(lead, at) < 2) {
        if (!close) {
          if (!(await stopIds([follower]))) throw new Error("STOP failed");
          status(follower, "Waiting for separation");
        }
        close = true;
        lastGoal = undefined;
        missionIds.delete(follower);
        await delay(2000, ownSignal);
        continue;
      }
      close = false;
      if (!progressPoint || distance(at, progressPoint) > 0.1) {
        progressAt = Date.now();
        progressPoint = at;
      }
      const goal = goalBehind(lead, heading);
      const m = useBackend.getState().snapshots[follower]?.state?.mission;
      const current = missionIds.get(follower);
      if (!current) {
        lastGoal = undefined;
        progressAt = Date.now();
      }
      if (current && distance(at, goal) > 1 && Date.now() - progressAt > 30_000)
        throw new Error("No position progress for 30 s.");
      if (
        current &&
        m?.missionId === current &&
        (m.state === M.FAILED || m.state === M.ABORTED)
      )
        throw new Error(`Follower mission ${M[m.state]}.`);
      if (
        current &&
        m?.missionId &&
        m.missionId !== current &&
        Date.now() - lastCommandAt > 10_000
      )
        throw new Error("Follower mission was replaced.");
      if (current && m?.state !== M.COMPLETED && Date.now() > deadline)
        throw new Error("Follower waypoint timeout.");
      if (
        distance(at, goal) > 1 &&
        (!lastGoal || distance(lastGoal, goal) > GOAL_MOVED_M)
      ) {
        if (
          !routesSeparated(
            [
              [at, goal],
              [lead, lead],
            ],
            2,
          )
        ) {
          if (!(await stopIds([follower]))) throw new Error("STOP failed");
          status(follower, "Waiting for safe approach");
          lastGoal = undefined;
        } else {
          const waypoint = fromENU(goal, plan.ref);
          // The edge rejects uploads while PX4 is in AUTO: pause (HOLD) first, then upload and start.
          if (fMode()?.mode === "AUTO") {
            await issue(
              follower,
              { case: "missionPause", value: {} },
              ownSignal,
            );
            for (let i = 0; i < 20 && fMode()?.mode === "AUTO"; i++)
              await delay(100, ownSignal);
            if (fMode()?.mode === "AUTO") {
              if (++pauseTries >= MAX_REFUSALS)
                throw new Error(
                  "The follower did not leave AUTO after a pause.",
                );
              await delay(500, ownSignal);
              continue;
            }
          }
          pauseTries = 0;
          followCommand = new AbortController();
          let id: string;
          try {
            id = await runMission(
              follower,
              "Swarm follow",
              [
                {
                  kind: "waypoint",
                  lat: waypoint[0],
                  lon: waypoint[1],
                  altM: 0,
                },
              ],
              c.speed,
              {
                signal: AbortSignal.any([ownSignal, followCommand.signal]),
                acceptanceRadiusM: 0.3,
              },
            );
          } catch (e) {
            if (followCommand.signal.aborted && !ownSignal.aborted) {
              if (!(await stopIds([follower]))) throw new Error("STOP failed");
              lastGoal = undefined;
              await delay(2000, ownSignal);
              continue;
            }
            throw e;
          } finally {
            followCommand = undefined;
          }
          ownSignal.throwIfAborted();
          if (followTooClose) {
            if (!(await stopIds([follower]))) throw new Error("STOP failed");
            lastGoal = undefined;
            continue;
          }
          missionIds.set(follower, id);
          lastGoal = goal;
          lastCommandAt = Date.now();
          deadline =
            Date.now() + 30_000 + (distance(at, goal) / c.speed) * 3000;
          reportRoute(follower, [fromENU(at, plan.ref), waypoint]);
          status(follower, "Following", `${waypoint[0]},${waypoint[1]}`);
        }
      }
      await delay(2000, ownSignal);
    }
  };
  const startGap = new Map<string, number>();
  const watch = async () => {
    while (!allJobsDone) {
      signal.throwIfAborted();
      const s = useBackend.getState();
      if (
        !s.api ||
        s.sessionExpired ||
        s.connected.fleet === false ||
        s.connected.telemetry === false ||
        s.connected.control === false
      )
        throw new Error("Backend connection lost.");
      if (frameSignature(c.ids) !== plan.frame || commonFrameBlock(c.ids))
        throw new Error("Navigation frame changed. Review a new plan.");
      if (useTeam.getState().started || c.ids.some((id) => s.fleetMissions[id]))
        throw new Error("Another team or fleet controller took control.");
      for (const id of c.ids) {
        if (done.has(id) && c.behaviour !== "follow") continue;
        const limit =
          c.behaviour === "follow" && id === c.leaderId ? 2000 : 3000;
        const age =
          s.arrivals[id] === undefined
            ? Infinity
            : performance.now() -
              s.arrivals[id] +
              Number(s.snapshots[id]?.ageMs ?? 0);
        if (positionOf(id, s, limit)) invalid.delete(id);
        else if (!invalid.has(id)) invalid.set(id, Date.now());
        if (
          age > limit ||
          (invalid.has(id) && Date.now() - invalid.get(id)! > limit) ||
          s.registry[id]?.connectivity !== Connectivity.ONLINE ||
          (ready && !fleetLease(id))
        )
          await fail(
            id,
            new Error("Position, connection or control lease lost."),
          );
      }
      if (c.behaviour === "follow") {
        const leaderMission = s.snapshots[c.leaderId]?.state?.mission;
        if (
          leaderMission?.state === M.ACTIVE ||
          leaderMission?.state === M.PAUSED
        )
          leaderMissionId = leaderMission.missionId;
        if (
          leaderMissionId &&
          leaderMission?.missionId === leaderMissionId &&
          (leaderMission.state === M.FAILED ||
            leaderMission.state === M.ABORTED)
        )
          await fail(c.leaderId, new Error("Leader mission stopped."));
        const lead = point(c.leaderId),
          follower = c.ids.find((id) => id !== c.leaderId)!;
        const at = point(follower);
        // Mission follow pauses and resumes the follower itself; a STOP would drop its route.
        const tooClose =
          c.leaderMode !== "mission" &&
          !!lead &&
          !!at &&
          distance(lead, at) < 2;
        if (tooClose && !followTooClose) {
          followTooClose = true;
          followCommand?.abort(new Error("Follower too close to leader."));
          missionIds.delete(follower);
          status(follower, "Waiting for separation");
          if (!(await stopIds([follower]))) throw new Error("STOP failed");
        } else if (!tooClose) followTooClose = false;
      }
      // Follow handles its 2 m proximity by stopping the follower and waiting.
      if (c.behaviour !== "follow") {
        const positions = c.ids.map(point);
        for (let i = 0; i < positions.length; i++)
          for (let j = i + 1; j < positions.length; j++) {
            const minimum = c.behaviour === "coverage" ? 1.5 : c.spacing;
            if (positions[i] && positions[j]) {
              // Gap measured at Start; a pair that began closer than the minimum only must not get closer.
              const key = `${i}-${j}`;
              if (!startGap.has(key))
                startGap.set(key, distance(positions[i]!, positions[j]!));
              const d0 = startGap.get(key)!;
              if (
                distance(positions[i]!, positions[j]!) <
                Math.min(minimum, d0) -
                  (d0 < minimum ? Math.min(0.3, 0.15 * d0) : 0.05)
              )
                throw new Error("Robot separation below the planned minimum.");
            }
          }
      }
      if (c.behaviour === "formation" && ready && missionIds.size) {
        const points = c.ids.map(point);
        const states = c.ids.map((id) => {
          const m = s.snapshots[id]?.state?.mission;
          return m?.missionId === missionIds.get(id) ? m?.state : undefined;
        });
        if (points.every(Boolean)) {
          const rules = syncPauseRule(
            points.map((p, i) =>
              alongTrack(
                p!,
                toENU(plan.routes[i].path[1], plan.ref),
                plan.heading,
              ),
            ),
            c.ids.map((id) => paused.has(id)),
            states.map(
              (st, i) =>
                st === M.ACTIVE || (paused.has(c.ids[i]) && st === M.PAUSED),
            ),
            c.spacing,
          );
          for (let i = 0; i < rules.length; i++)
            if (rules[i] && !done.has(c.ids[i])) {
              const id = c.ids[i];
              await issue(
                id,
                rules[i] === "pause"
                  ? { case: "missionPause", value: {} }
                  : { case: "missionResume", value: {} },
                robotSignal(id),
              );
              if (rules[i] === "pause") paused.add(id);
              else paused.delete(id);
              status(
                id,
                rules[i] === "pause" ? "Paused for partner" : "Moving",
              );
            }
        }
      }
      await delay(250, signal);
    }
  };
  let watching: Promise<void> | undefined;
  try {
    // Watch startup too: abort prevents a slow upload from arming after Stop.
    watching = watch().catch(async (e) => {
      if (allJobsDone) return;
      run.abort.abort(e);
      await stopIds(c.ids);
    });
    for (const id of c.ids) {
      signal.throwIfAborted();
      status(id, "Taking control");
      await retainFleetLease(id);
      acquired.push(id);
      signal.throwIfAborted();
    }
    const api = useBackend.getState().api!;
    const session = await api.team.startSession(
      {
        team: c.ids.map((robotId) => ({
          robotId,
          role: "approach",
          vehicleType:
            useBackend.getState().registry[robotId].vehicleType === 1
              ? "ugv"
              : "quadruped",
        })),
        area: c.area.map(([lat, lon]) => ({ lat, lon })),
        mode: "known",
      },
      { signal },
    );
    signal.throwIfAborted();
    if (!session.sessionId)
      throw new Error("Coordinator did not create a logging session.");
    useSwarm.getState().patch({ sessionId: session.sessionId });
    c.ids.forEach((id) =>
      log(
        id,
        "Plan accepted",
        JSON.stringify({
          behaviour: c.behaviour,
          speed: c.speed,
          route: plan.routes.find((r) => r.id === id)?.path,
        }),
      ),
    );
    ready = true;
    if (c.behaviour === "follow")
      jobs.push(
        guard(
          c.ids.find((id) => id !== c.leaderId)!,
          follow,
        ),
      );
    else
      for (const route of plan.routes)
        jobs.push(
          guard(route.id, async () => {
            const path = route.path.slice(1);
            if (c.behaviour === "coverage" && c.returnHome) {
              await travel(route.id, path.slice(0, -1), "coverage");
              robotSignal(route.id).throwIfAborted();
              status(route.id, "Returning to start");
              await travel(route.id, [route.home], "return to start");
            } else await travel(route.id, path, c.behaviour);
          }),
        );
    await Promise.allSettled(jobs);
    signal.throwIfAborted();
  } catch (e) {
    run.abort.abort(e);
    c.ids
      .filter(
        (id) =>
          useSwarm.getState().statuses[id] !== "Completed" && !failed.has(id),
      )
      .forEach((id) => status(id, "Stopped", message(e), false));
  } finally {
    allJobsDone = true;
    const cancelled = signal.aborted;
    run.abort.abort();
    await Promise.allSettled(jobs);
    if (watching) await watching;
    // STOP again after RPCs unwind, before giving up the leases.
    // Always STOP first, even after a normal end: the disarm below must never be the only command.
    await stopIds(c.ids);
    // Owner: after any end (not Stop swarm, which does it itself) every ground robot is disarmed and back in MANUAL.
    if (!run.hold) {
      await disarmGround(c.ids);
      await setGroundManual(c.ids);
    }
    await run.hold;
    await Promise.allSettled(acquired.map(releaseFleetLease));
    c.ids.forEach((id) =>
      log(
        id,
        "Swarm ended",
        cancelled || failed.size ? "stopped" : "completed",
      ),
    );
    if (active === run) {
      active = undefined;
      // The operator's drawing stays after a failed or cancelled start; a finished run clears it.
      const ok = !cancelled && !failed.size;
      useSwarm.getState().patch({
        running: false,
        sessionId: "",
        routes: [],
        ...(ok ? { target: undefined, waypoints: [], area: [] } : {}),
      });
    }
  }
}
