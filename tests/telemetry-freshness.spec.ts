import { test, expect } from "@playwright/test";
import {
  effectiveFreshness,
  snapshotAgeMs,
} from "../src/lib/backend/telemetry-freshness";
import {
  Freshness,
  WatchTelemetryResponseSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchControlResponseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import { openStreams } from "./open-streams";
import { binary, login, stubBackend } from "./backend-stub";

test("snapshot age uses milliseconds and monotonic receipt time; stale/offline cannot look fresh", () => {
  expect(snapshotAgeMs(0n, 100, 3100)).toBe(3000);
  expect(snapshotAgeMs(25n, 100, 600)).toBe(525);
  expect(effectiveFreshness(Freshness.FRESH, 1999, true)).toBe(Freshness.FRESH);
  expect(effectiveFreshness(Freshness.FRESH, 2000, true)).toBe(Freshness.STALE);
  expect(effectiveFreshness(Freshness.FRESH, 10_000, true)).toBe(
    Freshness.OFFLINE,
  );
  expect(effectiveFreshness(Freshness.FRESH, 0, false)).toBe(Freshness.STALE);
  expect(effectiveFreshness(undefined, undefined, false)).toBe(
    Freshness.OFFLINE,
  );
});

test("dashboard ages an open but silent stream, retains STOP, and translates its summary", async ({
  page,
}) => {
  let emit = true;
  const robot = {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: 2,
    capabilities: { controls: [{ kind: 3 }] },
  };
  const snapshot = {
    robotId: "api-ugv",
    freshness: 1,
    ageMs: 0n,
    state: {
      quality: 3,
      positionValid: true,
      position: { latitudeDeg: 21, longitudeDeg: 105 },
      battery: { availability: 1, percent: 75 },
    },
  };
  await stubBackend(page, ["robot.view", "mission.view", "control.stop"]);
  const closeStreams = await openStreams(page, () =>
    emit
      ? {
          WatchFleet: binary(WatchFleetResponseSchema, {
            event: { case: "upsert", value: robot },
          }),
          WatchTelemetry: binary(WatchTelemetryResponseSchema, {
            update: { case: "state", value: snapshot },
          }),
          WatchControl: binary(WatchControlResponseSchema, {
            event: { case: "lease", value: { robotId: "api-ugv" } },
          }),
        }
      : {},
  );
  try {
    await login(page);
    await page
      .getByRole("toolbar", { name: "Map overlays" })
      .getByRole("button", { name: "Health", exact: true })
      .click();
    const summary = page.locator(".connection-status");
    await expect(summary).toContainText("FRESH");
    emit = false;
    await expect(summary).toContainText("STALE", { timeout: 5000 });
    const age = Number(
      (await summary.locator(".mono").textContent())?.match(/\d+/)?.[0],
    );
    expect(age).toBeGreaterThanOrEqual(2000);
    await expect(summary).toContainText("OFFLINE", { timeout: 12000 });
    await expect(
      page.getByRole("button", { name: "STOP · network command", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("combobox", { name: "Interface language", exact: true })
      .selectOption("ko");
    await expect(page.locator(".freshness-section")).toContainText(
      "텔레메트리 최신 상태",
    );
    await expect(page.locator(".attitude-card")).toContainText(
      "자세 (오일러 각)",
    );
    await expect(page.locator(".telemetry-tabs")).toHaveCount(0);
  } finally {
    await page.close();
    await closeStreams();
  }
});
