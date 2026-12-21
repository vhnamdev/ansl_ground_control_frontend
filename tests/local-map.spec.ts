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

/** `mode.map` decides what WatchLocalMap sends: frames, nothing, or silence after a while. */
async function openFixture(page: Page, mode: { map: "frames" | "none" }) {
  await stubBackend(page, member, { ownerSubject: "user-test" });
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    enabled: true,
    connectivity: 2,
    ownerSubject: "user-test",
    identity: { simulated: false, adapterName: "ROS 2" },
  });
  let tick = 0;
  return openStreams(page, () => ({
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
          state: { quality: DataQuality.MEASURED, headingDeg: 0 },
        },
      },
    }),
    ...(mode.map === "frames"
      ? {
          WatchLocalMap: localMapMessage(
            robot.robotId,
            { xM: 0.5 + tick++ * 0.1, yM: 0.5, yawRad: 0.5 },
            // Alternate by time, not by call count: the factory runs once per stream
            // request, so a call-count modulo can lock onto pose-only frames.
            { grid: Math.floor(Date.now() / 700) % 2 === 0, mapSeq: 7 },
          ),
        }
      : {}),
  }));
}

// Owner 2026-12-12: live SLAM is shown only on Multi-robot → SLAM (one tile per robot).
const openPanel = async (page: Page) => {
  await login(page, "member1");
  await page.getByRole("button", { name: "Multi-robot", exact: true }).click();
  await page.getByRole("radio", { name: "SLAM", exact: true }).click();
  // The settings sheet covers the right edge of the tiles; fold it away.
  await page.getByRole("button", { name: "Collapse settings panel" }).click();
  return page.locator('[data-testid="indoor-tile"][data-robot="api-ugv"]');
};

test("indoor map renders the grid, stats and a moving robot pose", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const close = await openFixture(page, { map: "frames" });
  try {
    const panel = await openPanel(page);
    const canvas = panel.getByRole("img", { name: "SLAM map" });
    await expect(canvas).toHaveAttribute("data-state", "live");
    await expect(canvas).toHaveAttribute("data-map-seq", "7");
    await expect(panel.getByTestId("slam-stats")).toContainText(
      "4.0×2.0 m · 0.10 m/cell · seq 7",
    );
    const pose = async () => (await canvas.getAttribute("data-pose")) ?? "";
    const first = await pose();
    await expect.poll(pose).not.toBe(first);
    // Pose-only frames must not drop the grid.
    await expect(canvas).toHaveAttribute("data-map-seq", "7");
    // Occupied wall pixels (strong colour) exist on the canvas.
    const painted = await canvas.evaluate((el: HTMLCanvasElement) => {
      const data = el
        .getContext("2d")!
        .getImageData(0, 0, el.width, el.height).data;
      const seen = new Set<string>();
      for (let i = 0; i < data.length; i += 4 * 97)
        seen.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
      return seen.size;
    });
    expect(painted).toBeGreaterThan(3);

    // Wheel zoom and drag pan keep it alive; reset and follow are operable.
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -300);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 40, { steps: 4 });
    await page.mouse.up();
    await panel.getByRole("button", { name: "Follow robot" }).click();
    await expect(
      panel.getByRole("button", { name: "Follow robot" }),
    ).toHaveAttribute("aria-pressed", "true");
    await panel.getByRole("button", { name: "Reset view" }).click();
    await expect(
      panel.getByRole("button", { name: "Follow robot" }),
    ).toHaveAttribute("aria-pressed", "false");

    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await panel.screenshot({
        path: `test-results/ui-review/indoor-map-${scheme}.png`,
      });
    }
    expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  } finally {
    await close();
  }
});

test("indoor map turns stale when frames stop", async ({ page }) => {
  const mode = { map: "frames" as "frames" | "none" };
  const close = await openFixture(page, mode);
  try {
    const panel = await openPanel(page);
    const canvas = panel.getByRole("img", { name: "SLAM map" });
    await expect(canvas).toHaveAttribute("data-state", "live");
    mode.map = "none";
    await expect(canvas).toHaveAttribute("data-state", "stale", {
      timeout: 8000,
    });
    await expect(panel).toContainText("Stale");
  } finally {
    await close();
  }
});

test("indoor map shows an empty state without SLAM data", async ({ page }) => {
  const close = await openFixture(page, { map: "none" });
  try {
    const panel = await openPanel(page);
    // A robot without a frame has no visible tile; the SLAM view says so.
    await expect(panel).toBeHidden();
    await expect(
      page.getByText("No robot is sending a SLAM map"),
    ).toBeVisible();
  } finally {
    await close();
  }
});
