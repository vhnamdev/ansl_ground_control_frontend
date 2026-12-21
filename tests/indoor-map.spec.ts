import { test, expect, type Page } from "@playwright/test";
import { create } from "@bufbuild/protobuf";
import { binary, localMapMessage, login, stubBackend } from "./backend-stub";
import { openStreams } from "./open-streams";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  RobotSchema,
  WatchFleetResponseSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { DataQuality } from "../src/gen/orgcs/urp/v1/common_pb";

const member = ["robot.view", "media.view", "mission.view"];

const real = (robotId: string, displayName: string, connectivity = 2) =>
  create(RobotSchema, {
    robotId,
    displayName,
    vehicleType: 1,
    enabled: true,
    connectivity,
    ownerSubject: "user-test",
    identity: { simulated: false, adapterName: "ROS 2" },
  });

/** Real robots r1..rN stream fleet/telemetry in turn; `slam` lists those that send a SLAM map. */
async function openFixture(
  page: Page,
  o: {
    count: number;
    slam?: number;
    hideSimulated?: boolean;
    satellites?: Record<string, number>;
    onOpen?: (method: string, active: number) => void;
  },
) {
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    hideSimulated: o.hideSimulated,
    extraRobots: o.hideSimulated
      ? [{ robotId: "sim-1", displayName: "SIM ONE", lat: 21, lng: 105 }]
      : undefined,
  });
  const robots = Array.from({ length: o.count }, (_, i) =>
    i === 0 ? real("api-ugv", "API ROBOT") : real(`r${i + 1}`, `REAL ${i + 1}`),
  );
  const slam = o.slam ?? o.count;
  const turns = new Map<string, number>();
  let tick = 0;
  return openStreams(
    page,
    (method, robotId) => {
      const turn = turns.get(method ?? "") ?? 0;
      turns.set(method ?? "", turn + 1);
      const robot = robots[turn % robots.length];
      const index =
        robotId === "api-ugv" ? 1 : robotId ? Number(robotId.slice(1)) : 0;
      return {
        WatchFleet: binary(WatchFleetResponseSchema, {
          event: { case: "upsert", value: robot },
        }),
        WatchTelemetry: binary(WatchTelemetryResponseSchema, {
          update: {
            case: "state",
            value: {
              robotId: robot.robotId,
              freshness: 1,
              ageMs: 0n,
              state: {
                quality: DataQuality.MEASURED,
                headingDeg: 0,
                positionValid: true,
                satellites: o.satellites?.[robot.robotId],
              },
            },
          },
        }),
        ...(method === "WatchLocalMap" && index >= 1 && index <= slam
          ? {
              WatchLocalMap: localMapMessage(
                robotId!,
                { xM: index * 100 + tick++ * 0.1, yM: 0.5, yawRad: 0.5 },
                { grid: true, mapSeq: 7 },
              ),
            }
          : {}),
      };
    },
    o.onOpen ? { onOpen: o.onOpen } : undefined,
  );
}

const switchTo = (
  page: Page,
  name: "Indoor map" | "Outdoor map" | "Draw map" | "SLAM",
) => page.getByRole("radio", { name, exact: true }).click();

// Live SLAM tiles live on Multi-robot → SLAM (owner 2026-12-12).
const openSlam = async (page: Page) => {
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await switchTo(page, "SLAM");
};

test("indoor switch shows one live tile per robot, follows poses, and switching back restores the map", async ({
  page,
}) => {
  let mergeRequests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/MergeLocalMaps")) mergeRequests++;
  });
  const close = await openFixture(page, { count: 2 });
  try {
    await login(page, "member1");
    await expect(page.locator(".map-canvas")).toBeVisible();
    await openSlam(page);
    const tiles = page.getByTestId("indoor-tile").filter({ visible: true });
    // One stream slot (5-stream limit): the second robot's tile appears on the next rotation.
    await expect(tiles).toHaveCount(2, { timeout: 15_000 });
    await expect(page.getByTestId("merge-view")).toBeHidden();
    expect(mergeRequests).toBe(0);
    await expect(page.getByText("No robot is sending a SLAM map")).toBeHidden();
    await expect(page.locator(".map-canvas")).toBeHidden();
    for (const id of ["api-ugv", "r2"]) {
      const canvas = page
        .locator(`[data-testid="indoor-tile"][data-robot="${id}"]`)
        .getByRole("img", { name: "SLAM map" });
      await expect(canvas).toHaveAttribute("data-state", "live", {
        timeout: 15_000,
      });
      const pose = async () => (await canvas.getAttribute("data-pose")) ?? "";
      const first = await pose();
      await expect.poll(pose, { timeout: 15_000 }).not.toBe(first);
    }
    // Each tile shows its own robot's pose (x starts at 100 per robot index).
    const x = async (id: string) =>
      Number(
        (await page
          .locator(`[data-testid="indoor-tile"][data-robot="${id}"] canvas`)
          .getAttribute("data-pose"))!.split(",")[0],
      );
    expect(await x("api-ugv")).toBeLessThan(150);
    expect(await x("r2")).toBeGreaterThanOrEqual(150);
    // Clicking a tile selects that robot.
    // The floating Control panel can cover a tile, so deliver the pointer event directly.
    await page
      .locator('[data-testid="indoor-tile"][data-robot="r2"]')
      .dispatchEvent("pointerdown");
    await expect(
      page.locator('[data-testid="indoor-tile"][data-robot="r2"]'),
    ).toHaveAttribute("data-selected", "true");
    await page.screenshot({ path: "test-results/indoor-two.png" });
    // Owner rule: Merge stays locked until a team run has been stopped; nothing is requested.
    await expect(
      page.getByRole("button", { name: "Merge maps", exact: true }),
    ).toBeDisabled();
    expect(mergeRequests).toBe(0);
    // The outdoor map comes back unchanged.
    await switchTo(page, "Outdoor map");
    await expect(page.getByTestId("indoor-tiles")).toBeHidden();
    await expect(page.locator(".map-canvas")).toBeVisible();
    // The choice persists across reloads.
    await switchTo(page, "SLAM");
    await page.reload();
    await expect(
      page.getByRole("radio", { name: "SLAM", exact: true }),
    ).toHaveAttribute("aria-checked", "true");
  } finally {
    await close();
  }
});

