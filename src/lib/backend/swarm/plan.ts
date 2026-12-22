import { VehicleType } from "@/gen/orgcs/urp/v1/common_pb";
import { Connectivity } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { parseNavSource } from "@/lib/nav-source";
import { parseFrameStatus, sharedFrame } from "@/lib/frame-alignment";
import { supportsCommand, supportsMissions } from "@/lib/robot-contract";
import { lawnmower } from "@/lib/team-survey";
import { useTeam } from "@/lib/team-store";
import {
  meetWaypoints,
  type SwarmConfig,
  type SwarmRoute,
} from "@/lib/swarm-store";
import {
  toENU,
  fromENU,
  centroid,
  headingTo,
  formationSlots,
  surroundSlots,
  followGoal,
  assignSlots,
  splitStrips,
  distance,
  routeLength,
  routesSeparated,
  pairMinimum,
  segmentInPolygon,
  type Point,
  type LatLon,
} from "@/lib/swarm-geometry";
import { useBackend, type BackendState } from "../store";

export function positionOf(
  id: string,
  s = useBackend.getState(),
  maxAgeMs = 2000,
): LatLon | undefined {
  const snap = s.snapshots[id],
    p = snap?.state?.position;
  const arrival = s.arrivals[id];
  if (
    !snap?.state?.positionValid ||
    !p ||
    !Number.isFinite(p.latitudeDeg) ||
    !Number.isFinite(p.longitudeDeg) ||
    Math.abs(p.latitudeDeg) > 85 ||
    Math.abs(p.longitudeDeg) > 180 ||
    snap.freshness !== Freshness.FRESH ||
    arrival === undefined ||
    performance.now() - arrival + Number(snap.ageMs) > maxAgeMs
  )
    return;
  return [p.latitudeDeg, p.longitudeDeg];
}
export function frameSignature(
  ids: string[],
  s = useBackend.getState(),
): string {
  return JSON.stringify(
    ids.map((id) => [
      parseNavSource(s.health[id]?.health),
      parseFrameStatus(s.health[id]?.health),
    ]),
  );
}
export function commonFrameBlock(
  ids: string[],
  s = useBackend.getState(),
): string | undefined {
  const sources = ids.map((id) => parseNavSource(s.health[id]?.health));
  if (sources.every((n) => n === "gps")) return;
  if (
    sources.every((n) => n === "slam") &&
    sharedFrame(ids.map((id) => parseFrameStatus(s.health[id]?.health)))
  )
    return;
  return "Use GPS on every robot, or SLAM aligned to the same reference.";
}
export function robotBlock(id: string, s: BackendState): string | undefined {
  const r = s.registry[id];
  if (!r || ![VehicleType.UGV, VehicleType.QUADRUPED].includes(r.vehicleType))
    return "Ground robots only.";
  if (r.connectivity !== Connectivity.ONLINE) return "Robot is offline.";
  if (!positionOf(id, s)) return "A fresh valid position is required.";
}
export function swarmBlock(
  c: SwarmConfig,
  s = useBackend.getState(),
): string | undefined {
  if (!s.api || s.mode !== "backend" || s.sessionExpired)
    return "Connect the backend first.";
  if (
    c.ids.length < 2 ||
    c.ids.length > 8 ||
    new Set(c.ids).size !== c.ids.length
  )
    return "Select 2–8 ground robots of the same type.";
  if (new Set(c.ids.map((id) => s.registry[id]?.vehicleType)).size !== 1)
    return "Select ground robots of the same vehicle type.";
  for (const id of c.ids) {
    const reason = robotBlock(id, s);
    if (reason) return reason;
  }
  const frame = commonFrameBlock(c.ids, s);
  if (frame) return frame;
  if (useTeam.getState().started || c.ids.some((id) => s.fleetMissions[id]))
    return "End Team and other fleet missions before starting Swarm.";
  if (!Number.isFinite(c.speed) || c.speed <= 0 || c.speed > 0.25)
    return "Speed must be above 0 and at most 0.25 m/s.";
  if (
    !Number.isFinite(c.spacing) ||
    c.spacing < 1.5 ||
    !Number.isFinite(c.laneSpacing) ||
    c.laneSpacing < 1.5 ||
    !Number.isFinite(c.followDistance) ||
    c.followDistance < 2
  )
    return "Spacing must be ≥1.5 m; follow distance must be ≥2 m.";
  if (
    c.behaviour === "follow" &&
    (c.ids.length !== 2 || !c.ids.includes(c.leaderId))
  )
    return "Follow needs two robots and a selected leader.";
  for (const id of c.ids.filter(
    (id) => c.behaviour !== "follow" || id !== c.leaderId,
  )) {
    if (
      !supportsMissions(s.registry[id]) ||
      !supportsCommand(s.registry[id], CommandKind.MISSION_START)
    )
      return "Every moving robot must support waypoint missions.";
    if (
      c.behaviour === "formation" &&
      ![CommandKind.MISSION_PAUSE, CommandKind.MISSION_RESUME].every((k) =>
        supportsCommand(s.registry[id], k),
      )
    )
      return "Formation requires mission pause and resume on every robot.";
  }
}
/** Static clearance of every route pair; pairs that start closer than `minimum` only need their own start gap. */
export function pairsClear(paths: Point[][], minimum: number) {
  const ok = paths.every((a, i) =>
    paths
      .slice(i + 1)
      .every((b) => routesSeparated([a, b], pairMinimum(a[0], b[0], minimum))),
  );
  if (!ok) throw new Error("Planned separation is below the minimum distance.");
}
export type SwarmPlan = {
  config: SwarmConfig;
  routes: SwarmRoute[];
  ref: LatLon;
  heading: number;
  frame: string;
};
export function planSwarm(
  config: SwarmConfig,
  s = useBackend.getState(),
): SwarmPlan {
  const {
    ids,
    behaviour,
    target: targetLL,
    area,
    shape,
    spacing,
    speed,
    laneSpacing,
    returnHome,
    meetMode,
    waypoints,
    radius,
    leaderId,
    scoutIds,
    leaderMode,
    leaderMission,
    followDistance,
  } = config;
  const c: SwarmConfig = structuredClone({
    ids,
    behaviour,
    target: targetLL,
    area,
    shape,
    spacing,
    speed,
    laneSpacing,
    returnHome,
    meetMode,
    waypoints,
    radius,
    leaderId,
    scoutIds,
    leaderMode,
    leaderMission,
    followDistance,
  });
  const block = swarmBlock(c, s);
  if (block) throw new Error(block);
  const ref = positionOf(c.ids[0], s)!;
  const starts = c.ids.map((id) => toENU(positionOf(id, s)!, ref));
  const center = centroid(starts),
    target = c.target && toENU(c.target, ref);
  if (
    c.ids.some(
      (id) => distance(toENU(positionOf(id, s)!, ref), center) > 500,
    ) ||
    (target && distance(target, center) > 500)
  )
    throw new Error("Keep Swarm plans within 500 m.");
  if (target && !target.every(Number.isFinite))
    throw new Error("Click a valid target on the map.");
  const heading = target ? headingTo(center, target) : 0;
  let paths: Point[][];
  if (c.behaviour === "coverage") {
    const area = c.area.map((p) => toENU(p, ref));
    if (area.some((p) => distance(p, center) > 500))
      throw new Error("Keep Swarm plans within 500 m.");
    const { strips, axis } = splitStrips(area, c.ids.length);
    // Survey in a synthetic metric frame so lanes run along the short axis and
    // adjacent strips have parallel lanes. Only waypoint items go to ground robots.
    const rotate = (p: Point): Point => (axis === 0 ? [p[1], p[0]] : p);
    const routes = strips.map((strip) => {
      const synthetic = strip.map((p) => fromENU(rotate(p), [0, 0]));
      let survey: ReturnType<typeof lawnmower>;
      try {
        survey = lawnmower(synthetic, 0, c.laneSpacing);
      } catch (e) {
        if (/would need/.test(String(e)))
          throw new Error(
            "Too many lane waypoints for one robot. Increase lane spacing or draw a smaller area.",
          );
        throw e;
      }
      return survey
        .filter((p) => p.kind === "waypoint")
        .map((p) => rotate(toENU([p.lat, p.lon], [0, 0])));
    });
    if (
      routes.some((route) =>
        route.slice(1).some((p, i) => !segmentInPolygon(route[i], p, area)),
      )
    )
      throw new Error(
        "Coverage turns leave the polygon. Change the area or lane spacing.",
      );
    const assignment = assignSlots(
      starts,
      routes.map((r) => r[0]),
      1.5,
    );
    paths = starts.map((start, i) => [
      start,
      ...routes[assignment[i]],
      ...(c.returnHome ? [start] : []),
    ]);
    if (!routesSeparated(paths, 1.5))
      throw new Error(
        "Coverage routes are too close or cross. Reposition robots, enlarge the area or change lane spacing.",
      );
  } else if (c.behaviour === "follow") {
    const leader = c.ids.indexOf(c.leaderId),
      follower = 1 - leader;
    const h = s.snapshots[c.leaderId]?.state?.headingDeg;
    if (h === undefined || !Number.isFinite(h))
      throw new Error("Leader heading is invalid.");
    const goal = followGoal(
      starts[leader],
      (h * Math.PI) / 180,
      c.followDistance,
    );
    if (
      distance(starts[leader], starts[follower]) < 2 ||
      distance(goal, starts[leader]) < 2 ||
      distance(starts[follower], starts[leader]) > 500
    )
      throw new Error("Keep the follower at least 2 m from its leader.");
    if (
      distance(starts[follower], goal) > 0.01 &&
      !routesSeparated(
        [
          [starts[follower], goal],
          [starts[leader], starts[leader]],
        ],
        2,
      )
    )
      throw new Error(
        "Follower approach passes too close to the leader. Reposition it behind the leader.",
      );
    paths = starts.map((p, i) => (i === leader ? [p, p] : [p, goal]));
  } else {
    if (!target) throw new Error("Click a target on the map.");
    if (c.behaviour === "formation") {
      if (distance(center, target) < c.spacing)
        throw new Error("Choose a target beyond the formation spacing.");
      const form = formationSlots(
        center,
        heading,
        c.ids.length,
        c.spacing,
        c.shape,
      );
      const slots = formationSlots(
        target,
        heading,
        c.ids.length,
        c.spacing,
        c.shape,
      );
      const assignment = assignSlots(starts, form, c.spacing, slots);
      paths = starts.map((p, i) => [
        p,
        form[assignment[i]],
        slots[assignment[i]],
      ]);
      pairsClear(paths, c.spacing);
    } else {
      // Meet passes each waypoint side by side. At a turn the row lies on the bisector and widens by
      // 1/cos(half turn) (a miter join), so the parallel legs stay exactly `spacing` apart.
      const goals =
        c.meetMode === "surround"
          ? [target]
          : meetWaypoints(c).map((p) => toENU(p, ref));
      if (
        goals.some(
          (g) => !g.every(Number.isFinite) || distance(g, center) > 500,
        )
      )
        throw new Error("Keep Swarm plans within 500 m.");
      const legs = goals.map((g, k) => {
        if (c.meetMode === "surround")
          return surroundSlots(g, c.ids.length, c.radius, c.spacing);
        if (k && distance(goals[k - 1], g) < c.spacing)
          throw new Error("Place waypoints at least the spacing apart.");
        const into = k ? headingTo(goals[k - 1], g) : heading;
        const out = k < goals.length - 1 ? headingTo(g, goals[k + 1]) : into;
        const turn = Math.atan2(Math.sin(out - into), Math.cos(out - into));
        if (Math.abs(turn) > (2 * Math.PI) / 3)
          throw new Error("A turn between waypoints is sharper than 120°.");
        return formationSlots(
          g,
          into + turn / 2,
          c.ids.length,
          // Rows before the goal get 0.5 m extra, so legs from arbitrary starts widen rather than pinch.
          (c.spacing + (k < goals.length - 1 ? 0.5 : 0)) / Math.cos(turn / 2),
          "line",
        );
      });
      const assignment = assignSlots(starts, legs[0], c.spacing);
      paths = starts.map((p, i) => [p, ...legs.map((l) => l[assignment[i]])]);
      pairsClear(paths, c.spacing);
    }
  }
  return {
    config: c,
    ref,
    heading,
    frame: frameSignature(c.ids, s),
    routes: paths.map((path, i) => ({
      id: c.ids[i],
      home: fromENU(path[0], ref),
      path: path.map((p) => fromENU(p, ref)),
      distanceM: routeLength(path),
      ...(c.behaviour === "coverage" && {
        lanes: (path.length - 1 - (c.returnHome ? 1 : 0)) / 2,
      }),
    })),
  };
}
