import type { BackendApi } from "./api";
import type { HistorySample } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import type { StoredRobotEvent } from "@/gen/orgcs/api/v1/audit_service_pb";
import { EventCategory, Severity } from "@/gen/orgcs/urp/v1/event_pb";

export type CsvDataset = "telemetry" | "events";

type Timestamp = { seconds: bigint; nanos: number };

const timestamp = (nanoseconds: bigint): Timestamp => {
  const nanos = Number(
    ((nanoseconds % 1_000_000_000n) + 1_000_000_000n) % 1_000_000_000n,
  );
  return { seconds: (nanoseconds - BigInt(nanos)) / 1_000_000_000n, nanos };
};

const timestampNanos = (value: Timestamp) =>
  value.seconds * 1_000_000_000n + BigInt(value.nanos);

function range(from: Date, to: Date): [bigint, bigint] {
  if (
    !Number.isFinite(from.getTime()) ||
    !Number.isFinite(to.getTime()) ||
    to <= from
  )
    throw new Error("Choose a valid time range with the end after the start.");
  return [
    BigInt(from.getTime()) * 1_000_000n,
    BigInt(to.getTime()) * 1_000_000n,
  ];
}

const timestampMillis = (value?: Timestamp) =>
  value
    ? Number(value.seconds) * 1000 + Math.floor((value.nanos ?? 0) / 1_000_000)
    : Number.NaN;

export function csvCell(value: unknown): string {
  let text = value == null ? "" : String(value);
  // Robot event text is untrusted when opened in spreadsheet software.
  if (typeof value === "string" && /^[\s]*[=+@\-\t\r]/.test(text))
    text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function localIso(date: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const absolute = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

function telemetryKey(sample: HistorySample) {
  return `${sample.time?.seconds ?? 0}:${sample.time?.nanos ?? 0}`;
}

function compareTime(a: Timestamp, b: Timestamp) {
  return a.seconds < b.seconds
    ? -1
    : a.seconds > b.seconds
      ? 1
      : a.nanos - b.nanos;
}

function timeColumns(value?: Timestamp): [string, string] {
  const date = new Date(timestampMillis(value));
  if (
    !value ||
    !Number.isFinite(date.getTime()) ||
    value.nanos < 0 ||
    value.nanos >= 1_000_000_000
  )
    throw new Error("Export contains a row without a valid timestamp.");
  const fraction = String(value.nanos).padStart(9, "0");
  return [
    date.toISOString().replace(/\.\d{3}Z$/, `.${fraction}Z`),
    localIso(date).replace(/\.\d{3}([+-])/, `.${fraction}$1`),
  ];
}

/**
 * GetStateHistory has no cursor. A downsampled response means the interval is
 * too dense, so split it until every returned interval is complete.
 */
export async function loadAllTelemetry(
  api: BackendApi,
  robotId: string,
  from: Date,
  to: Date,
  signal: AbortSignal,
  onRows: (count: number) => void,
): Promise<HistorySample[]> {
  const [fromNs, toNs] = range(from, to);
  const pending: Array<[bigint, bigint]> = [];
  // The existing backend also limits each history request to seven days.
  const week = 7n * 24n * 60n * 60n * 1_000_000_000n;
  for (let start = fromNs; start < toNs; start += week)
    pending.push([start, start + week < toNs ? start + week : toNs]);
  const samples = new Map<string, HistorySample>();
  while (pending.length) {
    signal.throwIfAborted();
    const [start, end] = pending.shift()!;
    const response = await api.telemetry.getStateHistory(
      {
        robotId,
        start: timestamp(start),
        end: timestamp(end),
        maxPoints: 10_000,
      },
      { signal },
    );
    signal.throwIfAborted();
    if (response.downsampled) {
      if (end - start <= 1n)
        throw new Error("Telemetry is too dense to export completely.");
      const middle = start + (end - start) / 2n;
      pending.unshift([start, middle], [middle, end]);
      continue;
    }
    for (const sample of response.samples) {
      if (!sample.time)
        throw new Error("Export contains a row without a valid timestamp.");
      const time = timestampNanos(sample.time);
      if (time >= fromNs && time <= toNs)
        samples.set(telemetryKey(sample), sample);
    }
    onRows(samples.size);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return [...samples.values()].sort((a, b) => compareTime(a.time!, b.time!));
}

export async function loadAllEvents(
  api: BackendApi,
  robotId: string,
  from: Date,
  to: Date,
  signal: AbortSignal,
  onRows: (count: number) => void,
): Promise<StoredRobotEvent[]> {
  const events: StoredRobotEvent[] = [];
  const [fromNs, toNs] = range(from, to);
  const seenTokens = new Set<string>();
  let pageToken = "";
  do {
    signal.throwIfAborted();
    const response = await api.audit.listRobotEvents(
      {
        robotId,
        since: timestamp(fromNs),
        pageSize: 1_000,
        pageToken,
      },
      { signal },
    );
    signal.throwIfAborted();
    for (const event of response.events) {
      if (!event.receivedAt)
        throw new Error("Export contains a row without a valid timestamp.");
      const time = timestampNanos(event.receivedAt);
      if (time >= fromNs && time <= toNs) events.push(event);
    }
    pageToken = response.nextPageToken;
    if (pageToken && seenTokens.has(pageToken))
      throw new Error("Event pagination did not advance. Try exporting again.");
    seenTokens.add(pageToken);
    onRows(events.length);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  } while (pageToken);
  return events.sort((a, b) => compareTime(a.receivedAt!, b.receivedAt!));
}

const rowsToCsv = (rows: unknown[][]) =>
  `\ufeff${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;

export function telemetryCsv(samples: HistorySample[]): string {
  return rowsToCsv([
    [
      "timestamp_utc",
      "timestamp_local",
      "latitude_deg",
      "longitude_deg",
      "altitude_m",
      "heading_deg",
      "ground_speed_mps",
      "battery_percent",
      "mode",
      "armed",
      "position_valid",
      "battery_availability",
      "quality",
      "simulated",
    ],
    ...samples.map((sample) => {
      return [
        ...timeColumns(sample.time),
        sample.latitudeDeg,
        sample.longitudeDeg,
        sample.altitudeM,
        sample.headingDeg,
        sample.groundSpeedMps,
        sample.batteryPercent,
        sample.mode,
        sample.armed,
        sample.positionValid,
        sample.batteryAvailability,
        sample.quality,
        sample.simulated,
      ];
    }),
  ]);
}

export function eventsCsv(events: StoredRobotEvent[]): string {
  return rowsToCsv([
    [
      "timestamp_utc",
      "timestamp_local",
      "event_id",
      "severity",
      "category",
      "code",
      "message",
      "attributes_json",
    ],
    ...events.map(({ event, receivedAt }) => {
      return [
        ...timeColumns(receivedAt),
        event?.eventId,
        Severity[event?.severity ?? 0],
        EventCategory[event?.category ?? 0],
        event?.code,
        event?.message,
        JSON.stringify(event?.attributes ?? {}),
      ];
    }),
  ]);
}

export function exportFilename(
  robot: string,
  dataset: CsvDataset,
  from: Date,
  to: Date,
) {
  const safe = (value: string) =>
    value
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "robot";
  const instant = (date: Date) =>
    date
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z")
      .replaceAll(":", "-");
  return `${safe(robot)}_${dataset}_${instant(from)}_${instant(to)}.csv`;
}
