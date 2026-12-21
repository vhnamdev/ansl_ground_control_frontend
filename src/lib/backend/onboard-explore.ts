// Onboard run: task decisions require Send; bounded reverse requests recover automatically.
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { GoalSchema, StepSchema } from "@/gen/orgcs/api/v1/team_service_pb";
import {
  NavTaskKind,
  NavGoalSchema,
  type NavRequest,
} from "@/gen/orgcs/urp/v1/nav_pb";
import {
  decideOnboardRequest,
  navRequestAttributes,
  parseOnboardNav,
  type NavDecision,
  type OnboardTask,
} from "@/lib/onboard-nav";
import {
  pushChat,
  teamRobotIds,
  useTeam,
  type OnboardRobot,
} from "@/lib/team-store";
import { newRequestId, useBackend } from "./store";
import {
  aiChat,
  issue,
  sendStop,
  disarmGround,
  runMission,
} from "./team-actions";
import { subscribeLocalMap } from "./local-map-feed";
import { driveExploreBack } from "./explore-reverse";
import { clearBehind, type Grid } from "@/lib/frontier";
import { decodeCells } from "@/lib/local-map";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { commandCapability } from "@/lib/robot-contract";
import type { WatchLocalMapResponse } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import type { StoredRobotEvent } from "@/gen/orgcs/api/v1/audit_service_pb";

const SPEED_MPS = 0.25;
// A task is bounded, but must outlive the command delivery deadline. Never renew it from telemetry.
const TASK_LIFETIME_MS = 30 * 60 * 1000;
const KINDS = {
  explore: NavTaskKind.EXPLORE,
  goto: NavTaskKind.GOTO,
  return_home: NavTaskKind.RETURN_HOME,
  hold: NavTaskKind.HOLD,
};
type Run = {
  controller: AbortController;
  sessionId: string;
  ids: string[];
  seen: Set<string>;
  recovering: Set<string>;
  recoveries: Map<string, { count: number; x: number; y: number }>;
  pending: Set<Promise<void>>;
  steps: ReturnType<typeof create<typeof StepSchema>>[];
  // The NLP answer that started this run stays on top of the Reasoning panel.
  base: ReturnType<typeof useTeam.getState>["explain"];
};
let active: Run | undefined;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function patchRobot(id: string, change: Partial<OnboardRobot>) {
  const { onboard, patch } = useTeam.getState();
  const robot = onboard?.[id];
  if (robot) patch({ onboard: { ...onboard, [id]: { ...robot, ...change } } });
}
function check(run: Run) {
  run.controller.signal.throwIfAborted();
  const t = useTeam.getState();
  if (
    active !== run ||
    !t.started ||
    t.sessionId !== run.sessionId ||
    !run.ids.every((id) => id in t.roles)
  )
    throw new Error("The team session ended or changed.");
}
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

export function cancelOnboardExplore(why = "Auto explore stopped.") {
  const run = active;
  if (!run) return;
  run.controller.abort(new Error(why));
  for (const id of run.ids) patchRobot(id, { decision: undefined });
}

/** Called only for typed RobotEvent.nav_request payloads; IDs survive event replay. */
export function receiveOnboardRequest(robotId: string, request: NavRequest) {
  const run = active;
  if (!run || run.controller.signal.aborted || !run.ids.includes(robotId))
    return;
  const robot = useTeam.getState().onboard?.[robotId];
  if (!robot || robot.finished) return;
  const key = `${robotId}:${request.requestId}`;
  if (run.seen.has(key) || robot.taskId !== request.taskId) return;
  log(run, robotId, "request", `${request.kind}: ${request.reason}`);
  if (request.kind === "reverse") {
    run.seen.add(key);
    if (run.recovering.has(robotId)) return;
    run.recovering.add(robotId);
    const pending = recoverReverse(run, robotId, request).finally(() => {
      run.recovering.delete(robotId);
      run.pending.delete(pending);
    });
    run.pending.add(pending);
    return;
  }
  if (run.recovering.has(robotId)) return;
  const decision = decideOnboardRequest(
    request,
    robot,
    useBackend.getState().registry[robotId]?.identity?.simulated === true,
  );
  if (decision.outcome === "ignore") return;
  run.seen.add(key);
  // Owner workflow: the robot drives itself and only asks when stuck; then the AI answers.
  if (decision.outcome === "propose" && run.sessionId) {
    run.recovering.add(robotId);
    const pending = askAi(run, robotId, request, decision).finally(() => {
      run.recovering.delete(robotId);
      run.pending.delete(pending);
    });
    run.pending.add(pending);
    return;
  }
  patchRobot(robotId, {
    request,
    decision,
    message: undefined,
    finished: decision.outcome === "finished",
  });
}

