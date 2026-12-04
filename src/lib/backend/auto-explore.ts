// Each robot explores and returns in its own SLAM/PX4 frame. The coordinator only runs the
// two loops together; it never merges maps or assigns targets in another robot's frame.
import { create } from "@bufbuild/protobuf";
import {
  GoalSchema,
  StepSchema,
  type Step,
} from "@/gen/orgcs/api/v1/team_service_pb";
import type { WatchLocalMapResponse } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import { VehicleType } from "@/gen/orgcs/urp/v1/common_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { commandCapability } from "@/lib/robot-contract";
import { parseNavSource } from "@/lib/nav-source";
import { parseFrameStatus } from "@/lib/frame-alignment";
import {
  clearBehind,
  planFrontier,
  planTo,
  type Grid,
  type RobotAt,
  type RoutePlan,
  type XY,
} from "@/lib/frontier";
import { decodeCells } from "@/lib/local-map";
import { teamRobotIds, useTeam } from "@/lib/team-store";
import { fleetLease } from "./fleet-mission-session";
import { subscribeLocalMap } from "./local-map-feed";
import { newInputSessionId } from "./teleop";
import { useBackend } from "./store";
import { issue, runMission, sendStop } from "./team-actions";

const M_PER_DEG = 111_320;
export const EXPLORE_SPEED_MPS = 0.25;
const SPEED_FLOOR_MPS = 0.1;
const SETTLE_MS = 2500;
const MAP_TIMEOUT_MS = 10_000;
const STUCK_MS = 8000;
const STUCK_M = 0.05;
// Reverse is straight, slow web manual control, only over this robot's known-free rear band.
const BACK_M = 0.4;
const BACK_MPS = 0.15;
const FOOTPRINT_M = 0.45;
const HALF_WIDTH_M = 0.35;
const MAX_BACKUPS = 3;
const MAX_REPLANS = 3;
const MAX_STEP_M = 1.5;
const HOME_M = 0.4;
const MAX_RETURN_HOPS = 10;

const EXPLORE = /\bexplor\w*|kh[aá]m ph[aá]|tự đi tìm|탐색|탐사/i;
export const isExploreCommand = (text: string) => EXPLORE.test(text);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
let active: AbortController | undefined;
let activeRobots: Explorer[] = [];
const say = (
  message: string,
  running = false,
  robot?: Explorer,
  ok = true,
  finished = false,
) => {
  useTeam.getState().patch({ explore: { running, message, finished } });
  for (const r of robot ? [robot] : activeRobots) log(r, "status", message, ok);
};

export function isExploreStuck(
  state: MissionRunState | undefined,
  activeMs: number,
  movedM: number,
) {
  return (
    state === MissionRunState.ACTIVE && activeMs >= STUCK_MS && movedM < STUCK_M
  );
}

/** Zero is an unknown session, so only two known, different sessions prove a reset. */
export function slamSessionChanged(
  homeSession: number | undefined,
  nextSession: number | undefined,
) {
  return !!homeSession && !!nextSession && homeSession !== nextSession;
}

/** stopTeam also sends STOP to the robots; abort prevents later hops or uploads from starting. */
export function cancelAutoExplore(why = "Auto explore stopped.") {
  active?.abort(new TeamFailure(why));
  if (useTeam.getState().explore?.running) say(why);
}

export function autoExploreBlock(): string | undefined {
  const s = useBackend.getState();
  const ids = teamRobotIds();
  if (ids.length !== 2)
    return "Auto explore needs exactly two ground robots in the team.";
  if (ids.some((id) => s.registry[id]?.vehicleType !== VehicleType.UGV))
    return "Auto explore is for two ground UGVs.";
  const outdoor = ids.find((id) => parseNavSource(s.health[id]?.health) === "gps");
  if (outdoor) return `${outdoor} is on GPS (outdoor); explore needs SLAM`;
  if (!useTeam.getState().started) return "Start the team first.";
  if (active)
    return "Auto explore is already running; stop the team before starting again.";
}

