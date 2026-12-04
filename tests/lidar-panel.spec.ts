import { test, expect, type Page } from "@playwright/test";
import { binary, login, stubBackend } from "./backend-stub";
import { openStreams } from "./open-streams";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { WatchLidarResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  RobotSchema,
  WatchFleetResponseSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { create } from "@bufbuild/protobuf";
import { OpenCameraSessionResponseSchema } from "../src/gen/orgcs/api/v1/media_service_pb";
import { DataQuality } from "../src/gen/orgcs/urp/v1/common_pb";

const member = ["robot.view", "media.view", "mission.view"];
const cameraCapability = [{ cameraId: "front", name: "Front camera" }];

function lidarPoints(...points: [number, number][]) {
  const data = Buffer.alloc(points.length * 4);
  points.forEach(([x, y], index) => {
    data.writeInt16LE(x, index * 4);
    data.writeInt16LE(y, index * 4 + 2);
  });
  return data;
}

async function openLidarFixture(
  page: Page,
  withFrame: boolean,
  options: {
    cameraSession?: boolean;
    activity?: Parameters<typeof openStreams>[2];
  } = {},
) {
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    cameras: options.cameraSession ? cameraCapability : undefined,
    capabilities: {
      cameras: cameraCapability,
      missions: { supported: true, itemKinds: [1] },
    },
    handlers: options.cameraSession
      ? {
          OpenCameraSession: () =>
            binary(OpenCameraSessionResponseSchema, {
              livekitUrl: "ws://127.0.0.1:9",
              room: "test-room",
              token: "test-token",
              publisherIdentity: "api-ugv",
            }),
        }
      : undefined,
  });
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: 2,
    ownerSubject: "user-test",
    identity: { simulated: false, adapterName: "ROS 2" },
    capabilities: {
      cameras: cameraCapability,
      missions: { supported: true, itemKinds: [1] },
    },
  });
  return openStreams(
    page,
    () => {
      const now = Date.now();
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
                headingDeg: 123,
              },
            },
          },
        }),
        ...(withFrame
          ? {
              WatchLidar: binary(WatchLidarResponseSchema, {
                robotId: robot.robotId,
                receivedAt: {
                  seconds: BigInt(Math.floor(now / 1000)),
                  nanos: (now % 1000) * 1_000_000,
                },
                scan: {
                  rangeMaxM: 20,
                  sourcePoints: 96,
                  pointsXyCm: lidarPoints([50, 0], [250, -50], [400, 125]),
                },
              }),
            }
          : {}),
      };
    },
    options.activity,
  );
}

test("backend navigation through Missions and expanded Control has no render loop", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  const close = await openLidarFixture(page, true);
  try {
    await login(page, "member1");
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Missions", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Mission planning", exact: true }),
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Live operations", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Fullscreen map", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Exit fullscreen", exact: true }),
    ).toBeVisible();
    expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  } finally {
    await close();
  }
});

