// Team page state: roles, search area, detections and proposal cards.
import { create } from "zustand";
import type {
  CatalogSkill,
  CatalogTool,
  Goal,
  NluInfo,
  PlanNode,
  Step,
  TeamMap,
  TraceEntry,
} from "@/gen/orgcs/api/v1/team_service_pb";

export type TeamRole = "scout" | "supply" | "approach";
export type Detection = {
  id: string;
  lat: number;
  lon: number;
  label: string;
  confidence?: number;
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
  /** go_to: [lat, lon] from the robot's position when proposed, then the A* waypoints. */
  route?: [number, number][];
  state: "pending" | "sending" | "done" | "error";
  message?: string;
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
  detections: Detection[];
  proposals: Proposal[];
  reply: string;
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
  /** Send event-driven proposals (detection, re-route, reassign) at once, simulated robots only. */
  autoDispatch: boolean;
  /** Auto explore (independent own-frame ground robots): status line; running while the loop is active. */
  explore?: { running: boolean; finished: boolean; message: string };
  /** Fetched once per session. */
  catalog?: { sessionId: string; tools: CatalogTool[]; skills: CatalogSkill[] };
  patch: (p: Partial<TeamState>) => void;
};

export const useTeam = create<TeamState>((set) => ({
  mode: "explore",
  exploreRadiusM: 0,
  explainShow: true,
  autoDispatch: true,
  roles: {},
  area: [],
  drawing: false,
  started: false,
  detections: [],
  proposals: [],
  reply: "",
  sessionId: "",
  goal: "",
  plan: [],
  trace: [],
  patch: (p) => set(p),
}));

export const teamRobotIds = () => Object.keys(useTeam.getState().roles);