test("Single robot Indoor map shows only the merged map, never live SLAM", async ({
  page,
}) => {
  const close = await openFixture(page, { count: 2 });
  try {
    await login(page, "member1");
    await expect(
      page.getByRole("radio", { name: "SLAM", exact: true }),
    ).toHaveCount(0);
    await switchTo(page, "Indoor map");
    await expect(page.getByTestId("merged-indoor-map")).toBeVisible();
    await expect(
      page.getByText("No indoor map yet: it appears after SLAM"),
    ).toBeVisible();
    await expect(
      page.getByTestId("indoor-tile").filter({ visible: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Indoor map", exact: true }),
    ).toHaveCount(0);
  } finally {
    await close();
  }
});

test("draw map shows the satellite map beside every robot's live map, GPS or not", async ({
  page,
}) => {
  const close = await openFixture(page, {
    count: 3,
    satellites: { "api-ugv": 14, r2: 12, r3: 0 },
  });
  try {
    await login(page, "member1");
    await switchTo(page, "Draw map");
    await expect(page.locator(".map-canvas")).toBeVisible();
    await expect(
      page.getByTestId("indoor-tile").filter({ visible: true }),
    ).toHaveCount(3, { timeout: 15_000 }); // third robot streams on the next rotation
    const map = (await page.locator(".map-canvas").boundingBox())!;
    const tiles = (await page.getByTestId("indoor-tiles").boundingBox())!;
    expect(map.x + map.width).toBeLessThanOrEqual(tiles.x + 1);
  } finally {
    await close();
  }
});

test("indoor tiles stay within the stream budget, even with more robots than live slots", async ({
  page,
}) => {
  let most = 0;
  const close = await openFixture(page, {
    count: 5,
    onOpen: (_m, active) => {
      most = Math.max(most, active);
    },
  });
  try {
    await login(page, "member1");
    await openSlam(page);
    await expect(
      page.getByTestId("indoor-tile").filter({ visible: true }).first(),
    ).toBeVisible();
    // The grid rotates through robots; wait for every robot to have been live once.
    await expect(
      page.getByTestId("indoor-tile").filter({ visible: true }),
    ).toHaveCount(5, { timeout: 30_000 });
    await page.screenshot({ path: "test-results/indoor-five.png" });
    // 4 base streams (fleet, alerts, control, telemetry) + 1 tile stream: project limit of 5 per host.
    expect(most).toBeLessThanOrEqual(5);
  } finally {
    await close();
  }
});

test("indoor map without any SLAM sender shows the empty state", async ({
  page,
}) => {
  const close = await openFixture(page, { count: 1, slam: 0 });
  try {
    await login(page, "member1");
    await openSlam(page);
    await expect(
      page.getByText("No robot is sending a SLAM map"),
    ).toBeVisible();
    await expect(
      page.getByTestId("indoor-tile").filter({ visible: true }),
    ).toHaveCount(0);
  } finally {
    await close();
  }
});

test("simulated robots are hidden on the Robots page, Control list and mission pages", async ({
  page,
}) => {
  const close = await openFixture(page, { count: 1, hideSimulated: true });
  try {
    await login(page, "member1");
    const fleet = page.locator(".fleet-panel");
    await expect(fleet.getByText("API ROBOT")).toHaveCount(1);
    await expect(fleet.getByText("SIM ONE")).toHaveCount(0);
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    const overview = page.locator(".overview-robots");
    await expect(overview.getByText("API ROBOT")).toBeVisible();
    await expect(overview.getByText("SIM ONE")).toHaveCount(0);
    await page.getByRole("button", { name: "Missions", exact: true }).click();
    await expect(page.getByText("SIM ONE")).toHaveCount(0);
    const registry = page.getByRole("table");
    await page.getByRole("button", { name: "Robots", exact: true }).click();
    await expect(registry.getByText("API ROBOT")).toBeVisible();
    await expect(registry.getByText("SIM ONE")).toHaveCount(0);
    // No page offers an opt-in any more (simulated robots are never shown to the operator).
    await expect(
      page.getByRole("checkbox", { name: /simulated robots/ }),
    ).toHaveCount(0);
  } finally {
    await close();
  }
});