test("expanded-map toolbar toggles overlays, closes LiDAR, and persists per viewer", async ({
  page,
}) => {
  const active = new Map<string, number>();
  const close = await openLidarFixture(page, true, {
    activity: {
      onOpen(method) {
        active.set(method, (active.get(method) ?? 0) + 1);
      },
      onClose(method) {
        active.set(method, Math.max(0, (active.get(method) ?? 1) - 1));
      },
    },
  });
  try {
    await login(page, "member1");

    const cameraToggle = page.getByRole("button", {
      name: "Camera",
      exact: true,
    });
    const lidarToggle = page.getByRole("button", {
      name: "LiDAR",
      exact: true,
    });
    const cardsToggle = page.getByRole("button", {
      name: "Robot list",
      exact: true,
    });
    await expect(cameraToggle).toHaveAttribute("aria-pressed", "true");
    await expect(lidarToggle).toHaveAttribute("aria-pressed", "true");
    await expect(cardsToggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".map-camera-overlay")).toBeVisible();
    await expect(page.locator(".map-lidar-overlay")).toBeVisible();
    await expect(page.locator(".map-robot-cards")).toBeVisible();
    await expect.poll(() => active.get("WatchLidar") ?? 0).toBe(1);

    await cameraToggle.click();
    await lidarToggle.click();
    await cardsToggle.click();
    await expect(page.locator(".map-camera-overlay")).toHaveCount(0);
    await expect(page.locator(".map-lidar-overlay")).toHaveCount(0);
    await expect(page.locator(".map-robot-cards")).toHaveCount(0);
    await expect.poll(() => active.get("WatchLidar") ?? 0).toBe(0);

    await page.reload();
    await expect(
      page.getByRole("button", { name: "Camera", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(
      page.getByRole("button", { name: "LiDAR", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(
      page.getByRole("button", { name: "Robot list", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".map-camera-overlay")).toHaveCount(0);
    await expect(page.locator(".map-lidar-overlay")).toHaveCount(0);
    await expect(page.locator(".map-robot-cards")).toHaveCount(0);
  } finally {
    await close();
  }
});

test("expanded camera and LiDAR keep streams below the HTTP/1.1 connection limit", async ({
  page,
}) => {
  let maximumOpenStreams = 0;
  const close = await openLidarFixture(page, true, {
    cameraSession: true,
    activity: {
      onOpen(_method, count) {
        maximumOpenStreams = Math.max(maximumOpenStreams, count);
      },
    },
  });
  try {
    const cameraSession = page.waitForResponse(
      (response) =>
        response.url().endsWith("/OpenCameraSession") && response.ok(),
    );
    await login(page, "member1");
    for (const name of [
      "Health",
      "Fleet missions",
      "Mission progress & Events",
    ]) {
      await page
        .getByRole("toolbar", { name: "Map overlays" })
        .getByRole("button", { name, exact: true })
        .click();
    }
    await expect(page.locator(".map-camera-overlay")).toBeVisible();
    await expect(page.locator(".map-lidar-overlay")).toBeVisible();
    await cameraSession;
    expect(maximumOpenStreams).toBeLessThanOrEqual(5);
  } finally {
    await close();
  }
});

test("expanded UGV map shows live LiDAR proximity and heading", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const close = await openLidarFixture(page, true);
  try {
    await login(page, "member1");
    await expect(page.locator(".map-lidar-overlay")).toBeVisible();
    const panel = page.getByRole("region", { name: "LiDAR scan" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("3 pts");
    await expect(panel).toContainText("HDG 123°");
    const radar = panel.getByRole("img", { name: /LiDAR proximity alert/ });
    await expect(radar).toHaveAttribute("data-proximity-state", "alert");
    await expect(radar).toHaveAttribute("data-nearest-front", "0.5");
    await panel.screenshot({
      path: "test-results/ui-review/lidar-proximity.png",
    });
    expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  } finally {
    await close();
  }
});

test("expanded UGV map reports missing LiDAR frames", async ({ page }) => {
  const close = await openLidarFixture(page, false);
  try {
    await login(page, "member1");
    await expect(
      page.getByRole("region", { name: "LiDAR scan" }),
    ).toContainText("No LiDAR data");
  } finally {
    await close();
  }
});

test("expanded map fills the viewport and keeps draggable overlays apart and persisted", async ({
  page,
}) => {
  const close = await openLidarFixture(page, true);
  try {
    await login(page, "member1");
    await page.getByRole("button", { name: "Fullscreen map" }).click();

    const expanded = page.locator(".operations-layout.map-expanded");
    const viewport = page.viewportSize()!;
    const expandedBox = (await expanded.boundingBox())!;
    expect(expandedBox.x).toBeCloseTo(0, 0);
    expect(expandedBox.y).toBeCloseTo(0, 0);
    expect(expandedBox.width).toBeCloseTo(viewport.width, 0);
    expect(expandedBox.height).toBeCloseTo(viewport.height, 0);

    const camera = page.locator(".map-camera-overlay");
    const lidar = page.locator(".map-lidar-overlay");
    await expect(camera).toContainText("No available camera");
    // Fullscreen resize is asynchronous. Require the final rectangles to stay
    // apart rather than sampling before ResizeObserver has placed the windows.
    await expect
      .poll(async () => {
        const cameraBox = (await camera.boundingBox())!;
        const lidarBox = (await lidar.boundingBox())!;
        return (
          cameraBox.x < lidarBox.x + lidarBox.width &&
          cameraBox.x + cameraBox.width > lidarBox.x &&
          cameraBox.y < lidarBox.y + lidarBox.height &&
          cameraBox.y + cameraBox.height > lidarBox.y
        );
      })
      .toBe(false);
    const lidarBox = (await lidar.boundingBox())!;

    const handle = page.getByLabel("Move LiDAR panel");
    const handleBox = (await handle.boundingBox())!;
    await page.mouse.move(
      handleBox.x + handleBox.width / 2,
      handleBox.y + handleBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      handleBox.x + handleBox.width / 2 + 120,
      handleBox.y + 60,
      { steps: 5 },
    );
    await page.mouse.up();
    const moved = (await lidar.boundingBox())!;
    expect(moved.x).toBeGreaterThan(lidarBox.x + 50);

    await page.reload();
    await page.getByRole("button", { name: "Fullscreen map" }).click();
    await expect
      .poll(async () => {
        const restored = (await page
          .locator(".map-lidar-overlay")
          .boundingBox())!;
        return Math.max(
          Math.abs(restored.x - moved.x),
          Math.abs(restored.y - moved.y),
        );
      })
      .toBeLessThan(0.5);
  } finally {
    await close();
  }
});
