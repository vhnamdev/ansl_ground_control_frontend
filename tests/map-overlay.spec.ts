import { test, expect, type Page } from "@playwright/test";
import { GetMissionVersionResponseSchema } from "../src/gen/orgcs/api/v1/mission_service_pb";
import { stubBackend, login, binary, type StubOptions } from "./backend-stub";
import { MissionRunState } from "../src/gen/orgcs/urp/v1/mission_pb";
import { openStreams, connectedStreamMessages } from "./open-streams";

const viewer = ["robot.view", "media.view", "alert.view", "mission.view"];
// Main robot (API ROBOT, UGV at 21.029,105.853) runs mission m-1 v2, at item 1.
const mission: StubOptions = {
  mission: {
    missionId: "m-1",
    version: 2,
    state: 3,
    currentIndex: 1,
    totalItems: 3,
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
              {
                kind: 1,
                position: { latitudeDeg: 21.0292, longitudeDeg: 105.853 },
              },
              {
                kind: 1,
                position: { latitudeDeg: 21.0294, longitudeDeg: 105.8533 },
                acceptanceRadiusM: 3,
              },
              {
                kind: 1,
                position: { latitudeDeg: 21.0291, longitudeDeg: 105.8536 },
              },
            ],
            defaults: { speedMps: 1, acceptanceRadiusM: 2 },
          },
        },
      }),
  },
};

async function tiles(page: Page) {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      path: "tests/fixtures/map-tile.png",
      headers: { "access-control-allow-origin": "*" },
    }),
  );
}

test("live mission overlays clear when a mission completes or aborts and return for a new upload", async ({
  page,
}) => {
  await tiles(page);
  const progress = { ...mission.mission!, state: MissionRunState.ACTIVE };
  const mode = { mode: "AUTO", operatingMode: 3, armed: true };
  await stubBackend(page, viewer, { ...mission, mission: progress });
  const closeStreams = await openStreams(
    page,
    connectedStreamMessages([
      {
        robotId: "api-ugv",
        freshness: 1,
        ageMs: 0n,
        state: {
          mission: progress,
          mode,
          quality: 3,
          positionValid: true,
          position: { latitudeDeg: 21.029, longitudeDeg: 105.853 },
        },
      },
    ]),
  );
  try {
    await login(page);
    const pins = page.locator('.map-wp[data-robot="api-ugv"]');
    await expect(pins).toHaveCount(3);
    await expect(page.locator('.map-goal[data-robot="api-ugv"]')).toHaveCount(
      1,
    );
    progress.state = MissionRunState.PAUSED;
    await expect(pins).toHaveCount(3);
    // COMPLETED and ABORTED drop the run at once; FAILED waits for the disarm.
    for (const state of [MissionRunState.COMPLETED, MissionRunState.ABORTED]) {
      mode.armed = true;
      progress.state = MissionRunState.ACTIVE;
      await expect(pins).toHaveCount(3);
      progress.state = state;
      await expect(pins).toHaveCount(0);
      await expect(page.locator('.map-goal[data-robot="api-ugv"]')).toHaveCount(
        0,
      );
    }
    mode.armed = true;
    progress.state = MissionRunState.FAILED;
    await expect(pins).toHaveCount(3);
    mode.armed = false;
    await expect(pins).toHaveCount(0);
    for (const state of [MissionRunState.UPLOADED, MissionRunState.IDLE]) {
      progress.state = state;
      await expect(pins).toHaveCount(3);
      await expect(page.locator('.map-goal[data-robot="api-ugv"]')).toHaveCount(
        1,
      );
    }
  } finally {
    await closeStreams();
  }
});

test("operator STOP removes the run's waypoints; a new upload of the same version brings them back", async ({
  page,
}) => {
  await tiles(page);
  const progress = { ...mission.mission!, state: MissionRunState.ACTIVE };
  await stubBackend(page, [...viewer, "control.stop", "fleet.maintain"], {
    ...mission,
    mission: progress,
  });
  const closeStreams = await openStreams(
    page,
    connectedStreamMessages([
      {
        robotId: "api-ugv",
        freshness: 1,
        ageMs: 0n,
        state: {
          mission: progress,
          mode: { mode: "AUTO", operatingMode: 3, armed: true },
          quality: 3,
          positionValid: true,
          position: { latitudeDeg: 21.029, longitudeDeg: 105.853 },
        },
      },
    ]),
  );
  try {
    await login(page);
    const pins = page.locator('.map-wp[data-robot="api-ugv"]');
    await expect(pins).toHaveCount(3);
    await page
      .getByRole("toolbar", { name: "Map overlays" })
      .getByRole("button", { name: "Health", exact: true })
      .click();
    await page.getByRole("button", { name: "STOP · network command" }).click();
    await expect(pins).toHaveCount(0);
    progress.state = MissionRunState.UPLOADED;
    await expect(pins).toHaveCount(3);
  } finally {
    await closeStreams();
  }
});