/** Local recovery is exhausted: hand it to the AI as a "stuck" request (operator choices as fallback). */
async function escalate(
  run: Run,
  id: string,
  request: NavRequest,
  why: string,
) {
  const stuck = {
    ...request,
    kind: "stuck",
    reason: `${request.reason}; ${why}`,
  } as NavRequest;
  const robot = useTeam.getState().onboard?.[id];
  const fallback = decideOnboardRequest(
    stuck,
    robot ?? { taskId: request.taskId, kind: "explore" },
  );
  if (!run.sessionId) {
    patchRobot(id, { request: stuck, decision: fallback, message: undefined });
    return;
  }
  await askAi(run, id, stuck, fallback);
}

/** The robot asked: the AI coordinator decides its next task; the operator's choices are only the fallback. */
async function askAi(
  run: Run,
  robotId: string,
  request: NavRequest,
  fallback: NavDecision,
) {
  const robot = useTeam.getState().onboard?.[robotId];
  patchRobot(robotId, { message: "Asking the AI coordinator…" });
  pushChat({
    role: "robot",
    text: `${robotId}: ${request.kind} — ${request.reason}`,
  });
  try {
    const api = useBackend.getState().api;
    if (!api) throw new Error("Backend is not connected.");
    const res = await api.team.postEvent(
      {
        sessionId: run.sessionId,
        robotId,
        code: "nav.request",
        attributes: navRequestAttributes(request, {
          kind: robot?.kind ?? "",
          gapId: robot?.gapId,
        }),
        detections: [],
        area: [],
      },
      { signal: run.controller.signal },
    );
    check(run);
    const r = res.result;
    if (r) pushChat(aiChat(r));
    for (const st of r?.steps ?? [])
      log(run, robotId, `AI ${st.name}`, st.detail, st.ok, false);
    const next = r?.proposals.find(
      (p) =>
        p.robotId === robotId &&
        (p.tool === "explore" ||
          p.tool === "check_gap" ||
          p.tool === "return_home" ||
          p.tool === "hold"),
    );
    if (!next) {
      // No task from the AI (or it is not in this session): the operator decides as before.
      if (r?.reply) log(run, robotId, "AI answer", r.reply, true, false);
      patchRobot(robotId, { request, decision: fallback, message: undefined });
      return;
    }
    log(run, robotId, "AI answer", `${next.tool}: ${next.reason}`, true, false);
    const a = (next.args ?? {}) as Record<string, unknown>;
    if (next.tool === "check_gap") {
      const x = Number(a.x);
      const y = Number(a.y);
      const t = Number(a.tol_m);
      const tolM = Number.isFinite(t) && t >= 0.1 && t <= 0.25 ? t : 0.2;
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        typeof a.gap_id !== "string"
      )
        throw new Error("check_gap needs gap_id, x and y.");
      await sendTask(run, robotId, "goto", undefined, { x, y, tolM }, a.gap_id);
    } else {
      // The gap is often outside the original sector: explore from where the robot stands.
      const p = request.pose;
      if (next.tool === "explore" && a.after_gap && !p)
        log(
          run,
          robotId,
          "task",
          "no pose: exploring with the recorded sector",
        );
      await sendTask(
        run,
        robotId,
        next.tool as OnboardTask,
        next.tool === "explore" && a.after_gap && p
          ? { x: p.x, y: p.y, yaw: p.yaw }
          : undefined,
      );
    }
    patchRobot(robotId, { message: r?.reply || next.reason });
  } catch (e) {
    if (run.controller.signal.aborted) return;
    log(
      run,
      robotId,
      "AI answer",
      `unavailable: ${messageOf(e)}; operator decides`,
      false,
    );
    patchRobot(robotId, { request, decision: fallback, message: undefined });
  }
}

