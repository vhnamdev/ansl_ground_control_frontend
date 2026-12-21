import type { Status, VehicleType } from "./fleet.ts";

export type PickerRobot = {
  id: string;
  name: string;
  type: VehicleType;
  status: Status;
  reason?: string;
  /** Role shown beside the name, e.g. "S" for a UAV scout. */
  tag?: string;
};
export type RobotFilter = {
  query: string;
  type: VehicleType | "all";
  status: Status | "all";
};

const RANK: Record<Status, number> = { online: 0, stale: 1, offline: 2 };

export function filterRobots(
  robots: PickerRobot[],
  f: RobotFilter,
): PickerRobot[] {
  const q = f.query.trim().toLowerCase();
  return robots
    .filter(
      (r) =>
        (f.type === "all" || r.type === f.type) &&
        (f.status === "all" || r.status === f.status),
    )
    .filter(
      (r) =>
        !q ||
        r.name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q),
    )
    .sort(
      (a, b) => RANK[a.status] - RANK[b.status] || a.name.localeCompare(b.name),
    );
}
