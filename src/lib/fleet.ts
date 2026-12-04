// Robot types and the data of the offline demo fleet.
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
  camera: boolean;
  mission: boolean;
  lastSeen: string;
};
export const CENTER: [number, number] = [127.3645, 36.3695];
export const robots: Robot[] = [
  {
    id: "ugv-001",
    name: "ATLAS",
    type: "UGV",
    status: "online",
    battery: 84,
    mode: "AUTO",
    model: "Clearpath Husky",
    adapter: "ROS 2 · PX4",
    color: "#b5ed75",
    position: [127.3633, 36.3699],
    speed: 1.24,
    heading: 68,
    camera: true,
    mission: true,
    lastSeen: "< 1s ago",
  },
  {
    id: "ugv-002",
    name: "SCOUT",
    type: "UGV",
    status: "online",
    battery: 67,
    mode: "HOLD",
    model: "AgileX Scout Mini",
    adapter: "ROS 2",
    color: "#71b9fb",
    position: [127.3685, 36.3682],
    speed: 0,
    heading: 115,
    camera: true,
    mission: true,
    lastSeen: "< 1s ago",
  },
  {
    id: "usv-001",
    name: "NEREUS",
    type: "USV",
    status: "online",
    battery: 92,
    mode: "AUTO",
    model: "Research USV",
    adapter: "MAVLink · ArduPilot",
    color: "#c7a1fc",
    position: [127.3587, 36.3678],
    speed: 0.86,
    heading: 26,
    camera: true,
    mission: true,
    lastSeen: "< 1s ago",
  },
  {
    id: "uav-001",
    name: "KESTREL",
    type: "UAV",
    status: "stale",
    battery: 23,
    mode: "HOLD",
    model: "PX4 Quadcopter",
    adapter: "MAVLink · PX4",
    color: "#f4ba65",
    position: [127.3665, 36.373],
    speed: 0,
    heading: 302,
    camera: true,
    mission: false,
    lastSeen: "18s ago",
  },
  {
    id: "ugv-003",
    name: "RANGER",
    type: "UGV",
    status: "offline",
    battery: 0,
    mode: "OFFLINE",
    model: "Custom UGV",
    adapter: "ROS 2",
    color: "#7a8580",
    position: [127.3704, 36.3724],
    speed: 0,
    heading: 0,
    camera: false,
    mission: true,
    lastSeen: "24m ago",
  },
];
export type Waypoint = {
  id: string;
  lng: number;
  lat: number;
  speed: number;
  acceptanceRadiusM?: number;
};
export const initialWaypoints: Waypoint[] = [
  { id: "wp-1", lng: 127.362, lat: 36.3688, speed: 1.2 },
  { id: "wp-2", lng: 127.3633, lat: 36.3699, speed: 1.2 },
  { id: "wp-3", lng: 127.3648, lat: 36.3713, speed: 1.2 },
  { id: "wp-4", lng: 127.368, lat: 36.3713, speed: 1.2 },
  { id: "wp-5", lng: 127.368, lat: 36.3695, speed: 1.2 },
];
export type EventEntry = {
  id: string;
  time: string;
  severity: "info" | "warning" | "success";
  robot: string;
  message: string;
};
export const initialEvents: EventEntry[] = [
  {
    id: "e-1",
    time: "14:32:08",
    severity: "warning",
    robot: "KESTREL",
    message: "Telemetry stale · last heartbeat 18s ago",
  },
  {
    id: "e-2",
    time: "14:31:56",
    severity: "success",
    robot: "ATLAS",
    message: "Waypoint 2 reached · Campus perimeter",
  },
  {
    id: "e-3",
    time: "14:31:42",
    severity: "info",
    robot: "SCOUT",
    message: "Mode changed to HOLD · local operator",
  },
  {
    id: "e-4",
    time: "14:31:20",
    severity: "success",
    robot: "NEREUS",
    message: "Mission started · Water quality survey",
  },
  {
    id: "e-5",
    time: "14:30:05",
    severity: "info",
    robot: "ATLAS",
    message: "Simulator connected · ROS 2 adapter ready",
  },
];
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
