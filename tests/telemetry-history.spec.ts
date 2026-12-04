import { test, expect } from "@playwright/test";
import { create } from "@bufbuild/protobuf";
import {
  HistorySampleSchema,
  GetStateHistoryResponseSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { Availability, DataQuality } from "../src/gen/orgcs/urp/v1/common_pb";
import { historyScalar, historyTrend } from "../src/lib/telemetry-history";
import { telemetryNumber } from "../src/lib/telemetry-values";
import { loadHistory, useBackend } from "../src/lib/backend/store";
import type { BackendApi } from "../src/lib/backend/api";
import { binary, login, stubBackend } from "./backend-stub";

const sample = (seconds: number, percent: number, available = true) =>
  create(HistorySampleSchema, {
    time: { seconds: BigInt(seconds) },
    batteryPercent: percent,
    batteryAvailability: available
      ? Availability.AVAILABLE
      : Availability.SENSOR_FAULT,
    quality: DataQuality.MEASURED,
  });

test("history retains measured zero, gaps, timestamps and latest unknown semantics", () => {
  const samples = [sample(0, 20), sample(1, 0, false), sample(4, 0)];
  const trend = historyTrend(samples, (s) =>
    historyScalar(s, "batteryPercent"),
  );
  expect(trend.latest).toBe(0);
  expect(trend.min).toBe(0);
  expect(trend.max).toBe(20);
  expect(trend.start).toBe(0);
  expect(trend.end).toBe(4000);
  expect(trend.segments).toEqual([
    [{ time: 0, value: 20 }],
    [{ time: 4000, value: 0 }],
  ]);
  const unknownLast = historyTrend([...samples, sample(5, 90, false)], (s) =>
    historyScalar(s, "batteryPercent"),
  );
  expect(unknownLast.latest).toBeUndefined();
  const legacy = create(HistorySampleSchema, { batteryPercent: 50 });
  expect(historyScalar(legacy, "batteryPercent")).toBeUndefined();
  expect(telemetryNumber(0, DataQuality.MEASURED)).toBe(0);
  expect(telemetryNumber(0, DataQuality.UNAVAILABLE)).toBeUndefined();
  expect(telemetryNumber(Number.NaN, DataQuality.SIMULATED)).toBeUndefined();

  const speed = (seconds: number, groundSpeedMps?: number) =>
    create(HistorySampleSchema, {
      time: { seconds: BigInt(seconds) },
      groundSpeedMps,
      quality: DataQuality.MEASURED,
    });
  const speedTrend = historyTrend([speed(0, 1), speed(1), speed(2, 0)], (s) =>
    historyScalar(s, "groundSpeedMps"),
  );
  expect(speedTrend.latest).toBe(0);
  expect(speedTrend.segments).toEqual([
    [{ time: 0, value: 1 }],
    [{ time: 2000, value: 0 }],
  ]);
});

test("irregular sample intervals use their time domain and long missing intervals break the line", () => {
  const values = [
    sample(0, 10),
    sample(1, 20),
    sample(4, 30),
    sample(5, 40),
    sample(100, 50),
  ];
  const trend = historyTrend(values, (s) => historyScalar(s, "batteryPercent"));
  expect(trend.segments.map((s) => s.map((v) => v.time))).toEqual([
    [0, 1000, 4000, 5000],
    [100000],
  ]);
});

test("late history requests cannot overwrite a newer window or change the live trail", async () => {
  const previous = useBackend.getState();
  let finishOld!: (value: { samples: ReturnType<typeof sample>[] }) => void;
  let calls = 0;
  const api = {
    telemetry: {
      getStateHistory: () =>
        ++calls === 1
          ? new Promise((resolve) => {
              finishOld = resolve;
            })
          : Promise.resolve({ samples: [sample(2, 60)] }),
    },
  } as unknown as BackendApi;
  try {
    useBackend.setState({
      api,
      history: {},
      trail: {
        "audit-window": [
          [105, 21],
          [105.001, 21.001],
        ],
      },
    });
    const old = loadHistory(api, "audit-window", 15, undefined, false);
    await loadHistory(api, "audit-window", 60, undefined, false);
    finishOld({ samples: [sample(1, 15)] });
    await old;
    expect(
      useBackend.getState().history["audit-window"][0].batteryPercent,
    ).toBe(60);
    expect(useBackend.getState().trail["audit-window"]).toEqual([
      [105, 21],
      [105.001, 21.001],
    ]);
  } finally {
    useBackend.setState(previous, true);
  }
});

test("history chart shows SIM provenance, missing-reading gaps and a real zero battery", async ({
  page,
}) => {
  const now = Math.floor(Date.now() / 1000) - 10;
  await stubBackend(page, ["robot.view", "mission.view"], {
    handlers: {
      GetStateHistory: () =>
        binary(GetStateHistoryResponseSchema, {
          samples: [
            {
              ...sample(now, 75),
              simulated: true,
              quality: DataQuality.SIMULATED,
            },
            sample(now + 1, 0, false),
            sample(now + 2, 0),
          ],
        }),
    },
  });
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await page
    .locator(".backend-telemetry .panel-tabs")
    .getByRole("button", { name: "History", exact: true })
    .click();
  const history = page.locator(".robot-history");
  const battery = history.locator(".trend").filter({ hasText: "Battery" });
  await expect(history.locator(".history-provenance")).toContainText("SIM");
  await expect(battery).toContainText("0.0 %");
  await expect(battery.locator("polyline")).toHaveCount(0);
  await expect(battery.locator("circle")).toHaveCount(2);
  await page
    .getByRole("combobox", { name: "History window", exact: true })
    .selectOption("60");
  await expect(battery).toContainText("0.0 %");
});

test("unavailable live telemetry is not displayed as measured zeros or a GPS fix", async ({
  page,
}) => {
  const { WatchTelemetryResponseSchema } =
    await import("../src/gen/orgcs/api/v1/telemetry_service_pb");
  const { stream } = await import("./backend-stub");
  await stubBackend(page, ["robot.view", "mission.view"], {
    handlers: {
      WatchTelemetry: () =>
        stream(
          binary(WatchTelemetryResponseSchema, {
            update: {
              case: "state",
              value: {
                robotId: "api-ugv",
                freshness: 1,
                ageMs: 0n,
                state: {
                  quality: DataQuality.UNAVAILABLE,
                  headingDeg: 0,
                  groundSpeedMps: 0,
                  positionValid: true,
                  position: { latitudeDeg: 21, longitudeDeg: 105 },
                  battery: { percent: 0, availability: 1 },
                },
              },
            },
          }),
        ),
    },
  });
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect(page.locator(".compass-card .unavailable")).toHaveText("N/A");
  await expect(page.locator(".speed-card .unavailable")).toHaveText("N/A");
  await expect(page.locator(".battery-card .unavailable")).toHaveText("N/A");
  await expect(
    page.getByRole("button", { name: "Select API ROBOT on map", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.locator(".backend-telemetry .telemetry-grid"),
  ).not.toContainText("0.00");
});

test("missing optional telemetry shows N/A while a measured zero stays zero", async ({
  page,
}) => {
  const { WatchTelemetryResponseSchema } =
    await import("../src/gen/orgcs/api/v1/telemetry_service_pb");
  const { WatchFleetResponseSchema } =
    await import("../src/gen/orgcs/api/v1/fleet_service_pb");
  const { openStreams } = await import("./open-streams");
  await stubBackend(page, ["robot.view", "mission.view"]);
  // Held-open streams: N/A must come from received-but-unmeasured fields, not from a dead link.
  let tick = 0;
  const closeStreams = await openStreams(page, () => ({
    WatchFleet: binary(WatchFleetResponseSchema, {
      event: {
        case: "upsert",
        value: {
          robotId: "api-ugv",
          displayName: "API ROBOT",
          vehicleType: 1,
          enabled: true,
          connectivity: 2,
        },
      },
    }),
    // One framed message per write: alternate state and health.
    WatchTelemetry: [
      binary(WatchTelemetryResponseSchema, {
        update: {
          case: "state",
          value: {
            robotId: "api-ugv",
            freshness: 1,
            ageMs: 0n,
            state: {
              quality: DataQuality.MEASURED,
              vehicle: { case: "ugv", value: { leftWheelMps: 0 } },
            },
          },
        },
      }),
      binary(WatchTelemetryResponseSchema, {
        update: {
          case: "health",
          value: { robotId: "api-ugv", health: { link: { rttMs: 0 } } },
        },
      }),
    ][tick++ % 2],
  }));
  try {
    await login(page);
    await page
      .getByRole("toolbar", { name: "Map overlays" })
      .getByRole("button", { name: "Health", exact: true })
      .click();
    await expect(page.locator(".connection-status")).toContainText("FRESH");
    await expect(page.locator(".speed-card .unavailable")).toHaveText("N/A");
    const vehicle = page.locator(".vehicle-telemetry");
    await expect(vehicle.getByText("Left wheel").locator("..")).toContainText(
      "0.00",
    );
    await expect(vehicle.getByText("Right wheel").locator("..")).toContainText(
      "N/A",
    );
    const health = page.locator(".health-card");
    await expect(health.getByText("CPU").locator("..")).toContainText("N/A");
    await expect(health.getByText("Memory").locator("..")).toContainText("N/A");
    await expect(health.getByText("Packet Loss").locator("..")).toContainText(
      "N/A",
    );
    await expect(health.getByText("RTT").locator("..")).toContainText("0.0 ms");
  } finally {
    await page.close();
    await closeStreams();
  }
});
