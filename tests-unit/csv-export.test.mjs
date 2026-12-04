import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": new URL("../src", import.meta.url).pathname },
});
const {
  loadAllTelemetry,
  loadAllEvents,
  telemetryCsv,
  eventsCsv,
  csvCell,
  exportFilename,
} = await jiti.import("../src/lib/backend/csv-export.ts");
const signal = () => new AbortController().signal;
const date = (ms) => new Date(ms);
const sample = (seconds, nanos = 0) => ({
  time: { seconds: BigInt(seconds), nanos },
  mode: "HOLD",
});

test("telemetry splits downsampled windows, requests <=10k and deduplicates inclusive boundaries", async () => {
  const calls = [];
  const api = {
    telemetry: {
      getStateHistory: async (request) => {
        calls.push(request);
        if (calls.length === 1)
          return { downsampled: true, samples: [sample(0)] };
        return {
          downsampled: false,
          samples:
            calls.length === 2
              ? [sample(0), sample(1)]
              : [sample(1), sample(2)],
        };
      },
    },
  };
  const rows = await loadAllTelemetry(
    api,
    "robot-2",
    date(0),
    date(2000),
    signal(),
    () => {},
  );
  assert.equal(calls.length, 3);
  assert.ok(
    calls.every((r) => r.robotId === "robot-2" && r.maxPoints === 10000),
  );
  assert.deepEqual(
    rows.map((s) => s.time.seconds),
    [0n, 1n, 2n],
  );
});

test("telemetry never silently returns an irreducibly downsampled response", async () => {
  const api = {
    telemetry: {
      getStateHistory: async () => ({ downsampled: true, samples: [] }),
    },
  };
  await assert.rejects(
    loadAllTelemetry(api, "r", date(0), date(1), signal(), () => {}),
    /complete|dense/i,
  );
});

test("events follow every page token and enforce both requested time boundaries", async () => {
  const tokens = [];
  const event = (id, seconds) => ({
    event: { eventId: id },
    receivedAt: { seconds: BigInt(seconds), nanos: 0 },
  });
  const api = {
    audit: {
      listRobotEvents: async (request) => {
        tokens.push(request.pageToken);
        return request.pageToken
          ? { events: [event("inside", 5), event("old", 1)], nextPageToken: "" }
          : { events: [event("new", 20)], nextPageToken: "next" };
      },
    },
  };
  const rows = await loadAllEvents(
    api,
    "r",
    date(2000),
    date(10000),
    signal(),
    () => {},
  );
  assert.deepEqual(tokens, ["", "next"]);
  assert.deepEqual(
    rows.map((r) => r.event.eventId),
    ["inside"],
  );
});

test("CSV quotes text, neutralizes spreadsheet formulas, preserves numeric negatives and adds BOM", () => {
  assert.equal(csvCell('a,"b"\nc'), '"a,""b""\nc"');
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell(-2), "-2");
  assert.ok(
    telemetryCsv([sample(0)]).startsWith("\ufefftimestamp_utc,timestamp_local"),
  );
  assert.ok(
    eventsCsv([
      {
        receivedAt: { seconds: 0n, nanos: 0 },
        event: { message: 'a,"b"', attributes: {} },
      },
    ]).includes('"a,""b"""'),
  );
  assert.match(
    exportFilename("robot/a", "events", date(0), date(1000)),
    /^robot_a_events_.*\.csv$/,
  );
});

test("cancellation prevents further queries", async () => {
  const controller = new AbortController();
  controller.abort();
  const api = {
    telemetry: { getStateHistory: () => assert.fail("called after abort") },
  };
  await assert.rejects(
    loadAllTelemetry(
      api,
      "r",
      date(0),
      date(1000),
      controller.signal,
      () => {},
    ),
    { name: "AbortError" },
  );
});

test("telemetry windows respect the server's seven-day limit", async () => {
  const calls = [];
  const api = {
    telemetry: {
      getStateHistory: async (request) => {
        calls.push(request);
        assert.ok(request.end.seconds - request.start.seconds <= 7n * 86400n);
        return { samples: [], downsampled: false };
      },
    },
  };
  await loadAllTelemetry(
    api,
    "r",
    date(0),
    date(8 * 86400000),
    signal(),
    () => {},
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].end, calls[1].start);
});

test("event pagination rejects a repeated token instead of looping or downloading partial data", async () => {
  const api = {
    audit: {
      listRobotEvents: async () => ({ events: [], nextPageToken: "same" }),
    },
  };
  await assert.rejects(
    loadAllEvents(api, "r", date(0), date(1000), signal(), () => {}),
    /pagination/i,
  );
});

test("an aborted in-flight response is not accepted", async () => {
  const controller = new AbortController();
  const api = {
    telemetry: {
      getStateHistory: async () => {
        controller.abort();
        return { samples: [sample(0)], downsampled: false };
      },
    },
  };
  await assert.rejects(
    loadAllTelemetry(api, "r", date(0), date(1000), controller.signal, () =>
      assert.fail("accepted response"),
    ),
    { name: "AbortError" },
  );
});

test("invalid or backwards ranges issue no requests", async () => {
  const api = {
    telemetry: { getStateHistory: () => assert.fail("invalid query") },
  };
  for (const [from, to] of [
    [date(NaN), date(1000)],
    [date(1000), date(0)],
  ]) {
    await assert.rejects(
      loadAllTelemetry(api, "r", from, to, signal(), () => {}),
      /valid time range/i,
    );
  }
});

test("an export larger than 10k points retains every sample", async () => {
  const points = Array.from({ length: 10002 }, (_, ms) =>
    sample(Math.floor(ms / 1000), (ms % 1000) * 1000000),
  );
  const ns = (t) => t.seconds * 1000000000n + BigInt(t.nanos);
  const api = {
    telemetry: {
      getStateHistory: async (request) => {
        const inRange = points.filter(
          (p) =>
            ns(p.time) >= ns(request.start) && ns(p.time) <= ns(request.end),
        );
        return {
          downsampled: inRange.length > 10000,
          samples: inRange.slice(0, 10000),
        };
      },
    },
  };
  const result = await loadAllTelemetry(
    api,
    "r",
    date(0),
    date(10001),
    signal(),
    () => {},
  );
  assert.equal(result.length, 10002);
  assert.deepEqual(result.at(-1).time, points.at(-1).time);
});

test("CSV timestamps retain submillisecond precision", () => {
  const csv = telemetryCsv([sample(0, 123456789)]);
  assert.ok(csv.includes("1970-01-01T00:00:00.123456789Z"));
});
