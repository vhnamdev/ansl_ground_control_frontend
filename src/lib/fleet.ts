// Robot types. No demo fleet: only real robots from the backend are shown.
export type VehicleType = "UGV" | "USV" | "UAV" | "QUADRUPED";
export type Status = "online" | "stale" | "offline";
export type Robot = {
  /** Backend only: false = quarantined (lease, commands except STOP and uploads refused). */
  enabled?: boolean;
  /** Backend only: owner's username ("" = no owner, admin view). */
  owner?: string;
  /** Backend only: the signed-in member owns it or holds a DRIVE share. Undefined (demo) = yes. */
  canDrive?: boolean;
  /** Backend only: the signed-in user owns it. */
  owned?: boolean;
  /** Backend only: who drives, as the edge reports it. */
  operatingMode?: "IDLE" | "MANUAL" | "MISSION" | "AI" | "UNKNOWN";
  /** Backend only: RC_CHANNELS older than 1 s. */
  rcStale?: boolean;
  batteryAvailable?: boolean;
  positionValid?: boolean;
  simulated?: boolean;
  freshness?: string;
  ageMs?: number;
  connection?: { transport: "simulator" | "edge"; endpoint: string };
  id: string;
  name: string;
  type: VehicleType;
  status: Status;
  battery: number;
  mode: string;
  model: string;
  adapter: string;
  color: string;
  position: [number, number];
  speed?: number;
  heading: number;
  /** Backend only: false = no valid heading (heading is then 0, not north). */
  headingKnown?: boolean;
  camera: boolean;
  mission: boolean;
  lastSeen: string;
};
export const CENTER: [number, number] = [127.3645, 36.3695];
export const robots: Robot[] = [];
export type Waypoint = {
  id: string;
  lng: number;
  lat: number;
  speed: number;
  acceptanceRadiusM?: number;
};
export const initialWaypoints: Waypoint[] = [];
export type EventEntry = {
  id: string;
  time: string;
  severity: "info" | "warning" | "success";
  robot: string;
  message: string;
};
export const initialEvents: EventEntry[] = [];
export function routeDistance(points: Waypoint[]) {
  const rad = Math.PI / 180;
  return points.slice(1).reduce((total, p, i) => {
    const a = points[i];
    const dLat = (p.lat - a.lat) * rad;
    const dLng = (p.lng - a.lng) * rad;
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(p.lat * rad) * Math.sin(dLng / 2) ** 2;
    return total + 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }, 0);
}
export function validateMission(points: Waypoint[]) {
  if (points.length < 2) return "Add at least two waypoints.";
  if (points.length > 100) return "A mission supports up to 100 waypoints.";
  for (const p of points) {
    if (
      !Number.isFinite(p.lng) ||
      !Number.isFinite(p.lat) ||
      Math.abs(p.lng) > 180 ||
      Math.abs(p.lat) > 90
    )
      return "Invalid geographic coordinates.";
    if (p.speed <= 0 || p.speed > 3 || !Number.isFinite(p.speed))
      return "Speed must be between 0 and 3 m/s.";
    if (
      Math.abs(p.lng - CENTER[0]) > 0.008 ||
      Math.abs(p.lat - CENTER[1]) > 0.006
    )
      return "Waypoint is outside the simulator geofence.";
  }
  return null;
}
