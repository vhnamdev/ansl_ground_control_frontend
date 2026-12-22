import { create } from "zustand";
import type { LatLon } from "./swarm-geometry";
export type Behaviour = "formation" | "coverage" | "rendezvous" | "follow";
export type SwarmRoute = {
  id: string;
  path: LatLon[];
  home: LatLon;
  distanceM: number;
  /** Coverage only: sweep lanes (two waypoints each) in this robot's strip. */
  lanes?: number;
};
export type SwarmConfig = {
  ids: string[];
  behaviour: Behaviour;
  target?: LatLon;
  area: LatLon[];
  shape: "line" | "column";
  spacing: number;
  speed: number;
  laneSpacing: number;
  returnHome: boolean;
  meetMode: "meet" | "surround";
  /** Meet: ordered waypoints the group passes side by side; the last one is `target`. */
  waypoints: LatLon[];
  radius: number;
  leaderId: string;
  /** Optional UAV scouts (GUI review I): each flies over the target or area centre at its own altitude. Never a ground slot. */
  scoutIds: string[];
  /** Follow: the operator drives the leader, or the leader runs its uploaded mission. */
  leaderMode: "manual" | "mission";
  followDistance: number;
  /** Mission leader: the uploaded mission the operator confirmed; Start refuses any other. */
  leaderMission?: { missionId: string; version: number };
};
type SwarmState = SwarmConfig & {
  /** Outdoor satellite map, or the last merged indoor map (shared SLAM frame). */
  view: "outdoor" | "indoor";
  drawing: boolean;
  running: boolean;
  sessionId: string;
  routes: SwarmRoute[];
  statuses: Record<string, string>;
  events: { at: number; id: string; step: string; detail?: string }[];
  patch: (p: Partial<SwarmState>) => void;
};
export const useSwarm = create<SwarmState>((set) => ({
  ids: [],
  behaviour: "formation",
  shape: "line",
  spacing: 2,
  speed: 0.25,
  area: [],
  laneSpacing: 2,
  returnHome: true,
  meetMode: "meet",
  waypoints: [],
  radius: 3,
  leaderId: "",
  scoutIds: [],
  leaderMode: "manual",
  followDistance: 2.5,
  view: "outdoor",
  drawing: false,
  running: false,
  sessionId: "",
  routes: [],
  statuses: {},
  events: [],
  patch: (p) => set(p),
}));
/** Map click on the Swarm goal: Meet appends a waypoint (the last is the goal); other modes keep one goal. */
export function setSwarmGoal(p: LatLon) {
  const t = useSwarm.getState();
  if (t.behaviour === "rendezvous" && t.meetMode === "meet")
    t.patch({ waypoints: [...meetWaypoints(t), p], target: p });
  else t.patch({ target: p, waypoints: [] });
}
/** Meet waypoints still ending at the goal; a goal moved in another mode resets the list to that goal. */
export function meetWaypoints(
  c: Pick<SwarmConfig, "waypoints" | "target">,
): LatLon[] {
  const last = c.waypoints.at(-1);
  if (!c.target) return [];
  return last && last[0] === c.target[0] && last[1] === c.target[1]
    ? c.waypoints
    : [c.target];
}
export function moveSwarmWaypoint(i: number, p: LatLon) {
  const w = meetWaypoints(useSwarm.getState()).map((x, j) => (j === i ? p : x));
  useSwarm.getState().patch({ waypoints: w, target: w.at(-1) });
}
export function dropSwarmWaypoint() {
  const w = meetWaypoints(useSwarm.getState()).slice(0, -1);
  useSwarm.getState().patch({ waypoints: w, target: w.at(-1) });
}
