import { test, expect } from "@playwright/test";
import { stubBackend, login } from "./backend-stub";
import { openStreams } from "./open-streams";
import { binary } from "./backend-stub";
import {
  AcquireLeaseResponseSchema,
  RenewLeaseResponseSchema,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import { StartSessionResponseSchema } from "../src/gen/orgcs/api/v1/team_service_pb";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchControlResponseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";

test("Swarm behaviour cards change the operator guide and retain Stop", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  await login(page);
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  // The Swarm section loads lazily: wait for its route before using its controls.
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  for (const [card, guide] of [
    ["Formation", "Formation guide"],
    ["Area coverage", "Area coverage guide"],
    ["Rendezvous / Surround", "Rendezvous guide"],
    ["Follow the leader", "Follow guide"],
  ]) {
    await page.getByRole("button", { name: card, exact: true }).click();
    await expect(
      page.getByRole("region", { name: guide, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Stop swarm", exact: true }),
    ).toBeVisible();
  }
  await expect(
    page.getByText("Choose the leader", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start swarm", exact: true }),
  ).toBeDisabled();
});

test("Swarm map switch shows the merged indoor map (empty until a merge) and back", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  await login(page);
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  // The Swarm section loads lazily: wait for its route before using its controls.
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  await page.getByRole("radio", { name: "Indoor map", exact: true }).click();
  const indoor = page.getByTestId("swarm-indoor-map");
  await expect(indoor).toBeVisible();
  await expect(
    indoor.getByText("No merged map yet", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("radio", { name: "Indoor map", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.mouse.move(0, 0);
  await page.screenshot({ path: "test-results/swarm-indoor.png" });
  await page.getByRole("radio", { name: "Outdoor map", exact: true }).click();
  await expect(indoor).toBeHidden();
  await expect(page.locator(".map-canvas")).toBeVisible();
});

test("Swarm picker shows why a robot is ineligible and disables it", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  await login(page);
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  // The Swarm section loads lazily: wait for its route before using its controls.
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  await page.getByRole("button", { name: /Swarm robots/ }).click();
  await expect(
    page.getByRole("checkbox", { name: "API ROBOT" }),
  ).toBeDisabled();
  await expect(
    page.getByText("A fresh valid position is required.", { exact: false }),
  ).toBeVisible();
});

test("Swarm coverage area vertices can be dragged", async ({ page }) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  await login(page);
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  // The Swarm section loads lazily: wait for its route before using its controls.
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  await page
    .getByRole("button", { name: "Area coverage", exact: true })
    .click();
  await page.getByRole("button", { name: "Draw search area" }).click();
  const canvas = page.locator(".maplibregl-canvas").first();
  for (const [x, y] of [
    [200, 80],
    [400, 80],
    [400, 160],
  ])
    await canvas.click({ position: { x, y } });
  const vertex = page.locator(".swarm-map-label.map-point-draggable").first();
  await expect(vertex).toHaveText("1");
  const b = (await vertex.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 50, b.y + b.height / 2 + 30, {
    steps: 6,
  });
  await page.mouse.up();
  // Markers are rebuilt from the store, so the new place is the stored one.
  const after = (await page
    .locator(".swarm-map-label.map-point-draggable")
    .first()
    .boundingBox())!;
  expect(Math.abs(after.x - b.x)).toBeGreaterThan(30);
  await expect(page.getByText("3 points")).toBeVisible();
});

test("Swarm points are not draggable while the swarm runs", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view", "mission.view", "mission.upload"], {
    ownerSubject: "user-test",
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: [
      {
        robotId: "g1",
        displayName: "G ONE",
        vehicleType: 1,
        lat: 21.0,
        lng: 105.0,
        missionCapable: true,
      },
      {
        robotId: "g2",
        displayName: "G TWO",
        vehicleType: 1,
        lat: 21.0,
        lng: 105.00002,
        missionCapable: true,
      },
    ],
  });
  const ids = ["g1", "g2"];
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
  // Control calls hang, so the swarm stays running after Confirm.
  await page.route(/ControlService\/(?!Watch)/, () => undefined);
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  // The Swarm section loads lazily: wait for its route before using its controls.
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  await page.getByRole("button", { name: /Swarm robots/ }).click();
  await page.getByRole("checkbox", { name: "G ONE" }).check();
  await page.getByRole("checkbox", { name: "G TWO" }).check();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Area coverage", exact: true })
    .click();
  await page.getByRole("button", { name: "Draw search area" }).click();
  const canvas = page.locator(".maplibregl-canvas").first();
  // Draw the area above the robots, symmetric, with the settings sheet collapsed: fixed pixels
  // broke when the map-first layout resized the map (GUI review D).
  await page.getByRole("button", { name: "Collapse settings panel" }).click();
  const robot = await page
    .getByText("G TWO · SIM", { exact: false })
    .boundingBox();
  const box = await canvas.boundingBox();
  const cx = robot!.x + robot!.width / 2 - box!.x;
  const cy = robot!.y - box!.y - 30;
  for (const [x, y] of [
    [cx - 100, cy - 170],
    [cx + 100, cy - 170],
    [cx, cy - 90],
  ])
    await canvas.click({ position: { x, y } });
  await page.getByRole("button", { name: "Expand settings panel" }).click();
  await page.getByRole("button", { name: "Finish area" }).click();
  const dots = page.locator(".swarm-map-label.map-point-draggable");
  await expect(dots).toHaveCount(3);
  await page.getByRole("button", { name: "Start swarm", exact: true }).click();
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page
    .getByRole("button", { name: "Confirm start swarm" })
    .click({ delay: 1100 });
  await expect(dots).toHaveCount(0);
  const label = page.getByLabel("Swarm area point 1");
  // Still on the map, but it takes no pointer: a drag there pans the map instead.
  await expect(label).toHaveCSS("pointer-events", "none");
  await expect(label).not.toHaveClass(/map-point-draggable/);
  await close();
});

const rig = (handlers = {}) =>
  [
    ["g1", 0],
    ["g2", -0.00004],
  ] as const;
async function followRig(page: import("@playwright/test").Page, handlers = {}) {
  const lease = (robotId: string) => ({
    lease: {
      leaseId: `L-${robotId}`,
      robotId,
      operatorId: "user-test",
      operatorName: "member",
      renewIntervalMs: 3000,
      expiresAt: {
        seconds: BigInt(Math.floor(Date.now() / 1000) + 30),
        nanos: 0,
      },
    },
    serverTimeUnixNs: BigInt(Date.now()) * 1_000_000n,
  });
  await stubBackend(page, ["robot.view", "mission.view", "control.command"], {
    ownerSubject: "user-test",
    controls: [5, 6, 7, 8, 9, 10],
    extraRobots: rig().map(([robotId, dLat], i) => ({
      robotId,
      displayName: i ? "G TWO" : "G ONE",
      vehicleType: 1,
      lat: 21.0 + dLat,
      lng: 105.0,
      missionCapable: true,
    })),
    handlers: {
      AcquireLease: (b: Buffer) =>
        binary(
          AcquireLeaseResponseSchema,
          lease(/g2/.test(String(b)) ? "g2" : "g1"),
        ),
      RenewLease: () => binary(RenewLeaseResponseSchema, lease("g1")),
      StartSession: () =>
        binary(StartSessionResponseSchema, { sessionId: "s-1" }),
      ...handlers,
    },
  });
  const msgs = rig().flatMap(([id, dLat]) => [
    binary(WatchTelemetryResponseSchema, {
      update: {
        case: "state",
        value: {
          robotId: id,
          freshness: 1,
          ageMs: 25n,
          state: {
            header: { robotId: id, sessionId: "test", sequence: 1n },
            position: { latitudeDeg: 21.0 + dLat, longitudeDeg: 105.0 },
            positionValid: true,
            battery: { availability: 1, percent: 80 },
            headingDeg: 0,
            quality: 3,
            mode: { mode: "MANUAL", operatingMode: 2, armed: true },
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
  // The Swarm section loads lazily: wait for its route before using its controls.
  await expect(page).toHaveURL(/multi-robot\/swarm/);
  await page.getByRole("button", { name: /Swarm robots/ }).click();
  await page.getByRole("checkbox", { name: "G ONE" }).check();
  await page.getByRole("checkbox", { name: "G TWO" }).check();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Follow the leader", exact: true })
    .click();
  await page.locator(".swarm-parameters select").selectOption("g1");
  return close;
}

test("Follow offers Manual and Mission leader options; Mission without an uploaded mission blocks Start", async ({
  page,
}) => {
  const close = await followRig(page);
  const group = page.getByRole("radiogroup", { name: "Leader option" });
  await expect(group.getByRole("radio", { name: "Manual" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "Start swarm", exact: true }),
  ).toBeEnabled();
  // The chosen option is visibly highlighted (bold), the other is not.
  const weight = (name: string) =>
    group
      .getByRole("radio", { name })
      .evaluate((el) => getComputedStyle(el).fontWeight);
  expect(Number(await weight("Manual"))).toBeGreaterThanOrEqual(700);
  expect(Number(await weight("Mission"))).toBeLessThan(700);
  await expect(
    page.getByText(
      "After Start swarm, the leader's control pad appears below.",
      {
        exact: false,
      },
    ),
  ).toBeVisible();
  await group.getByRole("radio", { name: "Mission" }).click();
  expect(Number(await weight("Mission"))).toBeGreaterThanOrEqual(700);
  await expect(
    page.getByText(
      "Upload a mission to the leader in Single robot → Missions first.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start swarm", exact: true }),
  ).toBeDisabled();
  await group.getByRole("radio", { name: "Manual" }).click();
  await expect(
    page.getByRole("button", { name: "Start swarm", exact: true }),
  ).toBeEnabled();
  await page.screenshot({ path: "test-results/swarm-follow-390.png" });
  await close();
});

test("Follow with a Manual leader shows the leader control pad while running", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const close = await followRig(page);
  // Mission calls hang, so the follower's first goal upload cannot fail the run before the pad is checked.
  await page.route(/MissionService\/(?!Watch)/, () => undefined);
  await page.getByRole("button", { name: "Start swarm", exact: true }).click();
  await expect(page.getByText("G ONE · Manual")).toBeVisible();
  await page.getByRole("checkbox", { name: "Area clear of people" }).check();
  await page.getByRole("checkbox", { name: "E-stop at hand" }).check();
  await page
    .getByRole("button", { name: "Confirm start swarm" })
    .click({ delay: 1100 });
  const pad = page.getByRole("region", { name: "Leader control" });
  await expect(
    pad.getByRole("region", { name: "Keyboard teleoperation" }),
  ).toBeVisible();
  for (const name of ["Hold to move forward", "Hold to move backward"])
    await expect(pad.getByRole("button", { name })).toBeVisible();
  await expect(
    pad.getByRole("button", { name: /Hold to (turn|curve) left/ }),
  ).toBeVisible();
  await expect(
    pad.getByRole("button", { name: /Hold to (turn|curve) right/ }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/swarm-follow-pad-390.png" });
  await close();
});
