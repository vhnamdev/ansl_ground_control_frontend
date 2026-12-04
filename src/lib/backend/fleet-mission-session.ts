import type { Lease } from "@/gen/orgcs/api/v1/control_service_pb";
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import { useBackend } from "./store";
import { currentTeleop } from "./teleop";

type Held = {
  lease: Lease;
  timer?: ReturnType<typeof setTimeout>;
  renewing: boolean;
};

const held = new Map<string, Held>();

// Backend replacement/disconnect invalidates every browser-owned timer. The
// store releases the corresponding server leases before clearing the API.
useBackend.subscribe((state, previous) => {
  if (state.api === previous.api) return;
  for (const entry of held.values()) clearTimeout(entry.timer);
  held.clear();
});

function publish(robotId: string, lease?: Lease) {
  useBackend.setState((state) => ({
    fleetLeases: lease
      ? { ...state.fleetLeases, [robotId]: lease }
      : Object.fromEntries(
          Object.entries(state.fleetLeases).filter(([id]) => id !== robotId),
        ),
    ...(state.lease?.robotId === robotId ? { lease } : {}),
  }));
}

function schedule(robotId: string) {
  const entry = held.get(robotId);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.timer = setTimeout(
    () => void renew(robotId),
    Math.max(100, entry.lease.renewIntervalMs || 1000),
  );
}

async function renew(robotId: string) {
  const entry = held.get(robotId);
  const api = useBackend.getState().api;
  if (!entry || !api || entry.renewing) return;
  entry.renewing = true;
  try {
    const result = await api.control.renewLease(
      { leaseId: entry.lease.leaseId, ttlS: 10 },
      { signal: AbortSignal.timeout(2000) },
    );
    if (!result.lease) throw new Error("Control lease lost.");
    if (held.get(robotId) === entry) {
      entry.lease = result.lease;
      publish(robotId, result.lease);
      schedule(robotId);
    }
  } catch {
    if (held.get(robotId) === entry) {
      clearTimeout(entry.timer);
      held.delete(robotId);
      publish(robotId);
    }
  } finally {
    entry.renewing = false;
  }
}

/** Acquire or reuse this operator's lease and retain it for a fleet mission. */
export async function retainFleetLease(robotId: string) {
  const existing = held.get(robotId);
  if (existing) return existing.lease;
  const state = useBackend.getState();
  if (!state.api) throw new Error("Backend is not connected.");
  const selected =
    state.lease?.robotId === robotId &&
    state.lease.operatorId === state.principal?.subject
      ? state.lease
      : undefined;
  const result = selected
    ? { lease: selected }
    : await state.api.control.acquireLease({ robotId, ttlS: 10 });
  if (!result.lease) throw new Error("Could not take control of the robot.");
  held.set(robotId, { lease: result.lease, renewing: false });
  currentTeleop(robotId)?.retainExternally();
  publish(robotId, result.lease);
  schedule(robotId);
  return result.lease;
}

export function fleetLease(robotId: string) {
  return held.get(robotId)?.lease;
}

export function participateFleetMission(
  robotId: string,
  mission: {
    missionId: string;
    version: number;
    checksum: string;
    name: string;
  },
) {
  useBackend.setState((state) => ({
    fleetMissions: { ...state.fleetMissions, [robotId]: mission },
  }));
}

export async function releaseFleetLease(robotId: string) {
  const entry = held.get(robotId);
  if (!entry) return;
  held.delete(robotId);
  clearTimeout(entry.timer);
  publish(robotId);
  const api = useBackend.getState().api;
  if (api)
    await api.control
      .releaseLease(
        { leaseId: entry.lease.leaseId },
        { signal: AbortSignal.timeout(2000) },
      )
      .catch(() => {});
}

/** Release a retained lease once robot telemetry reports this upload ended. */
export function reconcileFleetMission(robotId: string) {
  const state = useBackend.getState();
  const participant = state.fleetMissions[robotId];
  const mission = state.snapshots[robotId]?.state?.mission;
  if (
    !participant ||
    mission?.missionId !== participant.missionId ||
    mission.version !== participant.version ||
    ![
      MissionRunState.COMPLETED,
      MissionRunState.ABORTED,
      MissionRunState.FAILED,
    ].includes(mission.state)
  )
    return;
  useBackend.setState((current) => ({
    fleetMissions: Object.fromEntries(
      Object.entries(current.fleetMissions).filter(([id]) => id !== robotId),
    ),
  }));
  void releaseFleetLease(robotId);
}

export async function endFleetMissionSession() {
  const ids = [...held.keys()];
  useBackend.setState({ fleetMissions: {} });
  await Promise.all(ids.map(releaseFleetLease));
}
