import { test, expect, type Page } from "@playwright/test";
import { stubBackend, login } from "./backend-stub";
import { openStreams, connectedStreamMessages } from "./open-streams";

// GUI review 2026-12, batch 1: D map-first planning pages, E robot cards, F status strip,
// G fleet dock, K empty states, L text size and presentation mode.
const SHOTS =
  "/tmp/claude-1000/-home-ansl-hoang-nam-workplace-ansl-ground-control/deeb1a1a-fe82-4e28-adae-f2a8d9adedc6/scratchpad/gui-review/shots";
const perms = [
  "robot.view",
  "media.view",
  "alert.view",
  "mission.view",
  "control.stop",
  "fleet.maintain",
];
const driver = [
  ...perms,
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
  {
    robotId: "api-boat",
    displayName: "API BOAT",
    vehicleType: 2,
    lat: 21.0285,
    lng: 105.8525,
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
    await page.screenshot({ path: `${SHOTS}/batch1-${name}-${w}.png` });
  }
}

test("D+E: planning pages are map-first, the sheet collapses and is remembered, cards show", async ({
  page,
}) => {
  await tiles(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await stubBackend(page, perms, { extraRobots: extra });
  await login(page);
  const vp = page.viewportSize()!;
  for (const nav of ["Missions", "Multi-robot"]) {
    await page.getByRole("button", { name: nav, exact: true }).click();
    const map = page.locator(".map-shell");
    await expect(map).toBeVisible();
    // Fleet column hidden; the map takes the work area (rail 84 px + padding).
    await expect(page.locator(".fleet-wrapper")).toBeHidden();
    const box = (await map.boundingBox())!;
    expect(box.width).toBeGreaterThan(vp.width - 140);
    expect(box.height).toBeGreaterThan(vp.height * 0.78);
    await expect(page.locator(".map-robot-card")).toHaveCount(3);
    await expect(page.locator(".plan-sheet.open")).toBeVisible();
    await shot(page, nav === "Missions" ? "missions" : "team");
    await page.setViewportSize({ width: 1920, height: 1080 });
  }
  const toggle = page.getByRole("button", { name: "Collapse settings panel" });
  await toggle.click();
  await expect(page.locator(".plan-sheet.closed")).toHaveCount(1);
  await shot(page, "team-sheet-closed");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.reload();
  await expect(page.locator(".plan-sheet.closed")).toHaveCount(1);
  await page.getByRole("button", { name: "Expand settings panel" }).click();
  await expect(page.locator(".plan-sheet.open")).toHaveCount(1);
  // Swarm too (tab inside the sheet).
  await page.getByRole("tab", { name: "Swarm" }).click();
  await expect(page.locator(".map-robot-card")).toHaveCount(3);
  await shot(page, "swarm");
  // Narrow screens stack as before.
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.locator(".plan-sheet-toggle")).toBeHidden();
});

test("E: card quick actions, robot id on hover, hold needs a lease", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, driver, {
    extraRobots: extra,
    controls: [2],
    ownerSubject: "user-test",
  });
  await login(page);
  const card = page.locator(".map-robot-card").filter({ hasText: "API UAV" });
  await expect(
    card.getByRole("button", { name: "Select API UAV" }),
  ).toHaveAttribute("title", "api-uav");
  // The stub's UAV declares no HOLD; the main robot declares it but nobody holds its lease.
  await expect(
    card.getByRole("button", { name: "Hold API UAV" }),
  ).toHaveAttribute("title", /does not support HOLD/);
  const hold = page
    .locator(".map-robot-card")
    .filter({ hasText: "API ROBOT" })
    .getByRole("button", { name: "Hold API ROBOT" });
  await expect(hold).toBeDisabled();
  await expect(hold).toHaveAttribute("title", /Take control/);
  await card
    .getByRole("button", { name: "Open control panel API UAV" })
    .click();
  await expect(page.getByRole("heading", { name: "API UAV" })).toBeVisible();
});

test("F: status strip names the robot and turns amber/red", async ({
  page,
}) => {
  await tiles(page);
  const state = {
    robotId: "api-ugv",
    freshness: 1,
    ageMs: 0n,
    state: {
      mode: { mode: "HOLD", operatingMode: 2, armed: false },
      battery: { availability: 1, percent: 20 },
      quality: 3,
      satellites: 14,
      positionValid: true,
      position: { latitudeDeg: 21.029, longitudeDeg: 105.853 },
    },
  };
  await stubBackend(page, perms);
  const close = await openStreams(page, connectedStreamMessages([state]));
  try {
    await login(page);
    const strip = page.getByRole("status", { name: "Selected robot status" });
    await expect(strip).toContainText("API ROBOT");
    await expect(strip).toContainText("20%");
    await expect(strip).toContainText("14 sats");
    await expect(strip).toHaveClass(/level-1/);
    state.state.battery.percent = 10;
    await expect(strip).toHaveClass(/level-2/);
    await shot(page, "strip-red");
  } finally {
    await close();
  }
});

test("G: fleet dock lists a row per robot with group commands", async ({
  page,
}) => {
  await tiles(page);
  const stub = await stubBackend(page, driver, {
    extraRobots: extra,
    ownerSubject: "user-test",
  });
  await login(page);
  await page
    .getByRole("button", { name: "Fleet missions", exact: true })
    .click();
  const dock = page.locator(".fleet-dock");
  await expect(dock).toBeVisible();
  await expect(dock.locator(".fleet-dock-row")).toHaveCount(3);
  await dock.getByRole("checkbox", { name: "Select API UAV" }).uncheck();
  await dock.getByRole("button", { name: "Stop", exact: true }).click();
  await expect
    .poll(
      () => stub.commands.filter((c) => c.command.case === "stopMotion").length,
    )
    .toBe(2);
  await shot(page, "fleet-dock");
});

test("K: empty camera and LiDAR panels say why", async ({ page }) => {
  await tiles(page);
  await stubBackend(page, perms);
  await login(page);
  await expect(page.locator(".map-camera-overlay")).toContainText(
    "No camera fitted",
  );
  await shot(page, "empty-panels");
});

test("L: no UI text under 13 px, compact density, presentation mode", async ({
  page,
}) => {
  await tiles(page);
  await stubBackend(page, perms, { extraRobots: extra });
  await login(page);
  const small = () =>
    page.evaluate(() => {
      const bad = new Set<string>();
      for (const el of document.querySelectorAll<HTMLElement>(".app-shell *")) {
        if (el.closest(".maplibregl-ctrl-attrib, svg, .maplibregl-canvas"))
          continue;
        const own = [...el.childNodes].some(
          (n) => n.nodeType === 3 && (n.textContent ?? "").trim(),
        );
        if (!own || el.offsetParent === null) continue;
        if (parseFloat(getComputedStyle(el).fontSize) < 13)
          bad.add(`${el.className}|${el.textContent?.slice(0, 20)}`);
      }
      return [...bad];
    });
  for (const nav of ["Single robot", "Missions", "Multi-robot"])
    if (nav !== "Single robot") {
      await page.getByRole("button", { name: nav, exact: true }).click();
      expect(await small()).toEqual([]);
    } else expect(await small()).toEqual([]);
  await page.getByRole("button", { name: "Presentation mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-presentation", "on");
  await expect(page.locator(".plan-sheet")).toBeHidden();
  await expect(page.locator(".map-robot-card").first()).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Emergency stop" }),
  ).toBeVisible();
  await shot(page, "presentation");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-presentation", "on");
});
