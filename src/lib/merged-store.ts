// Last map merge (Indoor map -> Merge maps), reused by the Swarm indoor map.
import { create } from "zustand";
import type { MergeLocalMapsResponse } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import type { MapGrid } from "./map-merge-view";

export type MergedResult = {
  /** robot_ids[0] is the reference: the merged frame is its SLAM frame. */
  ids: [string, string];
  res: MergeLocalMapsResponse;
  grid?: MapGrid;
  at: number;
};

export const useMerged = create<{
  merged?: MergedResult;
  set: (merged?: MergedResult) => void;
}>((set) => ({ set: (merged) => set({ merged }) }));