/** Explicit operator action. The task/request pair is rechecked at dispatch, including after Stop. */
export async function sendOnboardChoice(
  robotId: string,
  requestId: string,
  choiceId: string,
) {
  const run = active;
  if (!run) throw new Error("Auto explore is no longer running.");
  check(run);
  const robot = useTeam.getState().onboard?.[robotId];
  const choice = robot?.decision?.choices.find((c) => c.id === choiceId);
  if (
    !robot ||
    robot.finished ||
    robot.sending ||
    robot.request?.requestId !== requestId ||
    robot.decision?.outcome !== "propose" ||
    !choice?.task
  )
    throw new Error(
      choice?.unavailable || "This navigation proposal is no longer available.",
    );
  if (choice.task !== "hold") await startBootstrapMission(run, robotId);
  await sendTask(run, robotId, choice.task);
}

async function sendTask(
  run: Run,
  id: string,
  kind: OnboardTask,
  sector?: { x: number; y: number; yaw: number },
  goal?: { x: number; y: number; tolM: number },
  gapId?: string,
) {
  check(run);
  log(run, id, "task", `Sending ${kind}; keeping recorded home`);
  const previous = useTeam.getState().onboard?.[id];
  const taskId = newRequestId();
  patchRobot(id, {
    taskId,
    kind,
    gapId,
    sending: true,
    decision: undefined,
    request: undefined,
    message: undefined,
  });
  try {
    await issue(
      id,
      {
        case: "navTask",
        value: {
          taskId,
          kind: KINDS[kind],
          sector,
          goal: goal && create(NavGoalSchema, goal),
          speedMps: SPEED_MPS,
          expiresUnixMs: BigInt(Date.now() + TASK_LIFETIME_MS),
        },
      },
      run.controller.signal,
    );
    check(run);
    patchRobot(id, { sending: false });
    log(run, id, "task", `${kind} task acknowledged`);
  } catch (e) {
    if (!run.controller.signal.aborted) {
      patchRobot(id, { ...previous, sending: false, message: messageOf(e) });
    }
    throw e;
  }
}

// Bootstrap PX4 through the normal arm/mission Start path; nav replaces this short leg.
export const BOOTSTRAP_M = 2;

export function anchorAhead(
  latDeg: number,
  lonDeg: number,
  headingDeg: number,
  metres = BOOTSTRAP_M,
) {
  const h = (headingDeg * Math.PI) / 180;
  return {
    lat: latDeg + (metres * Math.cos(h)) / 111_320,
    lon:
      lonDeg +
      (metres * Math.sin(h)) / (111_320 * Math.cos((latDeg * Math.PI) / 180)),
  };
}

async function startBootstrapMission(run: Run, id: string) {
  check(run);
  const s = useBackend.getState().snapshots[id]?.state;
  const p = s?.position;
  if (!s?.positionValid || !p || !Number.isFinite(s.headingDeg))
    throw new Error(
      `${id} has no valid position/heading for the onboard mission bootstrap.`,
    );
  const a = anchorAhead(p.latitudeDeg, p.longitudeDeg, s.headingDeg);
  log(run, id, "mission", "Arming/starting 2 m bootstrap at 0.25 m/s");
  await runMission(
    id,
    "onboard-nav-bootstrap",
    [{ kind: "waypoint", lat: a.lat, lon: a.lon, altM: 0 }],
    SPEED_MPS,
    { signal: run.controller.signal, acceptanceRadiusM: 0.5 },
  );
}

// Owner (2026-12-06): the indoor map starts blank at Start team. Clears only the 2D grid;
// SLAM frame, PX4 position and home are unchanged. Waits for a fresh full grid so nav does not
// see an all-unknown map (which would read as "blocked everywhere").
async function clearLocalMap(run: Run, id: string) {
  if (
    !commandCapability(
      useBackend.getState().registry[id],
      CommandKind.RESET_LOCAL_MAP,
    )
  ) {
    log(run, id, "reset_map", "Map not cleared (edge has no reset)", false);
    return;
  }
  const api = useBackend.getState().api;
  if (!api) throw new Error("Control connection lost.");
  let fullAt = 0;
  const unsubscribe = subscribeLocalMap(api, id, (response) => {
    if (response.robotId === id && response.map?.width && response.map.height)
      fullAt = Date.now();
  });
  try {
    await issue(
      id,
      { case: "resetLocalMap", value: {} },
      run.controller.signal,
    );
    const resetAt = Date.now();
    while (fullAt < resetAt + 1200) {
      check(run);
      if (Date.now() >= resetAt + 6000)
        throw new Error(`${id}: local map did not restart after clearing.`);
      await pause(100, run.controller.signal);
    }
    log(run, id, "reset_map", "Local map cleared; drawing from Start");
  } finally {
    unsubscribe();
  }
}

