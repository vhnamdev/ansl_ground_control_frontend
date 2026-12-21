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
