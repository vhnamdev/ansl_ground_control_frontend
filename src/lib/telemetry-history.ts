import type { HistorySample } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { Availability } from "@/gen/orgcs/urp/v1/common_pb";

import { hasKnownQuality } from "./telemetry-values";

export function historyTime(sample: HistorySample): number | undefined {
  if (!sample.time) return undefined;
  const time =
    Number(sample.time.seconds) * 1000 + sample.time.nanos / 1_000_000;
  return Number.isFinite(time) ? time : undefined;
}

export function historyScalar(
  sample: HistorySample,
  field: "groundSpeedMps" | "headingDeg" | "batteryPercent",
) {
  if (!hasKnownQuality(sample.quality)) return undefined;
  if (
    field === "batteryPercent" &&
    sample.batteryAvailability !== Availability.AVAILABLE
  )
    return undefined;
  const value = sample[field];
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    (field === "batteryPercent" && (value < 0 || value > 100))
  )
    return undefined;
  return value;
}

/** Preserve unknown intervals and actual timestamps, including legitimate zero readings. */
export function historyTrend(
  samples: HistorySample[],
  pick: (sample: HistorySample) => number | undefined,
) {
  const ordered = samples
    .flatMap((sample) => {
      const time = historyTime(sample);
      return time === undefined ? [] : [{ sample, time }];
    })
    .sort((a, b) => a.time - b.time);
  const deltas = ordered
    .slice(1)
    .map((s, i) => s.time - ordered[i].time)
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  const maxGap = Math.max(
    5000,
    (deltas[Math.floor(deltas.length / 2)] ?? 1000) * 3,
  );
  const segments: { time: number; value: number }[][] = [];
  let segment: { time: number; value: number }[] = [];
  for (const { sample, time } of ordered) {
    const value = pick(sample);
    if (value === undefined || !Number.isFinite(value)) {
      segment = [];
      continue;
    }
    if (!segment.length || time - segment[segment.length - 1].time > maxGap) {
      segment = [];
      segments.push(segment);
    }
    segment.push({ time, value });
  }
  const values = segments.flatMap((s) => s.map((p) => p.value));
  const last = ordered.at(-1);
  return {
    segments,
    start: ordered[0]?.time,
    end: last?.time,
    latest: last ? pick(last.sample) : undefined,
    min: values.length ? Math.min(...values) : undefined,
    max: values.length ? Math.max(...values) : undefined,
  };
}