async function startPose(run: Run, id: string) {
  const b = useBackend.getState();
  const p = b.snapshots[id]?.state?.navProgress?.pose;
  if (p && [p.x, p.y, p.yaw].every(Number.isFinite))
    return { x: p.x, y: p.y, yaw: p.yaw };
  // A fresh module normally reports pose; use the existing own-frame map stream if needed.
  let pose: { x: number; y: number; yaw: number } | undefined;
  const unsubscribe = subscribeLocalMap(b.api!, id, (response) => {
    const p = response.map?.pose;
    if (
      response.robotId === id &&
      p &&
      [p.xM, p.yM, p.yawRad].every(Number.isFinite)
    )
      pose = { x: p.xM, y: p.yM, yaw: p.yawRad };
  });
  try {
    const deadline = Date.now() + 10_000;
    while (!pose) {
      check(run);
      if (Date.now() >= deadline)
        throw new Error(`${id}: no current onboard pose.`);
      await pause(100, run.controller.signal);
    }
    return pose;
  } finally {
    unsubscribe();
  }
}

async function poll(run: Run, since: Date) {
  const api = useBackend.getState().api;
  if (!api) return; // The robot owns the link-loss return; reconnect must never replay a task.
  for (const robotId of run.ids) {
    let pageToken = "";
    const events: StoredRobotEvent[] = [];
    do {
      check(run);
      const response = await api.audit.listRobotEvents(
        {
          robotId,
          since: timestampFromDate(since),
          pageSize: 100,
          pageToken,
        },
        { signal: run.controller.signal },
      );
      check(run);
      events.push(...response.events);
      pageToken = response.nextPageToken;
    } while (pageToken);
    // Audit pages are newest first. Consume oldest first so a newer warning/error wins.
    for (const { event } of events.reverse())
      if (event?.navRequest) receiveOnboardRequest(robotId, event.navRequest);
  }
}

export async function startOnboardExplore(ids = teamRobotIds()) {
  if (active) throw new Error("Auto explore is already running.");
  const run: Run = {
    controller: new AbortController(),
    sessionId: useTeam.getState().sessionId,
    ids,
    seen: new Set(),
    recovering: new Set(),
    recoveries: new Map(),
    pending: new Set(),
    steps: [],
    base: useTeam.getState().explain,
  };
  active = run;
  const since = new Date();
  const t = useTeam.getState();
  t.patch({
    onboard: Object.fromEntries(
      run.ids.map((id) => [
        id,
        { taskId: "", kind: "explore", finished: false },
      ]),
    ),
    proposals: [],
    explore: {
      running: true,
      finished: false,
      mode: "onboard",
      message: "Onboard navigation: preparing tasks…",
    },
  });
  let finished = false;
  let message = "Onboard navigation stopped.";
  let pending: Promise<void>[] = [];
  try {
    check(run);
    await Promise.all(run.ids.map((id) => clearLocalMap(run, id)));
    // Capture both sectors before sending either task; never project another robot's frame.
    const poses = await Promise.all(run.ids.map((id) => startPose(run, id)));
    check(run);
    if (
      run.ids.some(
        (id) =>
          parseOnboardNav(useBackend.getState().health[id]?.health).status !==
          "ok",
      )
    )
      throw new Error("Onboard navigation is no longer healthy.");
    // Complete the bootstrap upload/start before nav can replace the stored checksum.
    pending = run.ids.map(async (id, i) => {
      await startBootstrapMission(run, id);
      await sendTask(run, id, "explore", poses[i]);
    });
    await Promise.all(pending);
    while (true) {
      check(run);
      try {
        await poll(run, since);
        message =
          "Onboard navigation: waiting for robot requests or operator confirmation.";
      } catch (e) {
        check(run);
        message = `Navigation requests unavailable: ${messageOf(e)}`;
      }
      check(run);
      if (run.ids.every((id) => useTeam.getState().onboard?.[id]?.finished)) {
        finished = true;
        message = "Both robots are home. Merge maps is ready.";
        break;
      }
      useTeam.getState().patch({
        explore: { running: true, finished: false, mode: "onboard", message },
      });
      await pause(1000, run.controller.signal);
    }
  } catch (e) {
    message = messageOf(e);
  } finally {
    // Cancellation wins over any in-flight task and invalidates every proposal before STOP.
    run.controller.abort();
    await Promise.allSettled([...pending, ...run.pending]);
    for (const id of run.ids)
      patchRobot(id, { sending: false, decision: undefined });
    if (!finished) {
      try {
        await sendStop(run.ids);
      } catch {
        /* Stop team also reports its explicit STOP result. */
      } finally {
        await disarmGround(run.ids);
      }
    }
    if (active === run) active = undefined;
    useTeam.getState().patch({
      explore: { running: false, finished, mode: "onboard", message },
    });
  }
}

