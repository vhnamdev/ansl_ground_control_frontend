"use client";
// GUI review E/F: seconds since the last robot message. The snapshot only carries the age at
// receipt, so add the time since it arrived and tick once a second.
import { useEffect, useState } from "react";
import { useBackend } from "./store";

export function useLinkAge(robotId: string | undefined) {
  const snapshot = useBackend((s) =>
    robotId ? s.snapshots[robotId] : undefined,
  );
  const freshness = useBackend((s) =>
    robotId ? s.robots.find((r) => r.id === robotId)?.freshness : undefined,
  );
  const [seen, setSeen] = useState({ snapshot, at: 0 });
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = setTimeout(() => {
      setSeen({ snapshot, at: Date.now() });
      tick();
    }, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(id);
      clearInterval(timer);
    };
  }, [snapshot]);
  const base = snapshot ? Number(snapshot.ageMs) : undefined;
  const ageMs =
    base === undefined
      ? undefined
      : base + (seen.snapshot === snapshot ? Math.max(0, now - seen.at) : 0);
  return { ageMs, freshness: freshness ?? "OFFLINE" };
}

/** "0.4 s", "12 s", "3 min" */
export function formatAge(ms: number | undefined) {
  if (ms === undefined) return "—";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 120_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Delay as the operator reads it on a card: "420 ms", then seconds. */
export function formatDelay(ms: number | undefined) {
  if (ms === undefined) return "—";
  return ms < 10_000 ? `${Math.round(ms)} ms` : formatAge(ms);
}
