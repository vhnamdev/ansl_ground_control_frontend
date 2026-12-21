import { test, expect, type Page } from "@playwright/test";
import { GetMissionVersionResponseSchema } from "../src/gen/orgcs/api/v1/mission_service_pb";
import { stubBackend, login, binary } from "./backend-stub";

// GUI review gaps, round 1: I geofence, J dock checklist, K map/camera swap.
const SHOTS =
  "/tmp/claude-1000/-home-ansl-hoang-nam-workplace-ansl-ground-control/deeb1a1a-fe82-4e28-adae-f2a8d9adedc6/scratchpad/gui-review/shots";
const driver = [
  "robot.view",
  "media.view",
  "alert.view",
  "mission.view",
  "control.stop",
  "fleet.maintain",
  "robot.create",
  "robot.share",
  "mission.edit",
  "mission.publish",
  "mission.upload",
  "control.lease",
  "control.command",
];
const extra = [
  {
    robotId: "api-uav",
    displayName: "API UAV",
    vehicleType: 3,
    lat: 21.0295,
    lng: 105.8535,
    valid: true,
  },
];
async function tiles(page: Page) {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      path: "tests/fixtures/map-tile.png",
      headers: { "access-control-allow-origin": "*" },
    }),
  );
}
async function shot(page: Page, name: string) {
  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/gaps-${name}-${w}.png` });
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
}
const v = (latitudeDeg: number, longitudeDeg: number) => ({
  latitudeDeg,
  longitudeDeg,
});

test("I: plan geofence is drawn (inclusion dashed, exclusion red) and has a layer switch", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, {
    mission: {
      missionId: "m-1",
      version: 2,
      state: 3,
      currentIndex: 1,
      totalItems: 2,
    },
    handlers: {
      GetMissionVersion: () =>
        binary(GetMissionVersionResponseSchema, {
          version: {
            missionId: "m-1",
            version: 2,
            mission: {
              missionId: "m-1",
              version: 2,
              items: [
                { kind: 1, position: v(21.0292, 105.853) },
                { kind: 1, position: v(21.0294, 105.8533) },
              ],
              defaults: { speedMps: 1, acceptanceRadiusM: 2 },
              geofence: {
                inclusion: [
                  {
                    vertices: [
                      v(21.0285, 105.852),
                      v(21.0285, 105.855),
                      v(21.0305, 105.855),
                      v(21.0305, 105.852),
                    ],
                  },
                ],
                exclusion: [
                  {
                    vertices: [
                      v(21.0293, 105.8536),
                      v(21.0293, 105.8542),
                      v(21.0297, 105.8542),
                    ],
                  },
                ],
              },
            },
          },
        }),
    },
  });
  await login(page);
  const shell = page.locator(".map-shell").first();
  await expect(shell).toHaveAttribute("data-geofence-shapes", "2");
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("checkbox", { name: "Geofence" }).uncheck();
  await expect(shell).toHaveAttribute(
    "data-hidden-map-layers",
    /geofence-exclude.*geofence-include/,
  );
  await page.getByRole("checkbox", { name: "Geofence" }).check();
  await expect(shell).toHaveAttribute("data-hidden-map-layers", "");
  await shot(page, "geofence");
});

test("J: dock Resume opens the checklist; hold stays disabled until both ticks", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, {
    extraRobots: extra,
    ownerSubject: "user-test",
  });
  await login(page);
  await page
    .getByRole("button", { name: "Fleet missions", exact: true })
    .click();
  const dock = page.locator(".fleet-dock");
  await dock.getByRole("button", { name: "Resume", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("group", { name: "Pre-start checklist" }),
  ).toBeVisible();
  const go = dialog.getByRole("button", { name: "Resume", exact: true });
  await expect(go).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "Area clear of people" }).check();
  await dialog.getByRole("checkbox", { name: "E-stop at hand" }).check();
  // Automatic items still gate it: enabled only if every robot passes them.
  const auto = await dialog.locator('li[data-status="fail"]').count();
  if (auto) await expect(go).toBeDisabled();
  else await expect(go).toBeEnabled();
  await shot(page, "dock-checklist");
});

test("K: camera panel swaps with the map; map stays mounted and resizes", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, {
    cameras: [{ cameraId: "front", name: "Front camera" }],
  });
  await login(page);
  const canvas = page.locator(".maplibregl-canvas").first();
  const before = (await canvas.boundingBox())!;
  const handle = await canvas.elementHandle();
  const swap = page.getByRole("button", { name: "Swap map and camera" });
  await swap.click();
  const shell = page.locator(".map-shell").first();
  await expect(shell).toHaveAttribute("data-swap", "camera");
  await expect(canvas).toBeVisible();
  await expect
    .poll(async () => (await canvas.boundingBox())!.width)
    .toBeLessThan(before.width / 2);
  expect(await handle!.evaluate((e) => e.isConnected)).toBe(true);
  const cam = (await page.locator('[data-panel="camera"]').boundingBox())!;
  const shellBox = (await shell.boundingBox())!;
  expect(cam.width).toBeGreaterThan(shellBox.width * 0.9);
  // STOP and robot cards stay usable.
  await expect(
    page.getByRole("button", { name: /STOP/ }).first(),
  ).toBeVisible();
  await expect(page.locator(".map-robot-card").first()).toBeVisible();
  await shot(page, "swap");
  await swap.click();
  await expect(shell).not.toHaveAttribute("data-swap", "camera");
  await expect
    .poll(async () => (await canvas.boundingBox())!.width)
    .toBeGreaterThan(before.width * 0.9);
  expect(await handle!.evaluate((e) => e.isConnected)).toBe(true);
});