/** Known-free distance along a ray on the robot's own map (stops at occupied/unknown, max 3 m). */
function freeRay(g: Grid, x: number, y: number, a: number) {
  for (let d = 0; d <= 3; d += g.resolution / 2) {
    const i = Math.floor((x + d * Math.cos(a) - g.originX) / g.resolution);
    const j = Math.floor((y + d * Math.sin(a) - g.originY) / g.resolution);
    if (
      i < 0 ||
      j < 0 ||
      i >= g.width ||
      j >= g.height ||
      g.cells[j * g.width + i] !== 1
    )
      return d;
  }
  return 3;
}

function log(
  run: Run,
  id: string,
  step: string,
  detail: string,
  ok = true,
  post = true,
) {
  // Same Reasoning panel as the web explore: newest 40 steps of this run.
  try {
    run.steps = [
      ...run.steps,
      create(StepSchema, {
        kind: "tool",
        name: `${id} ${step}`,
        permission: "READ",
        detail,
        ok,
      }),
    ].slice(-40);
    const t = useTeam.getState();
    const base = run.base;
    t.patch({
      explain: {
        // Same seq: appending must not remount and replay the panel from step 1.
        seq: t.explain?.seq ?? 1,
        input: base?.input ?? "explore: onboard navigation",
        lang: base?.lang ?? "en",
        nlu: base?.nlu,
        goal: base?.goal ?? create(GoalSchema, { name: "explore" }),
        steps: [...(base?.steps ?? []), ...run.steps],
      },
    });
  } catch {
    /* Display cannot prevent STOP or recovery. */
  }
  if (!post) return;
  try {
    void useBackend
      .getState()
      .api?.team.postEvent({
        sessionId: run.sessionId,
        robotId: id,
        code: "explore.log",
        attributes: {
          step,
          detail: detail.slice(0, 300),
          ok: String(ok),
          phase: "onboard",
        },
        detections: [],
        area: [],
      })
      .catch(() => undefined);
  } catch {
    /* Logging cannot prevent STOP or recovery. */
  }
}

