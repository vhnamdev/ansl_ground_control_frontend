// Team actions: leases, STOP, and executing a proposal through existing RPCs.
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import {
  MissionPlanSchema,
  UploadStatus,
} from "@/gen/orgcs/api/v1/mission_service_pb";
import { AltitudeReference, VehicleType } from "@/gen/orgcs/urp/v1/common_pb";
import { CommandKind, MissionItemKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import type { InterpretResponse } from "@/gen/orgcs/api/v1/team_service_pb";
import { lawnmower, type SurveyItem } from "@/lib/team-survey";
import { routeOf } from "./team-route";
import { nextPinId } from "@/lib/team-explain";
import { teamRobotIds, useTeam, type Proposal } from "@/lib/team-store";
import { newRequestId, useBackend } from "./store";
import {
  fleetLease,
  releaseFleetLease,
  retainFleetLease,
} from "./fleet-mission-session";
import { missionStartBlock } from "./mission-readiness";
import {
  commandAllowedInMode,
  commandKinds,
  supportsCommand,
} from "@/lib/robot-contract";
import { webSelectableModes } from "@/lib/manual-authority";
import { parseFrameStatus } from "@/lib/frame-alignment";
import {
  autoExploreBlock,
  cancelAutoExplore,
  isExploreCommand,
  startAutoExplore,
} from "./auto-explore";

export const SURVEY_ALT_M = 30;
export const SURVEY_SPACING_M = 20;
// Robots in a shared SLAM frame are indoors: rows 1.5 m apart (LiDAR + CA see well beyond that).
export const INDOOR_SURVEY_SPACING_M = 1.5;
// UAV sees ~30 m around it from 30 m up: 50 m rows leave no gap and halve the flight.
export const SCOUT_SPACING_M = 50;

const kindOf = {
  takeoff: MissionItemKind.TAKEOFF,
  waypoint: MissionItemKind.WAYPOINT,
  return_home: MissionItemKind.RETURN_HOME,
  loiter: MissionItemKind.LOITER,
} as const;

const vehicleName: Record<number, string> = {
  1: "ugv",
  2: "usv",
  3: "uav",
  4: "quadruped",
};

/** Team members as the coordinator wants them (also the server's session roster). */
export function teamMembers() {
  const { registry } = useBackend.getState();
  return Object.entries(useTeam.getState().roles).map(([robotId, role]) => ({
    robotId,
    role,
    vehicleType: vehicleName[registry[robotId]?.vehicleType ?? 0] ?? "",
  }));
}

const detectionList = () =>
  useTeam
    .getState()
    .detections.map((d) => ({ ...d, confidence: d.confidence ?? 0 }));
const areaList = () =>
  useTeam.getState().area.map(([lat, lon]) => ({ lat, lon }));
const SENDABLE = ["hold", "return_home", "scout_area", "survey_area", "go_to"];
let cardSeq = 0;

function robotLatLon(id: string): [number, number] | undefined {
  const p = useBackend.getState().snapshots[id]?.state?.position;
  return p ? [p.latitudeDeg, p.longitudeDeg] : undefined;
}

/** Interpret text in the current session. */
export async function interpretText(text: string) {
  const t = useTeam.getState();
  // Ground exploration uses independent local maps; UAV exploration stays with the coordinator.
  if (isExploreCommand(text) && teamRobotIds().every((id) => !isUav(id))) {
    const block = autoExploreBlock();
    t.patch({
      reply:
        block ??
        "Auto explore started: each robot explores its own start sector, then returns home.",
    });
    if (!block)
      void startAutoExplore().catch((e) => t.patch({ reply: String(e) }));
    return;
  }
  const res = await api().team.interpret({
    text,
    lang: "auto",
    sessionId: t.sessionId,
    team: teamMembers(),
    detections: detectionList(),
    area: areaList(),
    pending: t.proposals.some((p) => p.state === "pending"),
  });
  await applyResult(res, text, true);
}

let catalogLoad: { sessionId: string; done: Promise<void> } | undefined;

/** Fetches the skills/tools catalog once per session (concurrent callers share one request). */
export function loadCatalog(lang: string) {
  const { sessionId } = useTeam.getState();
  if (!sessionId) return Promise.resolve();
  if (catalogLoad?.sessionId === sessionId) return catalogLoad.done;
  const done = api()
    .team.getCatalog({ lang })
    .then((r) =>
      useTeam
        .getState()
        .patch({ catalog: { sessionId, tools: r.tools, skills: r.skills } }),
    )
    .catch((e) => {
      catalogLoad = undefined; // allow a retry on the next answer
      throw e;
    });
  catalogLoad = { sessionId, done };
  return done;
}

/** Known mode: a map click drops a target pin; once started the planner hears about it. */
export async function addPin(lat: number, lon: number) {
  const t = useTeam.getState();
  const id = nextPinId(t.detections);
  t.patch({
    detections: [...t.detections, { id, lat, lon, label: "person" }],
  });
  if (!t.started || !t.sessionId) return;
  const scout = Object.entries(t.roles).find(([, r]) => r === "scout")?.[0];
  const res = await api().team.postEvent({
    sessionId: t.sessionId,
    robotId: scout ?? teamRobotIds()[0] ?? "",
    code: "detection.found",
    attributes: {
      target_id: id,
      lat: String(lat),
      lon: String(lon),
      label: "person",
    },
    detections: detectionList(),
    area: areaList(),
  });
  if (res.result) await applyResult(res.result, "detection.found");
}

/** Shows a coordinator answer: reply, plan, trace and new proposal cards. STOP runs at once. */
export async function applyResult(
  res: InterpretResponse,
  input = "",
  typed = false,
) {
  const t = useTeam.getState();
  // Local exploration owns its routes and explanation while its two loops are active.
  // An event response already in flight must not replace them or dispatch a shared plan.
  if (!typed && t.explore?.running) return;
  const fresh = res.proposals
    .filter(
      (k) =>
        !t.proposals.some(
          (p) =>
            p.state === "pending" &&
            p.tool === k.tool &&
            p.robotId === k.robotId &&
            JSON.stringify(p.args) === JSON.stringify(k.args ?? {}),
        ),
    )
    .map((k) => ({
      id: `${Date.now()}-${cardSeq++}-${k.id}`,
      tool: k.tool,
      robotId: k.robotId,
      args: (k.args ?? {}) as Record<string, unknown>,
      text: `${k.tool} → ${k.robotId || "team"}`,
      reason: k.reason,
      pid: k.id,
      route: (() => {
        const r = routeOf((k.args ?? {}) as Record<string, unknown>);
        const at = robotLatLon(k.robotId);
        return r.length && at ? [at, ...r] : r;
      })(),
      sendable: SENDABLE.includes(k.tool),
      state: "pending" as const,
    }));
  t.patch({
    // An event answer may carry no reply: keep what the user last read.
    reply: res.reply || t.reply,
    goal: res.goal?.name ?? t.goal,
    // Map ticks answer with nothing: keep the last explanation.
    explain:
      res.nlu || res.steps.length
        ? {
            seq: (t.explain?.seq ?? 0) + 1,
            input,
            lang: res.lang,
            nlu: res.nlu,
            steps: res.steps,
            goal: res.goal ?? t.explain?.goal,
          }
        : t.explain,
    plan: res.plan?.tree ?? t.plan,
    trace: [...t.trace, ...res.trace].slice(-50),
    map: res.teamMap?.rows ? res.teamMap : t.map,
    // Withdrawn proposals disappear unless the operator already sent them.
    proposals: [
      ...t.proposals.filter(
        (p) =>
          !(p.state === "pending" && p.pid && res.superseded.includes(p.pid)),
      ),
      ...fresh,
    ],
  });
  if (res.outcome === "stop" || res.proposals.some((k) => k.tool === "stop")) {
    await stopTeam();
    return;
  }
  // The coordinator dispatches what robot events trigger (UAV found someone, a route
  // got blocked); typed commands still wait for Send. Real robots always wait.
  if (input && !typed && useTeam.getState().autoDispatch)
    for (const p of fresh)
      if (p.sendable && isSimulated(p.robotId)) void dispatch(p.id);
}

const isUav = (id: string) =>
  useBackend.getState().registry[id]?.vehicleType === VehicleType.UAV;

const isSimulated = (id: string) =>
  !!useBackend.getState().registry[id]?.identity?.simulated;

/** Sends one card and tracks its state on the card. */
export async function dispatch(id: string) {
  const set = (change: Partial<Proposal>) =>
    useTeam.getState().patch({
      proposals: useTeam
        .getState()
        .proposals.map((p) => (p.id === id ? { ...p, ...change } : p)),
    });
  const p = useTeam.getState().proposals.find((q) => q.id === id);
  if (!p || p.state !== "pending") return;
  set({ state: "sending", message: "" });
  try {
    await sendProposal(p);
    set({ state: "done" });
  } catch (e) {
    set({
      state: "error",
      message: e instanceof Error ? e.message : String(e),
    });
  }
}

function api() {
  const a = useBackend.getState().api;
  if (!a) throw new Error("Backend is not connected.");
  return a;
}

/** All-or-nothing: on the first failure release what was acquired and stop. */
export async function startTeam() {
  const ids = teamRobotIds();
  if (!ids.length) throw new Error("Pick at least one robot.");
  const got: string[] = [];
  for (const id of ids) {
    try {
      await retainFleetLease(id);
      got.push(id);
    } catch (e) {
      await Promise.all(got.map(releaseFleetLease));
      const name = useBackend.getState().registry[id]?.displayName || id;
      throw new Error(
        `Could not take control of ${name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  let sessionId = "";
  try {
    sessionId = (
      await api().team.startSession({
        team: teamMembers(),
        area: areaList(),
        mode: useTeam.getState().mode,
        exploreRadiusM: useTeam.getState().exploreRadiusM,
      })
    ).sessionId;
  } catch (e) {
    await Promise.all(got.map(releaseFleetLease));
    throw e;
  }
  useTeam.getState().patch({
    started: true,
    sessionId,
    // Known position: pins placed before Start stay. Explore starts from nothing:
    // targets only appear once a robot reports them.
    detections:
      useTeam.getState().mode === "known"
        ? useTeam.getState().detections.filter((d) => d.id.startsWith("pin-"))
        : [],
    proposals: [],
    explain: undefined,
    catalog: undefined,
    reply: "",
    goal: "",
    plan: [],
    trace: [],
    map: undefined,
  });
}

export async function endTeam() {
  if (useTeam.getState().explore?.running) await stopTeam();
  await Promise.all(teamRobotIds().map(releaseFleetLease));
  useTeam.getState().patch({
    started: false,
    sessionId: "",
    proposals: [],
    plan: [],
    trace: [],
  });
}

/** stop_motion to every given robot (default: the team). No lease, no confirmation. */
export async function stopTeam(ids = teamRobotIds()) {
  cancelAutoExplore();
  await sendStop(ids);
}

/** STOP without a lease or capability/mode check (the server and edge always accept it). */
export async function sendStop(ids: string[]) {
  const a = api();
  const results = await Promise.allSettled(
    ids.map((robotId) =>
      a.control.issueCommand({
        robotId,
        requestId: newRequestId(),
        leaseId: "",
        confirmed: false,
        command: { case: "stopMotion", value: {} },
      }),
    ),
  );
  const failed = ids.filter((_, i) => results[i].status === "rejected");
  if (failed.length) throw new Error(`STOP failed for ${failed.join(", ")}`);
}

export async function issue(
  robotId: string,
  command: Parameters<
    ReturnType<typeof api>["control"]["issueCommand"]
  >[0]["command"],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const leaseId = fleetLease(robotId)?.leaseId;
  if (!leaseId)
    throw new Error(`Control of ${robotId} was lost: restart the team.`);
  const state = useBackend.getState();
  if (
    !command?.case ||
    !commandAllowedInMode(
      state.registry[robotId],
      commandKindOf(command.case),
      state.snapshots[robotId]?.state?.mode?.mode ?? "",
    )
  )
    throw new Error("Robot capabilities or control authority changed.");
  const r = await api().control.issueCommand(
    {
      robotId,
      leaseId,
      requestId: newRequestId(),
      confirmed: true,
      command,
    },
    { signal },
  );
  signal?.throwIfAborted();
  const st = r.command?.status ?? CommandStatus.UNSPECIFIED;
  if (st !== CommandStatus.APPLIED && st !== CommandStatus.ACCEPTED)
    throw new Error(
      `${CommandStatus[st]}${r.command?.message ? `: ${r.command.message}` : ""}`,
    );
}

const commandKindOf = (c: string) => commandKinds[c] ?? CommandKind.UNSPECIFIED;

function isAligned(robotId: string) {
  return (
    parseFrameStatus(useBackend.getState().health[robotId]?.health).state ===
    "aligned"
  );
}

/** Uploads, arms if needed and starts the route; returns the mission id. */
export async function runMission(
  robotId: string,
  name: string,
  items: SurveyItem[],
  speedMps = 0,
  options: { signal?: AbortSignal; acceptanceRadiusM?: number } = {},
) {
  const { signal } = options;
  const check = () => signal?.throwIfAborted();
  check();
  const a = api();
  const raw = useBackend.getState().registry[robotId];
  const uav = raw?.vehicleType === VehicleType.UAV;
  const aligned = isAligned(robotId);
  const plan = create(MissionPlanSchema, {
    name,
    robotId,
    vehicleType: raw?.vehicleType,
    // UAV at the coordinator's planning speed; others 0 = the server's per-vehicle default
    // (UGV 1 m/s, quadruped 0.6 m/s): a fixed 1.2 m/s is above the quadruped's 1 m/s limit.
    defaults: {
      speedMps: speedMps || (uav ? 5 : 0),
      // Short lab hops and the 0.4 m home tolerance need a tighter acceptance radius.
      acceptanceRadiusM:
        options.acceptanceRadiusM ?? (!uav && aligned ? 0.5 : 2),
    },
    items: items
      .filter(
        (i) =>
          i.kind !== "takeoff" ||
          raw?.capabilities?.missions?.itemKinds.includes(
            MissionItemKind.TAKEOFF,
          ),
      )
      .map((i) => ({
        kind: kindOf[i.kind as keyof typeof kindOf] ?? MissionItemKind.WAYPOINT,
        ...(i.kind === "return_home"
          ? {}
          : {
              position: {
                latitudeDeg: i.lat,
                longitudeDeg: i.lon,
                altitudeM: uav ? i.altM : 0,
                altitudeReference: uav
                  ? AltitudeReference.REL_HOME
                  : AltitudeReference.UNSPECIFIED,
              },
            }),
        ...(i.kind === "loiter" ? { holdS: 30 } : {}),
      })),
  });
  const created = await a.mission.createMission({ plan }, { signal });
  check();
  const m = created.mission;
  if (!m) throw new Error("The server did not save the route.");
  if (m.lastValidation && !m.lastValidation.valid)
    throw new Error(
      m.lastValidation.issues[0]?.message ?? "The route has problems.",
    );
  const pub = await a.mission.publishMission(
    {
      missionId: m.missionId,
      expectedRevision: m.revision,
    },
    { signal },
  );
  check();
  const v = pub.version;
  if (!v) throw new Error("The server did not publish the route.");
  const up = (
    await a.mission.uploadMission(
      {
        missionId: v.missionId,
        version: v.version,
        robotId,
        requestId: newRequestId(),
      },
      { signal },
    )
  ).upload;
  check();
  if (up?.status !== UploadStatus.ACKNOWLEDGED)
    throw new Error(
      `The robot did not accept the route${up?.reason ? `: ${up.reason}` : "."}`,
    );
  const block = missionStartBlock(useBackend.getState(), robotId, up);
  if (block) throw new Error(block);
  const live = () => useBackend.getState().snapshots[robotId]?.state?.mode;
  const waitFor = async (ok: () => boolean, what: string) => {
    for (let i = 0; i < 30; i++) {
      check();
      if (ok()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(what);
  };
  if (!live()?.armed) {
    if (!supportsCommand(raw, CommandKind.ARM))
      throw new Error("Arm the robot with the RC transmitter first.");
    if (webSelectableModes(raw)) {
      // Already in PX4 MANUAL (e.g. left there disarmed, or the edge restarted), the edge skips
      // its manual preparation and PX4 refuses to arm (TEMPORARILY_REJECTED, failsafe latched):
      // HOLD first, so selecting MANUAL below runs the full preparation.
      if (live()?.mode === "MANUAL") {
        await issue(robotId, { case: "setMode", value: { mode: "HOLD" } }, signal);
        await waitFor(
          () => live()?.mode === "HOLD",
          "PX4 did not leave MANUAL before arming.",
        );
      }
      await issue(
        robotId,
        {
          case: "setOperatingMode",
          value: { mode: OperatingMode.MANUAL },
        },
        signal,
      );
      await waitFor(
        () => live()?.mode === "MANUAL",
        "PX4 did not enter MANUAL for arming.",
      );
      // Let the web manual input reach PX4 before the arming checks run.
      await new Promise((r) => setTimeout(r, 1000));
    }
    check();
    try {
      try {
        await issue(robotId, { case: "arm", value: {} }, signal);
      } catch (e) {
        // PX4 answers TEMPORARILY_REJECTED while a check is still settling: one retry.
        if (!String(e).includes("TEMPORARILY_REJECTED")) throw e;
        await new Promise((r) => setTimeout(r, 1500));
        check();
        await issue(robotId, { case: "arm", value: {} }, signal);
      }
    } catch (e) {
      // Never leave it disarmed in MANUAL without RC (failsafe latches, next arm fails too).
      if (webSelectableModes(raw))
        await issue(robotId, { case: "setMode", value: { mode: "HOLD" } }).catch(() => undefined);
      throw e;
    }
    await waitFor(() => !!live()?.armed, "The robot did not report armed.");
  }
  check();
  if (live()?.operatingMode !== OperatingMode.MISSION)
    await issue(
      robotId,
      {
        case: "setOperatingMode",
        value: { mode: OperatingMode.MISSION },
      },
      signal,
    );
  check();
  await issue(
    robotId,
    {
      case: "missionStart",
      value: {
        missionId: up.missionId,
        version: up.version,
        checksum: up.checksum,
      },
    },
    signal,
  );
  check();
  return up.missionId;
}

const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : NaN;

/** Executes one proposal with existing RPCs. Throws with a readable reason. */
export async function sendProposal(p: Proposal) {
  const team = useTeam.getState();
  const ids = p.robotId === "all" || !p.robotId ? teamRobotIds() : [p.robotId];
  if (ids.some((id) => !(id in team.roles)))
    throw new Error("That robot is not in the team.");
  switch (p.tool) {
    case "hold":
      for (const id of ids) await issue(id, { case: "hold", value: {} });
      return;
    case "return_home":
      for (const id of ids) await issue(id, { case: "returnHome", value: {} });
      return;
    case "scout_area": {
      const area =
        Array.isArray(p.args.area) && p.args.area.length >= 3
          ? (p.args.area as [number, number][])
          : team.area;
      const alt =
        num(p.args.altitude_m) > 0 ? num(p.args.altitude_m) : SURVEY_ALT_M;
      const items = lawnmower(area, alt, SCOUT_SPACING_M);
      await runMission(ids[0], "Team survey", items);
      return;
    }
    case "survey_area": {
      // Ground lawnmower: waypoints only (no takeoff, altitude or return item).
      const pts = Array.isArray(p.args.area)
        ? (p.args.area as unknown[]).map((v) =>
            Array.isArray(v)
              ? [num(v[0]), num(v[1])]
              : [
                  num((v as { lat?: unknown })?.lat),
                  num((v as { lon?: unknown })?.lon),
                ],
          )
        : [];
      const area =
        pts.length >= 3 && pts.every((q) => q.every(Number.isFinite))
          ? (pts as [number, number][])
          : team.area;
      const spacing = isAligned(ids[0])
        ? INDOOR_SURVEY_SPACING_M
        : SURVEY_SPACING_M;
      const items = lawnmower(area, 0, spacing).filter(
        (i) => i.kind === "waypoint",
      );
      await runMission(ids[0], "Team ground survey", items);
      return;
    }
    case "go_to": {
      // target is "detection:<id>" or "point:<lat>,<lon>" (coordinator v2).
      const target = String(p.args.target ?? "");
      const sep = target.indexOf(":");
      const kind = target.slice(0, sep);
      const val = target.slice(sep + 1);
      const det = team.detections.find(
        (d) =>
          d.id ===
          (kind === "detection"
            ? val
            : (p.args.target_id ?? p.args.detection_id)),
      );
      const [plat, plon] =
        kind === "point" ? val.split(",").map(Number) : [NaN, NaN];
      const lat = num(p.args.lat ?? det?.lat ?? plat);
      const lon = num(p.args.lon ?? det?.lon ?? plon);
      if (Number.isNaN(lat) || Number.isNaN(lon))
        throw new Error("The target position is unknown.");
      const route = routeOf(p.args);
      const ground =
        useBackend.getState().registry[ids[0]]?.vehicleType !== VehicleType.UAV;
      if (ground && route.length) {
        // The map agent's A* route: drive its waypoints, not the straight line.
        await runMission(
          ids[0],
          "Team route",
          route.map(([la, lo]) => ({
            kind: "waypoint",
            lat: la,
            lon: lo,
            altM: 0,
          })),
        );
        return;
      }
      const alt = SURVEY_ALT_M;
      await runMission(ids[0], "Team go to", [
        { kind: "takeoff", lat, lon, altM: alt },
        { kind: "waypoint", lat, lon, altM: alt },
        { kind: "loiter", lat, lon, altM: alt },
      ]);
      return;
    }
    default:
      throw new Error(`Unsupported task: ${p.tool}`);
  }
}

const FORWARDED = [
  "detection.found",
  "obstacle.found",
  "mission.completed",
  "mission.failed",
];

/**
 * One poll of robot events. A new "detection.found" (attributes lat, lon, label,
 * target_id) becomes a map detection; it and mission completed/failed events
 * go to the planner, whose proposals are shown as cards.
 */
export async function pollDetections(since: Date, seen: Set<string>) {
  if (useTeam.getState().explore?.running) return;
  const a = api();
  for (const robotId of teamRobotIds()) {
    const r = await a.audit
      .listRobotEvents({
        robotId,
        pageSize: 50,
        since: timestampFromDate(since),
      })
      .catch(() => undefined);
    if (useTeam.getState().explore?.running) return;
    for (const { event } of r?.events ?? []) {
      if (!event || !FORWARDED.includes(event.code) || seen.has(event.eventId))
        continue;
      seen.add(event.eventId);
      const at = event.attributes;
      if (event.code === "detection.found") {
        const lat = Number(at.lat);
        const lon = Number(at.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const id = at.target_id || event.eventId;
        const t = useTeam.getState();
        if (t.detections.some((d) => d.id === id)) continue;
        const confidence = Number(at.confidence);
        t.patch({
          detections: [
            ...t.detections,
            {
              id,
              lat,
              lon,
              label: at.label || "target",
              ...(Number.isFinite(confidence) ? { confidence } : {}),
            },
          ],
        });
      }
      const { sessionId, started } = useTeam.getState();
      if (!started || !sessionId) continue;
      try {
        const res = await a.team.postEvent({
          sessionId,
          robotId,
          code: event.code,
          attributes: at,
          detections: detectionList(),
          area: areaList(),
        });
        if (res.result) await applyResult(res.result, event.code);
      } catch {
        // The next event retries the planner; the marker is already shown.
      }
    }
  }
  // Map tick: the coordinator reads the UAV positions from the server state and grows the map.
  if (useTeam.getState().explore?.running) return;
  const { sessionId, started } = useTeam.getState();
  if (!started || !sessionId) return;
  const res = await a.team
    .postEvent({
      sessionId,
      robotId: "",
      code: "map.tick",
      attributes: {},
      detections: detectionList(),
      area: areaList(),
    })
    .catch(() => undefined);
  if (res?.result) await applyResult(res.result, "map.tick");
}