test("each robot has its own color: marker, speed label, home and goal markers, robot cards", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, viewer, {
    ...mission,
    extraRobots: [
      {
        robotId: "api-usv",
        displayName: "API BOAT",
        lat: 21.0285,
        lng: 105.8538,
        speed: 1.25,
      },
    ],
  });
  await login(page);
  const markers = page.locator(".robot-map-marker");
  await expect(markers).toHaveCount(2);
  const colorOf = (i: number) =>
    markers
      .nth(i)
      .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--marker"));
  const [c0, c1] = [await colorOf(0), await colorOf(1)];
  expect(c0).not.toBe("");
  expect(c0).not.toBe(c1);
  await expect(
    page.locator(".marker-speed").filter({ hasText: "1.3 m/s" }),
  ).toHaveCount(1);
  await expect(
    page.locator(".marker-speed").filter({ hasText: "0.5 m/s" }),
  ).toHaveCount(1);

  const ugvColor = await page
    .locator('.robot-map-marker[data-robot="api-ugv"]')
    .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--marker"));
  const home = page.locator('.map-home[data-robot="api-ugv"]');
  const goal = page.locator('.map-goal[data-robot="api-ugv"]');
  await expect(home).toHaveText("H");
  await expect(goal).toHaveClass(/map-wp/);
  expect(
    await home.evaluate((el) =>
      (el as HTMLElement).style.getPropertyValue("--marker"),
    ),
  ).toBe(ugvColor);
  expect(
    await goal.evaluate((el) =>
      (el as HTMLElement).style.getPropertyValue("--marker"),
    ),
  ).toBe(ugvColor);

  const cards = page.locator(".map-robot-card");
  // Robot cards are available in the live map by default.
  await expect(cards).toHaveCount(2);
  await page.getByRole("button", { name: "Fullscreen map" }).click();
  // Expanded: the map fills the window and the robot cards sit on it.
  const shell = await page.locator(".map-shell").boundingBox();
  const vp = page.viewportSize()!;
  expect(shell!.width).toBeGreaterThan(vp.width * 0.95);
  expect(shell!.height).toBeGreaterThan(vp.height * 0.85);
  await expect(cards).toHaveCount(2);
  // GNSS detail lives in the card's expanded row (GUI review E).
  await cards
    .filter({ hasText: "API ROBOT" })
    .getByRole("button", { name: "Expand" })
    .click();
  await expect(cards.filter({ hasText: "API ROBOT" })).toContainText("12 sats");
  await expect(cards.filter({ hasText: "API BOAT" })).toContainText("MISSION");
  await cards
    .filter({ hasText: "API BOAT" })
    .getByRole("button", { name: "Select API BOAT" })
    .click();
  await expect(cards.filter({ hasText: "API BOAT" })).toHaveClass(/selected/);

  // Cards can be hidden from the map controls.
  await page.getByRole("button", { name: "Robot list", exact: true }).click();
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: "Robot list", exact: true }).click();
  await expect(cards).toHaveCount(2);
  // Escape restores app chrome; the live map retains its panels.
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(2);
  // Back in the normal layout, the side panel shows the robot picked on the map.
  await expect(page.getByRole("heading", { name: "API BOAT" })).toBeVisible();
});

test("a robot without a GPS fix has no marker but keeps its card, marked No GPS", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, viewer, {
    extraRobots: [
      {
        robotId: "api-indoor",
        displayName: "INDOOR ROVER",
        lat: 0,
        lng: 0,
        valid: false,
      },
    ],
  });
  await login(page);
  await expect(page.locator(".map-robot-card")).toHaveCount(2);
  await page.getByRole("button", { name: "Fullscreen map" }).click();
  await expect(page.locator(".map-robot-card")).toHaveCount(2);
  await expect(
    page.locator('.robot-map-marker[data-robot="api-indoor"]'),
  ).toHaveCount(0);
  const rover = page
    .locator(".map-robot-card")
    .filter({ hasText: "INDOOR ROVER" });
  await rover.getByRole("button", { name: "Expand" }).click();
  await expect(rover).toContainText("No GPS");
});

test("robot markers show a top-view glyph per type rotated by telemetry heading", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, viewer, {
    ...mission,
    extraRobots: [
      {
        robotId: "api-usv",
        displayName: "API BOAT",
        vehicleType: 3,
        lat: 21.0285,
        lng: 105.8538,
        speed: 1.25,
        heading: 180,
      },
      {
        robotId: "api-nohead",
        displayName: "NO HEADING",
        vehicleType: 2,
        lat: 21.0283,
        lng: 105.8522,
        heading: NaN,
      },
      {
        robotId: "api-uav",
        displayName: "API UAV",
        vehicleType: 2,
        lat: 21.0297,
        lng: 105.8525,
        speed: 4,
        heading: 270,
      },
    ],
  });
  await login(page);
  const marker = (id: string) =>
    page.locator(`.robot-map-marker[data-robot="${id}"]`);
  await expect(page.locator(".robot-map-marker svg[data-glyph]")).toHaveCount(
    4,
  );
  await expect(marker("api-usv")).toHaveAttribute("data-heading", "180");
  await expect(marker("api-uav")).toHaveAttribute("data-heading", "270");
  await expect(marker("api-uav").locator(".marker-core")).toHaveCSS(
    "transform",
    /matrix\(-?0, -1, 1, -?0/,
  );
  const unknown = marker("api-nohead");
  await expect(unknown).toHaveClass(/marker-nohead/);
  await expect(unknown.locator(".marker-heading")).toBeHidden();
  await expect(marker("api-usv").locator(".marker-heading")).toBeVisible();
});