async function recoverReverse(run: Run, id: string, request: NavRequest) {
  try {
    check(run);
    patchRobot(id, {
      request,
      sending: true,
      decision: undefined,
      message: "Stopping for rear-map check…",
    });
    log(run, id, "stop", "Reverse requested: STOP before recovery");
    await sendStop([id]);
    check(run);
    await pause(800, run.controller.signal);
    const api = useBackend.getState().api;
    if (!api) throw new Error("Control connection lost.");
    let map: WatchLocalMapResponse["map"];
    let mapAt = 0;
    let pose: { xM: number; yM: number } | undefined; // latest, pose-only updates included
    const unsubscribe = subscribeLocalMap(api, id, (response) => {
      if (response.robotId === id && response.map?.pose)
        pose = response.map.pose;
      if (
        response.robotId === id &&
        response.map?.width &&
        response.map.height
      ) {
        map = response.map;
        mapAt = Date.now();
      }
    });
    try {
      const deadline = Date.now() + 10_000;
      while (!map) {
        check(run);
        if (Date.now() >= deadline)
          throw new Error("No own local map for reverse.");
        await pause(100, run.controller.signal);
      }
      const m = map;
      const slamSession = m.slamSession;
      const p = m.pose;
      if (
        !p ||
        ![p.xM, p.yM, p.yawRad, m.originXM, m.originYM, m.resolutionM].every(
          Number.isFinite,
        ) ||
        m.resolutionM <= 0
      )
        throw new Error("Invalid own map/pose for reverse.");
      const grid: Grid = {
        width: m.width,
        height: m.height,
        resolution: m.resolutionM,
        originX: m.originXM,
        originY: m.originYM,
        cells: await decodeCells(m.cellsZlib, m.width, m.height),
      };
      check(run);
      const previous = run.recoveries.get(id);
      const count =
        previous && Math.hypot(p.xM - previous.x, p.yM - previous.y) < 0.8
          ? previous.count + 1
          : 1;
      if (count > 3) {
        // The robot cannot solve it: ask the AI (owner workflow), do not just give up.
        await escalate(run, id, request, "three reverses here did not free it");
        return;
      }
      run.recoveries.set(id, { count, x: p.xM, y: p.yM });
      // Band = the body's own width (half 0.225 m + 3 cm): ±0.35 m hit the corridor's side wall
      // and refused a free reverse (ugv-202, 2026-12-06). A wall at the nose never blocks this.
      if (
        !clearBehind(grid, p.xM, p.yM, p.yawRad, 0.45, 0.95, 0.255, 0.45, true)
      ) {
        log(
          run,
          id,
          "rear_check",
          "Obstacle right behind: cannot reverse",
          false,
        );
        await escalate(
          run,
          id,
          request,
          "blocked ahead, on both sides and behind",
        );
        return;
      }
      log(run, id, "rear_check", "Own map: no mapped obstacle in rear band");
      log(
        run,
        id,
        "reverse",
        `Reverse 0.4 m (measured) at 0.25 m/s (${count}/3)`,
      );
      // 3-point turn: reverse with the wheels turned away from the more open side, so the nose
      // swings toward it; the new task then takes the new heading as straight (owner, 2026-12-06).
      const open = (side: number) =>
        freeRay(grid, p.xM, p.yM, p.yawRad + (side * Math.PI) / 2);
      const left = open(1),
        right = open(-1);
      let steer: -1 | 0 | 1 = left >= right ? -1 : 1; // wheels right -> nose swings left
      // The tail swings toward the wheel side: back up straight if that side is tight at the rear.
      const tail = freeRay(
        grid,
        p.xM - 0.35 * Math.cos(p.yawRad),
        p.yM - 0.35 * Math.sin(p.yawRad),
        p.yawRad - (steer * Math.PI) / 2,
      );
      if (tail < 0.35) steer = 0;
      log(
        run,
        id,
        "reverse",
        `Turning reverse 0.4 m (measured): free left ${left.toFixed(1)} m, right ${right.toFixed(1)} m -> ${steer === 0 ? "straight (tail side tight)" : `nose to the ${steer < 0 ? "left" : "right"}`}`,
      );
      await driveExploreBack(
        id,
        run.controller.signal,
        () => {
          check(run);
          if (map?.slamSession !== slamSession || Date.now() - mapAt > 10_000)
            throw new Error(
              "Own local map changed session or stopped during reverse.",
            );
        },
        steer,
        0.4,
        () => (pose ? Math.hypot(pose.xM - p.xM, pose.yM - p.yM) : 0),
      );
      check(run);
      log(
        run,
        id,
        "reverse",
        "Reverse complete; new explore task (home retained)",
      );
      // Still armed after the back-up: the nav mission itself restarts AUTO. A 2 m straight
      // bootstrap here would drive straight back toward the obstacle just reversed from.
      await sendTask(run, id, "explore");
      check(run);
      patchRobot(id, { sending: false, message: "Exploring after reverse." });
      log(run, id, "restart", "Explore mission restarted");
    } finally {
      unsubscribe();
    }
  } catch (e) {
    if (!run.controller.signal.aborted) {
      log(run, id, "reverse", messageOf(e), false);
      patchRobot(id, { sending: false, message: messageOf(e) });
      await sendStop([id]).catch(() => undefined);
    }
  }
}
