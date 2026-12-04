/**
 * Replay Data Loader — reads historical telemetry independently of realtime store.
 *
 * Does NOT update live snapshots, trail, or selectedRobot.
 * Returns raw historical samples with converted timestamps for timeline use.
 */
import type { BackendApi } from "./api";
import type { HistorySample } from "@/gen/orgcs/api/v1/telemetry_service_pb";

/**
 * Converts protobuf Timestamp to milliseconds since epoch.
 * @param timestamp protobuf Timestamp object
 * @returns milliseconds since epoch, or null if invalid
 */
export function timestampToMillis(
  timestamp: HistorySample["time"] | null | undefined,
): number | null {
  if (!timestamp) {
    return null;
  }
  return Number(timestamp.seconds) * 1000 + (timestamp.nanos ?? 0) / 1_000_000;
}

/**
 * Replay sample with converted timestamp for timeline rendering.
 */
export interface ReplaySample extends HistorySample {
  timestamp: number;
}

/**
 * Load historical telemetry for a robot.
 *
 * @param robotId — robot identifier
 * @param startTime — start time of range (Date or timestamp in ms)
 * @param endTime — end time of range (Date or timestamp in ms)
 * @param maxPoints — maximum samples to return (0 = API default, max 10000)
 * @param signal — optional AbortSignal
 * @returns Historical samples sorted by timestamp ascending, with converted timestamps
 * @throws Error on invalid time range or API failure
 */
export async function loadReplayHistory(
  api: BackendApi,
  robotId: string,
  startTime: Date | number,
  endTime: Date | number,
  maxPoints = 900,
  signal?: AbortSignal,
): Promise<ReplaySample[]> {
  // Validate and normalize time range
  const normalizeTime = (t: Date | number): Date => {
    return typeof t === "number" ? new Date(t) : t;
  };

  const start = normalizeTime(startTime);
  const end = normalizeTime(endTime);

  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw new Error(
      "Invalid time range: start and end must be valid dates or timestamps",
    );
  }

  if (start >= end) {
    throw new Error("Start time must be before end time");
  }

  // Convert to protobuf Timestamp format
  const ts = (d: Date) => ({
    seconds: BigInt(Math.floor(d.getTime() / 1000)),
    nanos: (d.getTime() % 1000) * 1_000_000,
  });

  // Call API
  const result = await api.telemetry.getStateHistory(
    { robotId, start: ts(start), end: ts(end), maxPoints },
    { signal },
  );

  // Convert timestamps and sort by ascending time
  const sortedSamples: ReplaySample[] = result.samples
    .flatMap((sample) => {
      const timestamp = timestampToMillis(sample.time);
      return timestamp === null || !Number.isFinite(timestamp)
        ? []
        : [{ ...sample, timestamp }];
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  return sortedSamples;
}
