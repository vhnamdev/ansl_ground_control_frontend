import { test, expect } from "@playwright/test";
import { stubBackend, login, binary } from "./backend-stub";
import { openStreams } from "./open-streams";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchControlResponseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";

test("Rendezvous Meet takes several waypoints in order and plans through them", async ({
  page,
}) => {
  const ids = ["g1", "g2"];
  await stubBackend(page, ["robot.view", "mission.view", "mission.upload"], {
    ownerSubject: "user-test",
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: ids.map((robotId, i) => ({
      robotId,
      displayName: i ? "G TWO" : "G ONE",
      vehicleType: 1,
      lat: 21.0,
      lng: 105.0 + i * 0.00002,
      missionCapable: true,
    })),
  });
  const msgs = ids.flatMap((id, i) => [
    binary(WatchTelemetryResponseSchema, {
      update: {
        case: "state",
        value: {
          robotId: id,
          freshness: 1,
          ageMs: 25n,
          state: {
            header: { robotId: id, sessionId: "test", sequence: 1n },
            position: { latitudeDeg: 21.0, longitudeDeg: 105.0 + i * 0.00002 },
            positionValid: true,
            battery: { availability: 1, percent: 80 },
            quality: 3,
            mode: { mode: "AUTO", operatingMode: 3, armed: true },
          },
        },
      },
    }),
    binary(WatchTelemetryResponseSchema, {
      update: {
        case: "health",
        value: {
          robotId: id,
          health: {
            adapters: [{ name: "nav_source", healthy: true, message: "gps" }],
          },
        },
      },
    }),
  ]);
  let n = 0;
  const close = await openStreams(page, (method) => ({
    WatchFleet: binary(WatchFleetResponseSchema, {}),
    WatchControl: binary(WatchControlResponseSchema, {}),
    ...(method === "WatchTelemetry" ? { WatchTelemetry: msgs[n++ % 4] } : {}),
  }));
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  await page.getByRole("button", { name: /Swarm robots/ }).click();
  await page.getByRole("checkbox", { name: "G ONE" }).check();
  await page.getByRole("checkbox", { name: "G TWO" }).check();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Rendezvous / Surround", exact: true })
    .click();
  await page.getByRole("button", { name: "Collapse settings panel" }).click();
  const canvas = page.locator(".maplibregl-canvas").first();
  const robot = await page
    .getByText("G TWO · SIM", { exact: false })
    .boundingBox();
  const box = await canvas.boundingBox();
  const cx = robot!.x + robot!.width / 2 - box!.x;
  const cy = robot!.y - box!.y - 30;
  for (const [x, y] of [
    [cx, cy - 90],
    [cx - 120, cy - 180],
    [cx, cy - 270],
  ])
    await canvas.click({ position: { x, y } });
  await page.getByRole("button", { name: "Expand settings panel" }).click();
  const marks = page.locator(".swarm-map-label.map-point-draggable");
  await expect(marks).toHaveText(["1", "2", "Goal"]);
  await expect(page.getByText("3 waypoints")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start swarm", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Remove last waypoint" }).click();
  await expect(marks).toHaveText(["1", "Goal"]);
  await page.getByRole("button", { name: "Clear waypoints" }).click();
  await expect(marks).toHaveCount(0);
  await close();
});