type Explorer = {
  id: string;
  sessionId: string;
  map?: WatchLocalMapResponse["map"];
  mapAt: number;
  fullMapAt: number;
  home?: { x: number; y: number; yaw: number; slamSession: number };
  slamRestarted?: boolean;
  invalidSince?: number;
  phase: "explore" | "return" | "home" | "stopped";
  reason?: string;
  hop: number;
  returnHops: number;
  backups: number;
  replans: number;
  avoid: XY[];
  steps: Step[];
};

class TeamFailure extends Error {}

function log(robot: Explorer, name: string, detail: string, ok = true) {
  try {
    void useBackend
      .getState()
      .api?.team.postEvent({
        sessionId: robot.sessionId,
        robotId: robot.id,
        code: "explore.log",
        attributes: {
          step: name,
          detail: detail.slice(0, 300),
          ok: String(ok),
          phase: robot.phase,
          hop: String(robot.hop),
        },
        detections: [],
        area: [],
      })
      .catch(() => undefined);
  } catch {
    // Diagnostics must never interrupt motion control, even on a synchronous failure.
  }
}

function explain(robot: Explorer) {
  const t = useTeam.getState();
  t.patch({
    goal: "explore",
    explain: {
      seq: (t.explain?.seq ?? 0) + 1,
      input: `explore: ${robot.id} hop ${robot.hop}`,
      lang: "en",
      goal: create(GoalSchema, { name: "explore" }),
      steps: [...robot.steps],
    },
  });
}

function step(
  robot: Explorer,
  name: string,
  permission: string,
  detail: string,
  ok = true,
) {
  log(robot, name, detail, ok);
  robot.steps.push(
    create(StepSchema, { kind: "tool", name, permission, detail, ok }),
  );
  explain(robot);
}

function beginHop(robot: Explorer) {
  robot.steps = [
    create(StepSchema, {
      kind: "skill",
      name: "explore",
      ok: true,
      detail: `${robot.id}: phase ${robot.phase}, hop ${robot.hop}`,
    }),
  ];
  log(robot, "explore", robot.steps[0].detail);
  explain(robot);
}

/** Sleep is abortable, including first-map waits, settling and manual reverse. */
function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Pose-only updates must never make a retained pre-reset grid look fresh. */
export function isResetMapReady(
  map: { width: number } | undefined,
  fullMapAt: number,
  resetAt: number,
) {
  return (map?.width ?? 0) > 0 && fullMapAt >= resetAt + 1200;
}

