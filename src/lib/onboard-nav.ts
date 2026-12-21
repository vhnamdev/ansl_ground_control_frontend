import type { NavProgress, NavRequest } from "@/gen/orgcs/urp/v1/nav_pb";

export type OnboardHealth = {
  status: "ok" | "not installed" | "stale" | "unknown";
  state?: string;
};
type Health = { adapters: { name: string; message?: string }[] };
const STATES = new Set([
  "idle",
  "planning",
  "driving",
  "recovering",
  "waiting",
  "returning",
  "holding",
  "stalled",
  "junction",
]);

/** Health, rather than repeated progress snapshots, is the bridge freshness signal. */
export function parseOnboardNav(health?: Health | null): OnboardHealth {
  const line = health?.adapters.find((a) => a.name === "onboard_nav")?.message;
  if (line === "not installed" || line === "stale") return { status: line };
  const match = line?.match(/^ok ([a-z]+)$/);
  return match && STATES.has(match[1])
    ? { status: "ok", state: match[1] }
    : { status: "unknown" };
}

export type ExploreMode = "onboard" | "web";
export function selectExploreMode(
  health: (Health | null | undefined)[],
): ExploreMode {
  return health.length === 2 &&
    health.every((h) => parseOnboardNav(h).status === "ok")
    ? "onboard"
    : "web";
}

export type OnboardTask = "explore" | "goto" | "return_home" | "hold";
export type NavChoice = {
  id: string;
  label: string;
  task?: OnboardTask;
  cost?: number;
  unavailable?: string;
};
export type NavDecision = {
  outcome: "propose" | "finished" | "warning" | "ignore";
  reason: string;
  choices: NavChoice[];
  suggested?: string;
  requiresConfirmation: boolean;
};
const RETURN: NavChoice = {
  id: "return_home",
  label: "Return home",
  task: "return_home",
};
const EXPLORE: NavChoice = { id: "explore", label: "Explore", task: "explore" };
const HOLD: NavChoice = { id: "hold", label: "Hold", task: "hold" };

/** No side effects: only the operator's Send action may turn a proposal into a task. */
export function decideOnboardRequest(
  request: Pick<
    NavRequest,
    "requestId" | "taskId" | "kind" | "reason" | "options"
  >,
  task: { taskId: string; kind: OnboardTask },
  simulated = false,
): NavDecision {
  const ignore: NavDecision = {
    outcome: "ignore",
    reason: "Request does not belong to the current task.",
    choices: [],
    requiresConfirmation: false,
  };
  if (!request.requestId || !task.taskId || request.taskId !== task.taskId)
    return ignore;
  const propose = (reason: string, choices = [RETURN, HOLD]): NavDecision => ({
    outcome: "propose",
    reason: request.reason.trim() || reason,
    choices,
    suggested: choices.find((c) => c.task)?.id,
    requiresConfirmation: !simulated,
  });
  switch (request.kind) {
    case "done":
      if (task.kind === "return_home")
        return {
          outcome: "finished",
          reason: request.reason.trim() || "Robot is home.",
          choices: [],
          requiresConfirmation: false,
        };
      if (task.kind === "goto")
        return propose("Gap checked; explore again or return home.", [
          EXPLORE,
          RETURN,
          HOLD,
        ]);
      return task.kind === "explore"
        ? propose("Exploration finished; return to the recorded home.")
        : { ...ignore, reason: "Robot is holding." };
    case "decide":
      return propose("No frontier remains; return home.");
    case "battery":
      return propose("Battery is low; return home.");
    case "stuck": {
      const choices: NavChoice[] = [];
      for (const option of request.options) {
        if (!option.id || choices.some((c) => c.id === option.id)) continue;
        const task =
          option.id === "return_home"
            ? "return_home"
            : option.id === "hold"
              ? "hold"
              : undefined;
        choices.push({
          id: option.id,
          label: option.label || option.id,
          cost: option.cost,
          task,
          // The wire contract currently has no option response or exclusion-area field.
          ...(!task
            ? {
                unavailable:
                  "This option is not supported by the task protocol.",
              }
            : {}),
        });
      }
      if (!choices.some((c) => c.task === "return_home")) choices.push(RETURN);
      if (!choices.some((c) => c.task === "hold")) choices.push(HOLD);
      return propose(
        "Onboard recovery was exhausted; choose a safe next task.",
        choices,
      );
    }
    case "link_lost_returning":
      return {
        outcome: "warning",
        reason:
          request.reason.trim() ||
          "Link lost; robot is returning home locally.",
        choices: [],
        requiresConfirmation: false,
      };
    case "error":
      return propose("Onboard navigation failed; hold for inspection.", [HOLD]);
    default:
      return { ...ignore, reason: "Unknown navigation request." };
  }
}

export function currentNavProgress(
  progress: NavProgress | undefined,
  taskId?: string,
): NavProgress | undefined {
  return progress && (!taskId || progress.taskId === taskId)
    ? progress
    : undefined;
}

/** Never draw a path from another SLAM session, or non-finite points. */
export function onboardPath(progress?: NavProgress, slamSession?: number) {
  if (
    !progress ||
    (slamSession !== undefined &&
      progress.slamSession !== undefined &&
      slamSession !== progress.slamSession)
  )
    return [];
  return progress.path.length <= 50 &&
    progress.path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    ? progress.path.map(({ x, y }) => ({ x, y }))
    : [];
}

/** The robot's recorded home, only while it belongs to the map's SLAM session. */
export function homeMarker(
  progress: Pick<NavProgress, "home" | "slamSession"> | undefined,
  sessionNow: number | undefined,
) {
  const h = progress?.home;
  return h &&
    sessionNow !== undefined &&
    progress.slamSession === sessionNow &&
    Number.isFinite(h.x) &&
    Number.isFinite(h.y)
    ? { x: h.x, y: h.y, yaw: h.yaw }
    : null;
}

/** nav.request event attributes; the coordinator reads gaps/map as snake_case JSON. */
export function navRequestAttributes(
  request: Pick<NavRequest, "kind" | "reason" | "gaps" | "map">,
  task: { kind: string; gapId?: string },
): Record<string, string> {
  const a: Record<string, string> = {
    kind: request.kind,
    reason: request.reason.slice(0, 200),
    task_kind: task.kind,
  };
  if (request.gaps?.length)
    a.gaps = JSON.stringify(
      request.gaps.slice(0, 8).map((g) => ({
        id: g.id,
        x: g.x,
        y: g.y,
        width_m: g.widthM,
        dist_m: g.distM,
        reason: g.reason,
      })),
    );
  const m = request.map;
  if (m)
    a.map = JSON.stringify({
      free_m2: m.freeM2,
      frontier_m: m.frontierM,
      min_x: m.minX,
      min_y: m.minY,
      max_x: m.maxX,
      max_y: m.maxY,
    });
  if (task.gapId) a.gap_id = task.gapId;
  return a;
}
