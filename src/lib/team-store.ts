// Team page state: roles, search area, detections and proposal cards.
import { create } from "zustand";
import type { NavRequest } from "@/gen/orgcs/urp/v1/nav_pb";
import type { ExploreMode, NavDecision, OnboardTask } from "@/lib/onboard-nav";

import type {
  CatalogSkill,
  CatalogTool,
  Goal,
  NluInfo,
  PlanNode,
  PlanOption,
  Step,
  TeamMap,
  TraceEntry,
} from "@/gen/orgcs/api/v1/team_service_pb";

export type OnboardRobot = {
  taskId: string;
  kind: OnboardTask;
  finished: boolean;
  /** Gap of the current check_gap goto task. */
  gapId?: string;
  request?: NavRequest;
  decision?: NavDecision;
  sending?: boolean;
  message?: string;
};

export type TeamRole = "scout" | "supply" | "approach";
export type Detection = {
  id: string;
  lat: number;
  lon: number;
  label: string;
  confidence?: number;
  /** detection.found events carry these (GUI review O). */
  robotId?: string;
  at?: number;
  /** Thumbnail URL when the event has an image attribute. */
  image?: string;
  /** Small JPEG data URL of the robot's camera at detection time (not a detector crop). */
  thumb?: string;
  thumbAt?: number;
};
export type Proposal = {
  id: string;
  tool: string;
  robotId: string;
  args: Record<string, unknown>;
  /** Human text shown on the card. */
  text: string;
  /** Render-only cards (status, list_detections) have no Send. */
  sendable: boolean;
  /** Why the planner chose it (v2). */
  reason?: string;
  /** The coordinator's proposal id, matched against `superseded`. */
  pid?: string;
  /** Coordinator ids (pid) of the steps that must finish first (multi-step commands). */
  after?: string[];
  /** go_to: [lat, lon] from the robot's position when proposed, then the A* waypoints. */
  route?: [number, number][];
  state: "pending" | "sending" | "done" | "error";
  message?: string;
};

/** One line of the team chat: what the operator typed, what the AI understood and did, robot asks. */
export type ChatMsg = {
  id: number;
  role: "user" | "ai" | "robot";
  text: string;
  at: number;
  /** ai: call | clarify | refuse | answer | info | stop | error */
  outcome?: string;
  /** ai: who understood the sentence (nlu, parser, llm, stop_rule ...) */
  source?: string;
  /** ai: acts and slots the NLU read */
  understood?: string;
  /** ai: tasks handed out, "tool → robot" */
  tasks?: string[];
};

/** A robot event that came back after a plan (GUI review U, Feedback step). */
export type Feedback = {
  id: string;
  at: number;
  code: string;
  robotId: string;
  text: string;
};

export type TeamModeKind = "explore" | "known";
export type Explain = {
  /** Bumps with every answer. */
  seq: number;
  /** What was interpreted: the sentence, or the event code. */
  input: string;
  lang: string;
  nlu?: NluInfo;
  steps: Step[];
  goal?: Goal;
};

type TeamState = {
  mode: TeamModeKind;
  /** Half side of the auto search square in explore mode; 0 = coordinator default. */
  exploreRadiusM: number;
  roles: Record<string, TeamRole>;
  /** [lat, lon] vertices of the search area. */
  area: [number, number][];
  drawing: boolean;
  started: boolean;
  /** Owner rule: Merge maps unlocks only after a team run was stopped. */
  mergeReady: boolean;
  detections: Detection[];
  proposals: Proposal[];
  reply: string;
  /** Team chat history (newest last, capped). */
  chat: ChatMsg[];
  /** An interpret request is in flight (mission stage Understand). */
  interpreting: boolean;
  /** When the current plan was last changed by an answer with tasks (ms). */
  planAt: number;
  /** Detections and mission completed/failed events from the robots. */
  feedback: Feedback[];
  /** GUI review M: plans offered by the last typed answer; "" selected = Plan A. */
  options: PlanOption[];
  selectedOption: string;
  /** Plan card under the pointer: its routes are drawn dashed on the map. */
  previewOption: string;
  optionsNote: string;
  /** GUI review O: the detection the operator clicked (map flies there, red marker stays). */
  focus?: { id: string; seq: number };
  /** Coordinator session; empty until the team is started. */
  sessionId: string;
  goal: string;
  plan: PlanNode[];
  trace: TraceEntry[];
  /** The map agent's grid: what the UAV has seen and the obstacles it found. */
  map?: TeamMap;
  /** The last answer, for the explanation view. */
  explain?: Explain;
  /** Show the reasoning panel on the map; it replays every answer. */
  explainShow: boolean;
  /** The reasoning panel starts collapsed to a pill. */
  explainCollapsed: boolean;
  /** Owner 2026-12-07: the AI sends every task itself (typed or event-driven, real robots too); off = Send by hand. */
  autoDispatch: boolean;
  /** Auto explore (independent own-frame ground robots): status line; running while the loop is active. */
  explore?: {
    running: boolean;
    finished: boolean;
    message: string;
    mode?: ExploreMode;
  };
  onboard?: Record<string, OnboardRobot>;
  /** Fetched once per session. */
  catalog?: { sessionId: string; tools: CatalogTool[]; skills: CatalogSkill[] };
  patch: (p: Partial<TeamState>) => void;
};

export const useTeam = create<TeamState>((set) => ({
  mode: "explore",
  exploreRadiusM: 0,
  explainShow: true,
  explainCollapsed: true,
  autoDispatch: true,
  roles: {},
  area: [],
  drawing: false,
  started: false,
  mergeReady: false,
  detections: [],
  proposals: [],
  reply: "",
  chat: [],
  interpreting: false,
  planAt: 0,
  feedback: [],
  options: [],
  selectedOption: "A",
  previewOption: "",
  optionsNote: "",
  sessionId: "",
  goal: "",
  plan: [],
  trace: [],
  patch: (p) => set(p),
}));

/** Removes the A* routes drawn for these robots' cards (only sent cards when `sentOnly`). */
export function dropTeamRoutes(ids: string[], sentOnly = false) {
  const { proposals, patch } = useTeam.getState();
  if (!proposals.some((p) => p.route && ids.includes(p.robotId))) return;
  patch({
    proposals: proposals.map((p) =>
      p.route && ids.includes(p.robotId) && !(sentOnly && p.state === "pending")
        ? { ...p, route: undefined }
        : p,
    ),
  });
}

export const teamRobotIds = () => Object.keys(useTeam.getState().roles);

let chatSeq = 0;
/** Appends a chat line (keeps the last 200). */
export function pushChat(m: Omit<ChatMsg, "id" | "at">) {
  const chat = useTeam.getState().chat;
  useTeam.getState().patch({
    chat: [...chat, { ...m, id: ++chatSeq, at: Date.now() }].slice(-200),
  });
}