export async function startAutoExplore() {
  const block = autoExploreBlock();
  if (block) throw new Error(block);
  const controller = new AbortController();
  const { signal } = controller;
  active = controller;
  const ids = teamRobotIds();
  const sessionId = useTeam.getState().sessionId;
  const b = () => useBackend.getState();
  const robots: Explorer[] = ids.map((id) => ({
    id,
    sessionId,
    mapAt: 0,
    fullMapAt: 0,
    phase: "explore",
    hop: 0,
    returnHops: 0,
    backups: 0,
    replans: 0,
    avoid: [],
    steps: [],
  }));
  activeRobots = robots;
  const subscriptions: (() => void)[] = [];
  let pending: Promise<void>[] = [];
  let finished = false;

  const checkTeam = () => {
    signal.throwIfAborted();
    if (
      !useTeam.getState().started ||
      useTeam.getState().sessionId !== sessionId ||
      !ids.every((id) => id in useTeam.getState().roles)
    )
      throw new TeamFailure("The team session ended or changed.");
    if (
      !b().api ||
      b().sessionExpired ||
      b().connected.fleet === false ||
      b().connected.telemetry === false
    )
      throw new TeamFailure("Backend is disconnected.");
  };

  const check = (robot: Explorer) => {
    checkTeam();
    if (
      robot.slamRestarted ||
      slamSessionChanged(robot.home?.slamSession, robot.map?.slamSession)
    )
      throw new Error("SLAM restarted: its map and start position were lost");
    const st = b().snapshots[robot.id]?.state;
    const valid =
      !!st?.positionValid &&
      !!st.position &&
      Number.isFinite(st.position.latitudeDeg) &&
      Number.isFinite(st.position.longitudeDeg);
    // An EKF reset can drop one sample; only a sustained loss (3 s) is a real LiDAR/SLAM failure.
    if (valid) robot.invalidSince = 0;
    else if (!robot.invalidSince) robot.invalidSince = Date.now();
    else if (Date.now() - robot.invalidSince > 3000)
      throw new Error("LiDAR/position lost (no valid PX4 position for 3 s).");
    if (parseFrameStatus(b().health[robot.id]?.health).state !== "own")
      throw new Error("Frame alignment is no longer own.");
    if (robot.mapAt && Date.now() - robot.mapAt > MAP_TIMEOUT_MS)
      throw new Error("Its own local map stopped updating.");
  };

  const readMap = async (robot: Explorer) => {
    const deadline = Date.now() + MAP_TIMEOUT_MS;
    while (!robot.map) {
      check(robot);
      if (Date.now() >= deadline)
        throw new Error("No own local map received within 10 s.");
      await pause(100, signal);
    }
    check(robot);
    const m = robot.map;
    const p = m.pose;
    if (
      !m.width ||
      !m.height ||
      !(m.resolutionM > 0) ||
      !p ||
      ![p.xM, p.yM, p.yawRad, m.originXM, m.originYM].every(Number.isFinite)
    )
      throw new Error("Its own local map has no valid grid or pose.");
    const cells = await decodeCells(m.cellsZlib, m.width, m.height);
    check(robot);
    // Waypoints are anchored on a valid PX4 position; ride out a brief EKF reset.
    for (let t = 0; !b().snapshots[robot.id]?.state?.positionValid; t++) {
      if (t >= 30) throw new Error("LiDAR/position lost (no valid PX4 position for 3 s).");
      await pause(100, signal);
      check(robot);
    }
    const at = b().snapshots[robot.id]!.state!.position!;
    const k = Math.cos((at.latitudeDeg * Math.PI) / 180);
    if (Math.abs(k) < 1e-6)
      throw new Error("Cannot convert this PX4 position to local waypoints.");
    const lat0 = at.latitudeDeg - p.xM / M_PER_DEG;
    const lon0 = at.longitudeDeg + p.yM / (M_PER_DEG * k);
    const grid: Grid = {
      width: m.width,
      height: m.height,
      resolution: m.resolutionM,
      originX: m.originXM,
      originY: m.originYM,
      cells,
    };
    const pose: RobotAt = { id: robot.id, x: p.xM, y: p.yM, yaw: p.yawRad };
    return {
      grid,
      pose,
      slamSession: m.slamSession,
      at: [at.latitudeDeg, at.longitudeDeg] as XY,
      toLatLon: ([x, y]: XY): XY => [
        lat0 + x / M_PER_DEG,
        lon0 - y / (M_PER_DEG * k),
      ],
    };
  };

  const prepareFrame = async (robot: Explorer) => {
    const own = () =>
      parseFrameStatus(b().health[robot.id]?.health).state === "own";
    if (own()) return;
    try {
      checkTeam();
      const armed = b().snapshots[robot.id]?.state?.mode?.armed;
      if (armed !== false)
        throw new Error(
          armed
            ? "Cannot clear frame alignment while this robot is armed."
            : "Cannot clear frame alignment: its disarmed state is unknown.",
        );
      step(
        robot,
        "clear_alignment",
        "PROPOSE",
        `${robot.id}: clearing frame alignment before recording its own-frame home.`,
      );
      // issue sends confirmed: true, matching the merged panel's Clear alignment command.
      await issue(
        robot.id,
        { case: "setFrameAlignment", value: { clear: true } },
        signal,
      );
      const deadline = Date.now() + 5000;
      while (!own()) {
        checkTeam();
        if (Date.now() >= deadline)
          throw new Error(
            "Frame alignment did not become own within 5 s after clearing.",
          );
        await pause(100, signal);
      }
      step(
        robot,
        "clear_alignment",
        "READ",
        `${robot.id}: own frame confirmed.`,
      );
    } catch (e) {
      step(
        robot,
        "clear_alignment",
        "PROPOSE",
        `${robot.id}: ${messageOf(e)}`,
        false,
      );
      throw e;
    }
  };

  const resetMap = async (robot: Explorer) => {
    if (
      !commandCapability(b().registry[robot.id], CommandKind.RESET_LOCAL_MAP)
    ) {
      step(
        robot,
        "reset_map",
        "READ",
        `${robot.id}: map was not cleared (older edge).`,
      );
      return;
    }
    try {
      check(robot);
      step(
        robot,
        "reset_map",
        "PROPOSE",
        `${robot.id}: clearing its 2D local map; SLAM keeps running.`,
      );
      robot.map = undefined;
      robot.fullMapAt = 0;
      await issue(robot.id, { case: "resetLocalMap", value: {} }, signal);
      const resetAt = Date.now();
      while (!isResetMapReady(robot.map, robot.fullMapAt, resetAt)) {
        check(robot);
        if (Date.now() >= resetAt + 6000)
          throw new Error("local map did not restart");
        await pause(100, signal);
      }
      step(
        robot,
        "reset_map",
        "READ",
        `${robot.id}: fresh full grid received after clearing.`,
      );
    } catch (e) {
      step(robot, "reset_map", "READ", `${robot.id}: ${messageOf(e)}`, false);
      throw e;
    }
  };

  const driveBack = async (robot: Explorer) => {
    const id = robot.id;
    const api = b().api;
    const lease = fleetLease(id);
    const cap = commandCapability(
      b().registry[id],
      CommandKind.VELOCITY_SETPOINT,
    );
    if (!api || !lease) throw new Error("Control was lost.");
    if (!cap?.limits || cap.limits.forwardOnly)
      throw new Error("Cannot reverse: manual reverse is off on its edge.");
    const live = () => b().snapshots[id]?.state;
    check(robot);
    await issue(
      id,
      { case: "setOperatingMode", value: { mode: OperatingMode.MANUAL } },
      signal,
    );
    for (
      let t = 0;
      !(
        live()?.mode?.mode === "MANUAL" &&
        (live()?.control?.manualAuthorityEpoch ?? 0n) !== 0n
      );
      t++
    ) {
      check(robot);
      if (t > 30) throw new Error("Did not enter MANUAL to back up.");
      await pause(100, signal);
    }
    check(robot);
    const epoch = live()!.control!.manualAuthorityEpoch;
    const { serverTimeUnixNs } = await api.control.renewLease({
      leaseId: lease.leaseId,
      ttlS: 10,
    });
    check(robot);
    const t0 = performance.now();
    const deadline = () =>
      serverTimeUnixNs +
      BigInt(Math.floor((performance.now() - t0) * 1e6)) +
      200_000_000n;
    const sid = newInputSessionId();
    let seq = 0n;
    const send = (x: number, end = false) => {
      seq++;
      return api.control.sendSetpoint(
        {
          robotId: id,
          leaseId: lease.leaseId,
          setpoint: {
            inputSessionId: sid,
            inputBegin: seq === 1n,
            inputEnd: end,
            authorityEpoch: epoch,
            inputSequence: seq,
            inputExpiresAtUnixNs: deadline(),
            frame: cap.frame,
            linearMps: { x, y: 0, z: 0 },
            angularRadps: { x: 0, y: 0, z: 0 },
          },
        },
        { signal: AbortSignal.timeout(250) },
      );
    };
    try {
      const steps = Math.ceil(BACK_M / BACK_MPS / 0.1);
      for (let k = 0; k < steps; k++) {
        check(robot);
        if (!live()?.mode?.armed || live()?.mode?.mode !== "MANUAL")
          throw new Error("Left MANUAL while backing up.");
        await send(-BACK_MPS);
        await pause(100, signal);
      }
    } finally {
      await send(0, true).catch(() => undefined);
    }
    check(robot);
    await issue(id, { case: "hold", value: {} }, signal);
  };

  const backUp = async (robot: Explorer, target: XY) => {
    try {
      check(robot);
      await sendStop([robot.id]);
      await pause(800, signal);
      const { grid, pose } = await readMap(robot);
      if (
        !clearBehind(
          grid,
          pose.x,
          pose.y,
          pose.yaw!,
          FOOTPRINT_M,
          FOOTPRINT_M + BACK_M + 0.2,
          HALF_WIDTH_M,
          FOOTPRINT_M,
        )
      ) {
        robot.avoid.push(target, [pose.x, pose.y]);
        const reason = "Stuck and the space behind it is not known to be free";
        if (robot.replans >= MAX_REPLANS)
          throw new Error(
            `${reason} after ${MAX_REPLANS} replans: move it by hand.`,
          );
        robot.replans++;
        step(
          robot,
          "back_up",
          "PROPOSE",
          `${robot.id}: ${reason}; skipping target and position, replan ${robot.replans}/${MAX_REPLANS}.`,
          false,
        );
        say(
          `Auto explore: ${robot.id} cannot back up; skipping target and replanning (${robot.replans}/${MAX_REPLANS}).`,
          true,
          robot,
          false,
        );
        return;
      }
      robot.backups++;
      if (robot.backups > MAX_BACKUPS)
        throw new Error(
          `Stuck again after ${MAX_BACKUPS} back-ups: move it by hand.`,
        );
      step(
        robot,
        "back_up",
        "PROPOSE",
        `${robot.id}: blocked; straight reverse ${BACK_M} m at ${BACK_MPS} m/s (${robot.backups}/${MAX_BACKUPS}), own map rear band is free.`,
      );
      say(
        `Auto explore: ${robot.id} is blocked, backing up ${BACK_M} m.`,
        true,
        robot,
      );
      await driveBack(robot);
    } catch (e) {
      if (!signal.aborted)
        step(
          robot,
          "back_up",
          "PROPOSE",
          `${robot.id}: ${messageOf(e)}`,
          false,
        );
      throw e;
    }
  };

  const travel = async (
    robot: Explorer,
    missionId: string,
    pathM: number,
    target: XY,
  ) => {
    const deadline = Date.now() + 20_000 + (pathM / SPEED_FLOOR_MPS) * 1000;
    const track: { t: number; p: XY }[] = [];
    let previousState: MissionRunState | undefined;
    for (;;) {
      check(robot);
      const st = b().snapshots[robot.id]!.state!;
      const mission = st.mission;
      const state =
        mission?.missionId === missionId ? mission.state : undefined;
      if (state !== previousState) {
        step(
          robot,
          "mission_state",
          "READ",
          `${robot.id}: mission ${missionId} ${state === undefined ? "not yet reported" : MissionRunState[state]}.`,
          state !== MissionRunState.ABORTED && state !== MissionRunState.FAILED,
        );
        previousState = state;
      }
      if (state === MissionRunState.ABORTED || state === MissionRunState.FAILED)
        throw new Error("Its mission stopped (aborted or failed).");
      if (state === MissionRunState.COMPLETED) {
        robot.backups = 0;
        robot.replans = 0;
        await issue(robot.id, { case: "hold", value: {} }, signal);
        return;
      }
      const now = Date.now();
      if (state === MissionRunState.ACTIVE && st.position) {
        track.push({
          t: now,
          p: [st.position.latitudeDeg, st.position.longitudeDeg],
        });
        while (track.length > 1 && now - track[1].t >= STUCK_MS) track.shift();
        const [la, lo] = track[0].p;
        const moved = Math.max(
          ...track.map(({ p }) =>
            Math.hypot(
              (p[0] - la) * M_PER_DEG,
              (p[1] - lo) * M_PER_DEG * Math.cos((la * Math.PI) / 180),
            ),
          ),
        );
        if (isExploreStuck(state, now - track[0].t, moved)) {
          step(
            robot,
            "stuck",
            "READ",
            `${robot.id}: moved less than ${STUCK_M} m during ${STUCK_MS / 1000} s ACTIVE.`,
            false,
          );
          await backUp(robot, target);
          return;
        }
      } else track.length = 0;
      if (now > deadline)
        throw new Error("Did not reach its waypoint in time.");
      await pause(500, signal);
    }
  };

  const runRobot = async (robot: Explorer) => {
    for (;;) {
      check(robot);
      robot.hop++;
      beginHop(robot);
      const { grid, pose, toLatLon, at } = await readMap(robot);
      let free = 0,
        unknown = 0;
      for (const c of grid.cells) {
        if (c === 1) free++;
        else if (c === 0) unknown++;
      }
      const area = grid.resolution ** 2;
      step(
        robot,
        "read_map",
        "READ",
        `${robot.id}: own SLAM map; known free ${(free * area).toFixed(2)} m², unknown ${(unknown * area).toFixed(2)} m².`,
      );
      robot.avoid.push([pose.x, pose.y]);
      let plan: RoutePlan | undefined;
      let kind = "home",
        why = "Return to the recorded start position in its own frame.";
      if (robot.phase === "explore") {
        const result = planFrontier(grid, [pose], {
          avoid: robot.avoid,
          sector: robot.home,
          maxStepM: MAX_STEP_M,
        });
        const frontier = result.plans[0];
        if (!frontier) {
          if (robot.replans)
            throw new Error(
              `No alternative route after ${robot.replans} replans with rear space not known free.`,
            );
          step(robot, "plan", "READ", `${robot.id}: ${result.reason}`);
          robot.phase = "return";
          say(
            `Auto explore: ${robot.id} finished its sector and is returning home.`,
            true,
            robot,
          );
          continue;
        }
        plan = frontier;
        kind = frontier.kind;
        why = frontier.why;
      } else {
        const home = robot.home!;
        if (Math.hypot(pose.x - home.x, pose.y - home.y) <= HOME_M) {
          step(
            robot,
            "plan",
            "READ",
            `${robot.id}: home; within ${HOME_M} m of start. Holding here.`,
          );
          check(robot);
          await issue(robot.id, { case: "hold", value: {} }, signal);
          check(robot);
          robot.phase = "home";
          say(
            `Auto explore: ${robot.id} is home (HOLD); waiting for the other robot.`,
            true,
            robot,
          );
          return;
        }
        if (robot.returnHops >= MAX_RETURN_HOPS)
          throw new Error(
            `Could not get within ${HOME_M} m of home after ${MAX_RETURN_HOPS} return hops.`,
          );
        plan = planTo(grid, pose, [home.x, home.y], { maxStepM: MAX_STEP_M });
        if (!plan) throw new Error("No passable route home in its own map.");
        robot.returnHops++;
      }
      const first =
        plan.route.find(
          (p) => Math.hypot(p[0] - pose.x, p[1] - pose.y) >= 0.1,
        ) ?? plan.target;
      const angle =
        Math.atan2(first[1] - pose.y, first[0] - pose.x) - pose.yaw!;
      const turnDeg =
        (Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) * 180) /
        Math.PI;
      const targetText = `(${plan.target[0].toFixed(2)}, ${plan.target[1].toFixed(2)})`;
      step(
        robot,
        "plan",
        "READ",
        `${robot.id}: ${kind}, target ${targetText}, path ${plan.pathM.toFixed(2)} m, turn ${turnDeg.toFixed(0)} deg. ${why}`,
      );
      step(
        robot,
        "go_to",
        "PROPOSE",
        `${robot.id} → ${targetText}, ${EXPLORE_SPEED_MPS} m/s.`,
      );
      const waypoints = plan.route.map(toLatLon);
      check(robot);
      const missionId = await runMission(
        robot.id,
        `Explore ${robot.phase} hop ${robot.hop}`,
        waypoints.map(([lat, lon]) => ({
          kind: "waypoint",
          lat,
          lon,
          altM: 0,
        })),
        EXPLORE_SPEED_MPS,
        { signal, acceptanceRadiusM: 0.2 },
      );
      check(robot);
      const t = useTeam.getState();
      const ownCards = t.proposals.filter(
        (p) => p.robotId === robot.id && p.args.explore === true,
      );
      const remove = new Set(
        ownCards.slice(0, Math.max(0, ownCards.length - 3)).map((p) => p.id),
      );
      t.patch({
        proposals: [
          ...t.proposals.filter((p) => !remove.has(p.id)),
          {
            id: `explore-${missionId}-${robot.id}-${robot.hop}`,
            tool: "go_to",
            robotId: robot.id,
            text: `explore → hop ${robot.hop}`,
            reason: why,
            route: [at, ...waypoints],
            args: {
              explore: true,
              phase: robot.phase,
              hop: robot.hop,
              speed_mps: EXPLORE_SPEED_MPS,
            },
            sendable: false,
            state: "done",
          },
        ],
      });
      if (robot.phase === "explore") robot.avoid.push(plan.target);
      say(
        `Auto explore: ${robot.id} ${robot.phase} hop ${robot.hop}, ${plan.pathM.toFixed(2)} m.`,
        true,
        robot,
      );
      await travel(robot, missionId, plan.pathM, plan.target);
      await pause(SETTLE_MS, signal);
      const after = await readMap(robot);
      robot.avoid.push([after.pose.x, after.pose.y]);
    }
  };

  const stopRobot = async (robot: Explorer) => {
    await sendStop([robot.id]).catch((error) => {
      step(
        robot,
        "stop",
        "STOP",
        `${robot.id}: STOP failed: ${messageOf(error)}`,
        false,
      );
    });
  };

  const guarded = async (robot: Explorer, work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      checkTeam();
      if (e instanceof TeamFailure) throw e;
      robot.phase = "stopped";
      robot.reason = messageOf(e);
      step(
        robot,
        "stop",
        "STOP",
        `${robot.id}: stopped: ${robot.reason}`,
        false,
      );
      say(
        `Auto explore: ${robot.id} stopped: ${robot.reason}`,
        true,
        robot,
        false,
      );
      await stopRobot(robot);
    }
  };
  say("Auto explore: waiting for both robots' own local maps…", true);
  try {
    checkTeam();
    const api = b().api;
    // Record homes before moving; a missing map only excludes its own robot.
    pending = robots.map((robot) =>
      guarded(robot, async () => {
        beginHop(robot);
        await prepareFrame(robot);
        subscriptions.push(
          subscribeLocalMap(api!, robot.id, (response) => {
            if (
              response.robotId === robot.id &&
              response.map &&
              !signal.aborted &&
              robot.phase !== "stopped"
            ) {
              // Pose-only frames arrive between full grids; retain the last grid in this frame.
              const m = response.map;
              if (slamSessionChanged(robot.home?.slamSession, m.slamSession)) {
                robot.slamRestarted = true;
                return;
              }
              // If home was recorded before a session was known, establish the first known baseline.
              if (robot.home && !robot.home.slamSession && m.slamSession)
                robot.home.slamSession = m.slamSession;
              const slamSession = m.slamSession || robot.map?.slamSession || 0;
              // A reset before home is recorded still invalidates the old grid.
              if (slamSessionChanged(robot.map?.slamSession, m.slamSession))
                robot.map = undefined;
              if (m.width > 0 && m.height > 0) {
                robot.map = { ...m, slamSession };
                robot.fullMapAt = Date.now();
              } else if (robot.map && m.pose)
                robot.map = { ...robot.map, pose: m.pose, slamSession };
              robot.mapAt = Date.now();
            }
          }),
        );
        await resetMap(robot);
        const { pose, slamSession } = await readMap(robot);
        robot.home = { x: pose.x, y: pose.y, yaw: pose.yaw!, slamSession };
        check(robot);
        robot.avoid.push([pose.x, pose.y]);
        step(
          robot,
          "home",
          "READ",
          `${robot.id}: recorded home (${pose.x.toFixed(2)}, ${pose.y.toFixed(2)}), yaw ${pose.yaw!.toFixed(2)} rad.`,
        );
      }),
    );
    await Promise.all(pending);
    checkTeam();
    pending = robots
      .filter((robot) => robot.phase !== "stopped")
      .map((robot) => guarded(robot, () => runRobot(robot)));
    await Promise.all(pending);
    checkTeam();
    finished = true;
  } catch (e) {
    const reason = messageOf(signal.aborted ? signal.reason : e);
    controller.abort(e);
    for (const robot of robots) {
      if (robot.phase !== "home" && robot.phase !== "stopped") {
        robot.phase = "stopped";
        robot.reason = reason;
      }
      step(robot, "stop", "STOP", `${robot.id}: team stop: ${reason}`, false);
    }
    await Promise.allSettled(robots.map(stopRobot));
  } finally {
    controller.abort();
    subscriptions.forEach((unsubscribe) => unsubscribe());
    await Promise.allSettled(pending);
    const summary = robots
      .map(
        (robot) =>
          `${robot.id} ${robot.phase === "home" ? "home" : `stopped: ${robot.reason}`}`,
      )
      .join("; ");
    say(
      `Explore finished: ${summary}`,
      false,
      undefined,
      robots.every((robot) => robot.phase === "home"),
      finished,
    );
    if (active === controller) {
      active = undefined;
      activeRobots = [];
    }
  }
}
