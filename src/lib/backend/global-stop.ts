// GUI review change A: one STOP in the top bar on every page. It reuses the same STOP paths
// as the page-specific buttons (control panel, Stop team, Stop swarm, fleet Stop all).
import { dismissRuns, useBackend } from "./store";
import { currentTeleop } from "./teleop";
import { disarmGround, sendStop, stopAndEndTeam } from "./team-actions";
import { stopSwarm } from "./swarm/controller";
import { useSwarm } from "../swarm-store";
import { useTeam } from "../team-store";

const haltTeleop = () => {
  try {
    currentTeleop()?.interrupt();
  } catch {
    /* never blocks STOP */
  }
};

/** Robots a STOP can reach: in the registry and not offline. */
export function stoppableIds(): string[] {
  return useBackend
    .getState()
    .robots.filter((r) => r.freshness !== "OFFLINE")
    .map((r) => r.id);
}

/** STOP one robot: network STOP first, then (ground robots, with a lease) disarm. */
export async function stopRobot(id: string) {
  haltTeleop();
  const stopping = sendStop([id]);
  try {
    dismissRuns([id]);
  } catch {
    /* map cleanup never blocks STOP */
  }
  try {
    await stopping;
  } finally {
    await disarmGround([id]);
  }
}

/** STOP every reachable robot and end a running swarm or team so nothing re-commands them. */
export async function stopEverything(): Promise<string[]> {
  haltTeleop();
  const ids = stoppableIds();
  // The STOP datagrams go out before any controller cleanup can fail or wait.
  const jobs: Promise<unknown>[] = [sendStop(ids)];
  if (useSwarm.getState().running) jobs.push(stopSwarm());
  if (useTeam.getState().started) jobs.push(stopAndEndTeam());
  try {
    dismissRuns(ids);
  } catch {
    /* map cleanup never blocks STOP */
  }
  const results = await Promise.allSettled(jobs);
  await disarmGround(ids);
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length)
    throw new Error(
      failed.map((r) => String((r as PromiseRejectedResult).reason)).join("; "),
    );
  return ids;
}
