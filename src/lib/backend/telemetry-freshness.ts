import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";

/** ageMs is server age at receipt, plus elapsed browser monotonic time. */
export function snapshotAgeMs(
  ageMs: bigint | number | undefined,
  arrivedAt: number | undefined,
  now: number,
): number | undefined {
  if (ageMs === undefined || !Number.isFinite(Number(ageMs))) return undefined;
  return Math.round(
    Math.max(0, Number(ageMs)) + Math.max(0, now - (arrivedAt ?? now)),
  );
}

export function effectiveFreshness(
  reported: Freshness | undefined,
  ageMs: number | undefined,
  connected: boolean,
): Freshness {
  if (
    reported === undefined ||
    reported === Freshness.OFFLINE ||
    (ageMs ?? Infinity) >= 10_000
  )
    return Freshness.OFFLINE;
  return connected && reported === Freshness.FRESH && (ageMs ?? Infinity) < 2000
    ? Freshness.FRESH
    : Freshness.STALE;
}
