"use client";
// Backend state (zustand): session, registry, live snapshots, lease, trails,
// plus permission helpers.
import { useMemo } from "react";
import { create } from "zustand";
import {
  type Robot as ApiRobot,
  AccessLevel,
  Connectivity,
} from "@/gen/orgcs/api/v1/fleet_service_pb";
import type { Principal } from "@/gen/orgcs/api/v1/identity_service_pb";
import {
  type StateSnapshot,
  type HealthSnapshot,
  type HistorySample,
  Freshness,
} from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { type Alert, AlertState } from "@/gen/orgcs/api/v1/audit_service_pb";
import type {
  CommandRecord,
  Lease,
} from "@/gen/orgcs/api/v1/control_service_pb";
import { DataQuality } from "@/gen/orgcs/urp/v1/common_pb";
import { createApi, type BackendApi, apiError } from "./api";
import { useGcs } from "../store";
import { dropTeamRoutes } from "../team-store";
import type { Robot } from "../fleet";
import { telemetryNumber, hasKnownQuality } from "../telemetry-values";
import { supportsMissions } from "../robot-contract";
import { clone } from "@bufbuild/protobuf";
import {
  RobotConfigurationSchema,
  type RobotConfiguration,
} from "@/gen/orgcs/api/v1/configuration_pb";
import { robotColor } from "../robot-colors";
import type { Tf } from "../merged-map";
import type {
  MissionRecord,
  MissionUpload,
  MissionVersion,
  ValidationIssue,
} from "@/gen/orgcs/api/v1/mission_service_pb";
import type { MissionItemKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
export const defaultApiUrl =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";
import type { ManualSource } from "../manual-input";
export type BackendState = {
  manualSource: ManualSource;
  manualReversing: boolean;
  mode: "mock" | "backend";
  api: BackendApi | null;
  principal: Principal | null;
  apiUrl: string;
  auth: "dev" | "oidc";
  robots: Robot[];
  registry: Record<string, ApiRobot>;
  snapshots: Record<string, StateSnapshot>;
  arrivals: Record<string, number>;
  health: Record<string, HealthSnapshot>;
  alerts: Record<string, Alert>;
  commands: CommandRecord[];
  lease: Lease | undefined;
  /** Leases retained by a fleet mission, independent of the selected robot. */
  fleetLeases: Record<string, Lease>;
  /** Uploads started by the current fleet session. */
  fleetMissions: Record<
    string,
    {
      missionId: string;
      version: number;
      checksum: string;
      name: string;
      stopping?: boolean;
    }
  >;
  connected: Record<string, boolean>;
  error: string;
  validationIssues: ValidationIssue[];
  /** Position trail of every robot: live samples (+ server history for the selected one). */
  trail: Record<string, [number, number][]>;
  /** First valid fix of the session per robot ("H" on the map). */
  home: Record<string, [number, number]>;
  /** Published mission versions robots report running, by "missionId@version". */
  missionPlans: Record<string, MissionVersion>;
  /** Per robot: the run ("missionId@version") the operator stopped; its waypoints stay off the map. */
  dismissedRuns: Record<string, string>;
  /** Per robot: the run the Missions draft was uploaded as; the draft is cleared when that run ends. */
  sentDrafts: Record<string, { key: string; live: boolean }>;
  /** Mission editor workflow state, isolated by robot across selection changes. */
  missionEditors: Record<
    string,
    {
      mission?: MissionRecord;
      version?: MissionVersion;
      upload?: MissionUpload;
      saved: string;
      altitude: number;
      kinds: Record<string, MissionItemKind>;
      returnHome: boolean;
    }
  >;
  /** Telemetry history of the selected robot (GetStateHistory, 1 Hz). */
  history: Record<string, HistorySample[]>;
  /** Set when the access token expired or was revoked. */
  sessionExpired: boolean;
  gcsConfigurations: Record<string, RobotConfiguration>;
  /** Accepted merged-map alignment (second robot's map frame in the first's), by pairKey. Session only. */
  mergedAlignments: Record<string, Tf>;
};
export const useBackend = create<BackendState>(() => ({
  manualSource: "none",
  manualReversing: false,
  mode: "mock",
  api: null,
  principal: null,
  apiUrl: defaultApiUrl,
  auth: "dev",
  robots: [],
  registry: {},
  snapshots: {},
  arrivals: {},
  health: {},
  alerts: {},
  commands: [],
  lease: undefined,
  fleetLeases: {},
  fleetMissions: {},
  connected: {},
  error: "",
  validationIssues: [],
  trail: {},
  home: {},
  missionPlans: {},
  dismissedRuns: {},
  sentDrafts: {},
  missionEditors: {},
  history: {},
  sessionExpired: false,
  gcsConfigurations: {},
  mergedAlignments: {},
}));
export const runKey = (m?: { missionId: string; version: number }) =>
  m?.missionId ? `${m.missionId}@${m.version}` : "";
/** Operator STOP: the robots' current runs leave the map (the driven trail stays). */
export function dismissRuns(ids: string[]) {
  useBackend.setState((s) => {
    const dismissedRuns = { ...s.dismissedRuns };
    for (const id of ids) {
      const key = runKey(s.snapshots[id]?.state?.mission);
      if (key) dismissedRuns[id] = key;
    }
    return { dismissedRuns };
  });
  clearEndedDrafts();
}
/** An uploaded Missions draft whose run finished or was stopped is cleared; unsent drafts stay.
 *  Only once the robot has reported that run live (UPLOADED/ACTIVE/PAUSED): an older snapshot of a
 *  same-version run (stale COMPLETED) must not wipe a fresh upload. */
export function clearEndedDrafts() {
  const b = useBackend.getState();
  const ended = Object.entries(b.sentDrafts).filter(([id, { key, live }]) => {
    const m = b.snapshots[id]?.state?.mission;
    return (
      live &&
      (b.dismissedRuns[id] === key ||
        (runKey(m) === key &&
          (m!.state === MissionRunState.COMPLETED ||
            m!.state === MissionRunState.ABORTED)))
    );
  });
  if (!ended.length) return;
  const sentDrafts = { ...b.sentDrafts };
  const missionEditors = { ...b.missionEditors };
  const gcs = useGcs.getState();
  const missionDrafts = { ...gcs.missionDrafts };
  for (const [id] of ended) {
    delete sentDrafts[id];
    delete missionEditors[id];
    delete missionDrafts[id];
  }
  useBackend.setState({ sentDrafts, missionEditors });
  useGcs.setState({ missionDrafts });
  if (ended.some(([id]) => id === gcs.selectedId)) {
    useGcs.setState({ missionState: "draft" });
    gcs.setWaypoints([]);
    gcs.setMissionName("");
  }
}
/** Positions kept per robot (all robots are drawn). */
const TRAIL_MAX = 600;
/** Backend robots minus simulated ones unless the viewer shows them. */
export function useBackendFleet() {
  const real = useBackend((s) => s.robots);
  const showSim = useGcs((s) => s.showSimulated);
  // Memoised: callers use the array as an effect dependency.
  return useMemo(
    () => (showSim ? real : real.filter((r) => !r.simulated)),
    [real, showSim],
  );
}
export function useFleet() {
  const mock = useGcs((s) => s.robots);
  const mode = useBackend((s) => s.mode);
  const visible = useBackendFleet();
  return mode === "mock" ? mock : visible;
}
/** Alerts, without those of hidden simulated robots. */
export function useVisibleAlerts() {
  const alerts = useBackend((s) => s.alerts);
  const real = useBackend((s) => s.robots);
  const showSim = useGcs((s) => s.showSimulated);
  return useMemo(() => {
    const hidden = new Set(
      showSim ? [] : real.filter((r) => r.simulated).map((r) => r.id),
    );
    return Object.values(alerts).filter((a) => !hidden.has(a.robotId));
  }, [alerts, real, showSim]);
}

/** Registry entries to offer in pickers, without simulated robots unless shown. */
export function visibleRegistry(registry: Record<string, ApiRobot>) {
  const showSim = useGcs.getState().showSimulated;
  return Object.values(registry).filter(
    (r) => showSim || !r.identity?.simulated,
  );
}
/** A client request id for one user action: reuse it when the same action is retried. */
export function newRequestId() {
  return crypto.randomUUID();
}
export function usePermission(permission: string) {
  const mode = useBackend((s) => s.mode);
  const principal = useBackend((s) => s.principal);
  return mode === "mock" || !!principal?.permissions.includes(permission);
}
/** Owner or DRIVE share, and a member. The server decides; this only shapes the UI. */
export function canDriveRobot(raw: ApiRobot, principal: Principal | null) {
  if (!principal?.roles.includes("member")) return false;
  return (
    raw.ownerSubject === principal.subject ||
    raw.grants.some(
      (g) => g.subject === principal.subject && g.level === AccessLevel.DRIVE,
    )
  );
}
export function projectRobot(
  raw: ApiRobot,
  snapshot?: StateSnapshot,
  principal: Principal | null = useBackend.getState().principal,
  order?: readonly string[],
): Robot {
  const s = snapshot?.state;
  const known = hasKnownQuality(s?.quality);
  const type =
    raw.vehicleType === 2
      ? "USV"
      : raw.vehicleType === 3
        ? "UAV"
        : raw.vehicleType === 4
          ? "QUADRUPED"
          : "UGV";
  return {
    enabled: raw.enabled,
    owner: raw.ownerUsername,
    owned: !!principal && raw.ownerSubject === principal.subject,
    canDrive: canDriveRobot(raw, principal),
    operatingMode:
      (["UNKNOWN", "IDLE", "MANUAL", "MISSION", "AI"] as const)[
        s?.mode?.operatingMode ?? 0
      ] ?? "UNKNOWN",
    rcStale: !!s?.mode?.rc?.stale,
    id: raw.robotId,
    name: raw.displayName || raw.robotId,
    type,
    model: raw.model,
    adapter: raw.identity?.adapterName || "—",
    status:
      raw.connectivity === Connectivity.ONLINE
        ? "online"
        : raw.connectivity === Connectivity.STALE
          ? "stale"
          : "offline",
    battery: s?.battery?.percent ?? 0,
    batteryAvailable:
      known &&
      s?.battery?.availability === 1 &&
      Number.isFinite(s.battery.percent) &&
      s.battery.percent >= 0 &&
      s.battery.percent <= 100,
    mode: s?.mode?.mode || "—",
    position: [s?.position?.longitudeDeg ?? 0, s?.position?.latitudeDeg ?? 0],
    positionValid:
      known &&
      !!s?.positionValid &&
      !!s.position &&
      Number.isFinite(s.position.latitudeDeg) &&
      Number.isFinite(s.position.longitudeDeg) &&
      Math.abs(s.position.latitudeDeg) <= 90 &&
      Math.abs(s.position.longitudeDeg) <= 180,
    simulated:
      !!raw.identity?.simulated || s?.quality === DataQuality.SIMULATED,
    freshness: snapshot ? Freshness[snapshot.freshness] : "OFFLINE",
    ageMs: snapshot ? Number(snapshot.ageMs) : undefined,
    speed: telemetryNumber(s?.groundSpeedMps, s?.quality),
    heading: telemetryNumber(s?.headingDeg, s?.quality) ?? 0,
    headingKnown: telemetryNumber(s?.headingDeg, s?.quality) !== undefined,
    camera: !!raw.capabilities?.cameras.length,
    mission: supportsMissions(raw),
    lastSeen: snapshot ? `${snapshot.ageMs} ms` : "Not connected",
    color: robotColor(raw.robotId, order),
  };
}
// Last projection per robot: unchanged inputs keep the same Robot object so selectors bail out.
const projections = new Map<
  string,
  {
    raw: ApiRobot;
    snapshot?: StateSnapshot;
    principal: Principal | null;
    robot: Robot;
  }
>();
export function rebuild() {
  const s = useBackend.getState();
  const order = Object.keys(s.registry);
  const robots = Object.values(s.registry).map((r) => {
    const snapshot = s.snapshots[r.robotId];
    const hit = projections.get(r.robotId);
    if (
      hit &&
      hit.raw === r &&
      hit.snapshot === snapshot &&
      hit.principal === s.principal &&
      hit.robot.color === robotColor(r.robotId, order)
    )
      return hit.robot;
    const robot = projectRobot(r, snapshot, s.principal, order);
    projections.set(r.robotId, {
      raw: r,
      snapshot,
      principal: s.principal,
      robot,
    });
    return robot;
  });
  if (
    robots.length === s.robots.length &&
    robots.every((r, i) => r === s.robots[i])
  )
    return;
  useBackend.setState({ robots });
}
/** Ages snapshots by receipt time; writes state (and re-projects) only if a freshness value changed. */
export function ageSnapshots(now: number) {
  const { snapshots, arrivals } = useBackend.getState();
  let next: typeof snapshots | undefined;
  for (const [id, snapshot] of Object.entries(snapshots)) {
    const age =
      Number(snapshot.ageMs) + Math.max(0, now - (arrivals[id] ?? now));
    const freshness =
      age >= 10000
        ? Freshness.OFFLINE
        : age >= 2000 && snapshot.freshness === Freshness.FRESH
          ? Freshness.STALE
          : snapshot.freshness;
    if (freshness === snapshot.freshness) continue;
    next ??= { ...snapshots };
    next[id] = { ...snapshot, freshness };
  }
  if (!next) return;
  useBackend.setState({ snapshots: next });
  rebuild();
}
export function putRobot(robot: ApiRobot) {
  useBackend.setState((s) => ({
    registry: { ...s.registry, [robot.robotId]: robot },
  }));
  rebuild();
}
export function putSnapshot(snapshot: StateSnapshot) {
  const previousMission =
    useBackend.getState().snapshots[snapshot.robotId]?.state?.mission;
  const previous =
    useBackend.getState().snapshots[snapshot.robotId]?.state?.header;
  const next = snapshot.state?.header;
  if (
    previous &&
    next &&
    previous.sessionId === next.sessionId &&
    next.sequence < previous.sequence
  )
    return;
  const state = snapshot.state;
  useBackend.setState((s) => {
    const next: Partial<BackendState> = {
      snapshots: { ...s.snapshots, [snapshot.robotId]: snapshot },
      arrivals: { ...s.arrivals, [snapshot.robotId]: performance.now() },
    };
    // A run newly reported UPLOADED is a new upload (the ACK also clears the stop); a repeated
    // UPLOADED snapshot of a run the operator stopped must not bring it back.
    if (
      s.dismissedRuns[snapshot.robotId] &&
      state?.mission?.state === MissionRunState.UPLOADED &&
      !(
        previousMission?.state === MissionRunState.UPLOADED &&
        runKey(previousMission) === runKey(state.mission)
      )
    ) {
      next.dismissedRuns = { ...s.dismissedRuns };
      delete next.dismissedRuns[snapshot.robotId];
    }
    const sent = s.sentDrafts[snapshot.robotId];
    const run = state?.mission;
    if (
      sent &&
      !sent.live &&
      runKey(run) === sent.key &&
      [
        MissionRunState.UPLOADED,
        MissionRunState.ACTIVE,
        MissionRunState.PAUSED,
      ].includes(run!.state)
    )
      next.sentDrafts = {
        ...s.sentDrafts,
        [snapshot.robotId]: { ...sent, live: true },
      };
    // Extend every robot's trail; remember its first fix as home.
    const trail = s.trail[snapshot.robotId] ?? [];
    const disarmed =
      s.snapshots[snapshot.robotId]?.state?.mode?.armed === true &&
      state?.mode?.armed === false;
    if (disarmed) next.trail = { ...s.trail, [snapshot.robotId]: [] };
    else if (state?.positionValid && state.position) {
      const p: [number, number] = [
        state.position.longitudeDeg,
        state.position.latitudeDeg,
      ];
      if (!s.home[snapshot.robotId])
        next.home = { ...s.home, [snapshot.robotId]: p };
      const last = trail.at(-1);
      // ~0.5 m: skip duplicates while parked.
      if (
        !last ||
        Math.abs(last[0] - p[0]) > 5e-6 ||
        Math.abs(last[1] - p[1]) > 5e-6
      )
        next.trail = {
          ...s.trail,
          [snapshot.robotId]: [...trail, p].slice(-TRAIL_MAX),
        };
    }
    return next;
  });
  clearEndedDrafts();
  const done = (m?: { state: MissionRunState }) =>
    m?.state === MissionRunState.COMPLETED ||
    m?.state === MissionRunState.ABORTED;
  // A run that just ended (not a stale terminal snapshot repeated) drops its sent team routes.
  if (
    done(state?.mission) &&
    !(
      runKey(previousMission) === runKey(state?.mission) &&
      done(previousMission)
    )
  )
    dropTeamRoutes([snapshot.robotId], true);
  rebuild();
}
const historyRequests = new Map<string, symbol>();
/** Loads the last `minutes` of history for robotId and starts its live trail. */
export async function loadHistory(
  api: BackendApi,
  robotId: string,
  minutes = 15,
  signal?: AbortSignal,
  seedTrail = true,
) {
  const request = Symbol(robotId);
  historyRequests.set(robotId, request);
  const end = new Date();
  const start = new Date(end.getTime() - minutes * 60_000);
  const ts = (d: Date) => ({
    seconds: BigInt(Math.floor(d.getTime() / 1000)),
    nanos: 0,
  });
  const result = await api.telemetry.getStateHistory(
    { robotId, start: ts(start), end: ts(end), maxPoints: 900 },
    { signal },
  );
  if (
    signal?.aborted ||
    historyRequests.get(robotId) !== request ||
    useBackend.getState().api !== api
  )
    return;
  const trail = result.samples
    .filter((p) => p.positionValid)
    .map((p) => [p.longitudeDeg, p.latitudeDeg] as [number, number]);
  useBackend.setState((s) => ({
    history: { ...s.history, [robotId]: result.samples },
    // History replaces the live samples of this robot only.
    ...(seedTrail
      ? { trail: { ...s.trail, [robotId]: trail.slice(-TRAIL_MAX) } }
      : {}),
  }));
}
/** Prefers an online robot with a GPS fix, then any online robot, then the first. */
export function pickRobot(robots: Robot[], current?: string) {
  const enabled = robots.filter((r) => r.enabled !== false);
  const keep = robots.find((r) => r.id === current);
  if (keep && keep.status === "online") return keep.id;
  return (
    enabled.find((r) => r.status === "online" && r.positionValid) ??
    enabled.find((r) => r.status === "online") ??
    keep ??
    enabled[0] ??
    robots[0]
  )?.id;
}
export function backendAlertEvents(alerts: Alert[]) {
  return alerts.map((a) => ({
    id: a.alertId,
    time: a.raisedAt
      ? new Date(Number(a.raisedAt.seconds) * 1000).toLocaleTimeString("en-GB")
      : "—",
    severity:
      a.state === AlertState.ACTIVE ? ("warning" as const) : ("info" as const),
    robot: a.robotId,
    message: a.message,
  }));
}
export async function connectBackend(
  baseUrl: string,
  auth: "dev" | "oidc",
  getToken: () => Promise<string | undefined>,
  signal?: AbortSignal,
) {
  const parsed = new URL(baseUrl);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  )
    throw new Error("Use an HTTP(S) API URL without embedded credentials.");
  const api = createApi(baseUrl, getToken);
  const { principal } = await api.identity.getMe(
    {},
    {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
        : AbortSignal.timeout(8000),
    },
  );
  if (!principal) throw new Error("Identity response is missing a principal.");
  const { robots } = await api.fleet.listRobots(
    {},
    {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
        : AbortSignal.timeout(8000),
    },
  );
  // Latest state of every visible robot, so the map and fleet list are
  // populated before the first stream message arrives.
  const { states } = await api.telemetry
    .getLatestStates(
      { robotIds: [] },
      {
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
          : AbortSignal.timeout(8000),
      },
    )
    .catch(() => ({ states: [] as StateSnapshot[] }));
  if (signal?.aborted) return;
  const now = performance.now();
  const snapshots = Object.fromEntries(states.map((x) => [x.robotId, x]));
  const order = robots.map((r) => r.robotId);
  const projected = robots.map((r) =>
    projectRobot(r, snapshots[r.robotId], principal, order),
  );
  const leavingMock = useBackend.getState().mode === "mock";
  historyRequests.clear();
  useBackend.setState({
    mode: "backend",
    api,
    principal,
    apiUrl: baseUrl,
    auth,
    registry: Object.fromEntries(robots.map((r) => [r.robotId, r])),
    robots: projected,
    snapshots,
    arrivals: Object.fromEntries(states.map((x) => [x.robotId, now])),
    health: {},
    alerts: {},
    commands: [],
    lease: undefined,
    fleetLeases: {},
    fleetMissions: {},
    connected: {},
    error: "",
    validationIssues: [],
    trail: {},
    home: Object.fromEntries(
      states
        .filter((x) => x.state?.positionValid && x.state.position)
        .map((x) => [
          x.robotId,
          [x.state!.position!.longitudeDeg, x.state!.position!.latitudeDeg],
        ]),
    ),
    missionPlans: {},
    dismissedRuns: {},
    sentDrafts: {},
    missionEditors: {},
    history: {},
    sessionExpired: false,
    gcsConfigurations: {},
  });
  const gcs = useGcs.getState();
  gcs.setMissionState("draft");
  // Mock waypoints (Daejeon demo route) mean nothing next to real robots.
  if (leavingMock) {
    gcs.setWaypoints([]);
    gcs.setMissionName("");
  }
  gcs.setMissionDraftIsolation(true);
  const pick = pickRobot(projected, gcs.selectedId);
  if (pick) gcs.selectRobot(pick);
}
export function reportBackendError(error: unknown) {
  useBackend.setState({ error: apiError(error) });
}
export function disconnectBackend() {
  historyRequests.clear();
  const s = useBackend.getState();
  if (s.api) {
    const leases = new Map(
      [...Object.values(s.fleetLeases), ...(s.lease ? [s.lease] : [])].map(
        (lease) => [lease.leaseId, lease],
      ),
    );
    for (const lease of leases.values())
      void s.api.control
        .releaseLease({ leaseId: lease.leaseId })
        .catch(() => {});
  }
  useBackend.setState({
    mode: "mock",
    api: null,
    principal: null,
    registry: {},
    robots: [],
    snapshots: {},
    arrivals: {},
    health: {},
    alerts: {},
    commands: [],
    lease: undefined,
    fleetLeases: {},
    fleetMissions: {},
    connected: {},
    error: "",
    validationIssues: [],
    trail: {},
    home: {},
    missionPlans: {},
    dismissedRuns: {},
    sentDrafts: {},
    missionEditors: {},
    history: {},
    sessionExpired: false,
    gcsConfigurations: {},
    mergedAlignments: {},
  });
  useGcs.getState().setMissionState("draft");
  useGcs.getState().setMissionDraftIsolation(false);
}

// Responses are scoped to the current API and monotonic per robot. A late fetch
// cannot undo a save/restore already applied by the editor.
export function putGcsConfiguration(
  api: BackendApi,
  configuration: RobotConfiguration,
) {
  const s = useBackend.getState();
  const id = configuration.robotId;
  if (
    s.api !== api ||
    !s.registry[id] ||
    configuration.modules?.schemaVersion !== 1 ||
    configuration.revision < (s.gcsConfigurations[id]?.revision ?? 0n)
  )
    return;
  useBackend.setState({
    gcsConfigurations: {
      ...s.gcsConfigurations,
      [id]: clone(RobotConfigurationSchema, configuration),
    },
  });
}
export async function loadGcsConfiguration(
  api: BackendApi,
  robotId: string,
  signal: AbortSignal,
) {
  const { configuration } = await api.fleet.getRobotConfiguration(
    { robotId },
    { signal },
  );
  if (!signal.aborted && configuration?.robotId === robotId)
    putGcsConfiguration(api, configuration);
}
