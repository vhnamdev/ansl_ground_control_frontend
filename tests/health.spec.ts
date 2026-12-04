import { test, expect } from "@playwright/test";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { Availability, DataQuality } from "../src/gen/orgcs/urp/v1/common_pb";
import { binary, login, stubBackend } from "./backend-stub";
import { openStreams } from "./open-streams";

test("robot health shows measured companion values, absent values, heartbeat and unavailable battery", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  let includeHostMetrics = true;
  let tick = 0;
  const closeStreams = await openStreams(page, (method) => ({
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
              battery: {
                percent: 0,
                voltageV: 0,
                currentA: 0,
                remainingS: 0,
                availability: Availability.TEMPORARILY_UNAVAILABLE,
              },
              mode: { mode: "HOLD" },
              vehicle: { case: "ugv", value: {} },
            },
          },
        },
      }),
      binary(WatchTelemetryResponseSchema, {
        update: {
          case: "health",
          value: {
            robotId: "api-ugv",
            health: {
              cpuPercent: includeHostMetrics ? 12.5 : undefined,
              memoryPercent: includeHostMetrics ? 34 : undefined,
              temperatureC: includeHostMetrics ? 56.5 : undefined,
              uptimeS: 6780n,
              link: { rttMs: 8.25 },
              sensors: [
                {
                  sensorId: "autopilot_heartbeat",
                  availability: Availability.AVAILABLE,
                  lastUpdateAgeMs: 250n,
                  rateHz: 1,
                },
              ],
              adapters: [
                { name: "mavlink", healthy: true, message: "state=STANDBY" },
              ],
            },
          },
        },
      }),
    ][method === "WatchTelemetry" ? tick++ % 2 : 0],
  }));

  try {
    await login(page);
    await page
      .getByRole("toolbar", { name: "Map overlays" })
      .getByRole("button", { name: "Health", exact: true })
      .click();
    const health = page.locator(".health-card");
    await expect(health).toContainText("12.5%");
    await expect(health).toContainText("34.0%");
    await expect(health).toContainText("56.5 °C");
    await expect(health).toContainText("1h 53m");
    await expect(health).toContainText("OK");
    await expect(health).toContainText("250 ms");
    await expect(health).toContainText("1.0 Hz");
    await expect(health).toContainText("mavlink");
    await expect(health).toContainText("state=STANDBY");

    const battery = page.locator(".battery-card");
    await expect(battery.locator(".unavailable").first()).toHaveText("N/A");
    await expect(battery).toContainText("Autopilot reports no battery data");

    includeHostMetrics = false;
    for (const label of ["CPU", "Memory", "Temperature"]) {
      await expect(
        health.locator(".health-item").filter({ hasText: label }),
      ).toContainText("N/A");
    }
  } finally {
    await closeStreams();
  }
});
