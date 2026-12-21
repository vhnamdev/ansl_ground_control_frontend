"use client";
// GUI review N: who controls each robot. The WatchControl stream only covers the selected robot
// and fleetLeases only your own retained leases, so the other robots' holders come from a light
// GetLease poll (read-only, needs robot view permission).
import { useEffect } from "react";
import { create } from "zustand";
import type { Lease } from "@/gen/orgcs/api/v1/control_service_pb";
import { useGcs } from "@/lib/store";
import { currentTeleop } from "./teleop";
import { useBackend } from "./store";

export const useHolders = create<{ polled: Record<string, Lease | null> }>(
  () => ({ polled: {} }),
);

const POLL_MS = 8000;
const ids = (s: ReturnType<typeof useBackend.getState>) =>
  s.robots.map((r) => r.id).join(",");

/** Mount once: keeps `useHolders` current for every robot in the registry. */
export function useLeaseHolderPoll() {
  const api = useBackend((s) => s.api);
  const robotIds = useBackend(ids);
  useEffect(() => {
    if (!api || !robotIds) return;
    const controller = new AbortController();
    const run = async () => {
      const entries = await Promise.all(
        robotIds.split(",").map(async (id) => {
          try {
            const { lease } = await api.control.getLease(
              { robotId: id },
              { signal: controller.signal },
            );
            return [id, lease ?? null] as const;
          } catch {
            return undefined; // keep the last known value
          }
        }),
      );
      if (controller.signal.aborted) return;
      const next = Object.fromEntries(entries.filter((e) => !!e));
      useHolders.setState((s) => ({ polled: { ...s.polled, ...next } }));
    };
    void run();
    const timer = setInterval(() => void run(), POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, robotIds]);
}

export type Holder = {
  kind: "you" | "other" | "free" | "unknown";
  /** Other operator's display name; empty when the lease carries none ("Held"). */
  name: string;
  lease?: Lease;
  /** A fleet mission retains the lease; it cannot be released from here. */
  fleet: boolean;
};

export function useHolder(robotId: string): Holder {
  const me = useBackend((s) => s.principal?.subject);
  const fleetLease = useBackend((s) => s.fleetLeases[robotId]);
  const selected = useGcs((s) => s.selectedId) === robotId;
  const watched = useBackend((s) =>
    s.lease?.robotId === robotId ? s.lease : undefined,
  );
  const polled = useHolders((s) => s.polled[robotId]);
  // The selected robot has a live WatchControl stream, which beats the poll.
  const lease = fleetLease ?? (selected ? watched : (polled ?? undefined));
  const known = selected || polled !== undefined || !!fleetLease;
  if (!lease)
    return { kind: known ? "free" : "unknown", name: "", fleet: false };
  return {
    kind: lease.operatorId === me ? "you" : "other",
    name: lease.operatorName,
    lease,
    fleet: !!fleetLease,
  };
}

/** Release your own lease on a robot so another operator can take it. */
export async function releaseControl(robotId: string) {
  const s = useBackend.getState();
  const teleop = currentTeleop(robotId);
  if (s.lease?.robotId === robotId && teleop) {
    await teleop.release();
    useBackend.setState({ lease: undefined });
  } else {
    const lease = useHolders.getState().polled[robotId];
    if (lease && s.api)
      await s.api.control.releaseLease({ leaseId: lease.leaseId });
  }
  useHolders.setState((h) => ({ polled: { ...h.polled, [robotId]: null } }));
}

/** Hand your lease to another operator (GUI review N). No robot moves, so one click. */
export async function handOverControl(
  robotId: string,
  toSubject: string,
  reason: string,
) {
  const s = useBackend.getState();
  const lease =
    s.lease?.robotId === robotId
      ? s.lease
      : useHolders.getState().polled[robotId];
  if (!lease || !s.api) throw new Error("You do not hold this robot.");
  const teleop = currentTeleop(robotId);
  teleop?.interrupt(); // stop local input before authority moves
  const res = await s.api.control.transferLease({
    leaseId: lease.leaseId,
    toSubject,
    reason,
  });
  teleop?.handedOver();
  if (s.lease?.robotId === robotId) useBackend.setState({ lease: undefined });
  useHolders.setState((h) => ({
    polled: { ...h.polled, [robotId]: res.lease ?? null },
  }));
  return res.lease;
}
