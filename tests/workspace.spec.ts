import { test, expect } from "@playwright/test";

// The app opens the backend sign-in on first visit; these tests use the
// local mock workspace.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("ansl-mock-chosen", "1"),
  );
});

test("live workspace: map, selection, stale data, camera, pause and navigation", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Live operations" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select ATLAS on map" }),
  ).toBeVisible({ timeout: 30000 });
  await page
    .getByRole("button", { name: "Select KESTREL", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "KESTREL UAV" }),
  ).toBeVisible();
  await expect(page.getByText("Camera data is stale")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open simulator controls" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Select ATLAS", exact: true }).click();
  await page.getByRole("button", { name: "Open simulator controls" }).click();
  await page.getByRole("button", { name: "Confirm simulated HOLD" }).click();
  await expect(
    page.locator('.toast[data-toast-kind="success"]').filter({
      hasText: "simulated HOLD acknowledged",
    }),
  ).toContainText("simulated HOLD acknowledged");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.locator(".state-freshness")).toHaveText(
    "Simulation paused",
  );
  await expect(
    page.getByRole("button", { name: "Open simulator controls" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("button", { name: "Map layers", exact: true }).click();
  await page.getByRole("button", { name: "Blueprint", exact: true }).click();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "A clear view. From ground to sky." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await page.getByRole("textbox", { name: "Search registry" }).fill("NEREUS");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Alerts & audit", exact: true })
    .click();
  await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await expect(
    page.getByText("Acknowledged", { exact: true }).first(),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("mission editor: validate, simulate, pause, edit, persistence and JSON export", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Plan mission", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Mission name" })
    .fill("ANSL test route");
  await page
    .getByRole("button", { name: "Add next waypoint", exact: true })
    .click();
  await expect(
    page.getByRole("spinbutton", { name: "Waypoint 6 speed" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Validate mission", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Run in simulator", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Mission name" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Add waypoints", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Pause", exact: true }).last().click();
  await expect(
    page.getByRole("button", { name: "Resume", exact: true }).last(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Waypoint 1 speed" }).fill("9");
  await page
    .getByRole("button", { name: "Validate mission", exact: true })
    .click();
  await expect(
    page.locator('.toast[data-toast-kind="error"]').filter({
      hasText: "Speed must be between 0 and 3",
    }),
  ).toContainText("Speed must be between 0 and 3");
  await page.getByRole("spinbutton", { name: "Waypoint 1 speed" }).fill("1.2");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("ansl-mission.json");
  await page.reload();
  await page.getByRole("button", { name: "Plan mission", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Mission name" })).toHaveValue(
    "ANSL test route",
  );
  await expect(
    page.getByRole("spinbutton", { name: "Waypoint 6 speed" }),
  ).toBeVisible();
});

test("mobile layout, fleet drawer, keyboard search, settings and screenshots", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Select ATLAS on map" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/desktop-workspace.png",
    fullPage: true,
  });
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("textbox", { name: "Global search" }).fill("SCOUT");
  await page.getByRole("button", { name: "SCOUT ugv-002" }).click();
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "SCOUT UGV" })).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("WORKSPACE NAME").fill("ANSL Test Lab");
  await page.getByRole("button", { name: "Save preferences" }).click();
  await expect(
    page.locator('.toast[data-toast-kind="success"]').filter({
      hasText: "preferences saved",
    }),
  ).toContainText("preferences saved");
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Live operations", exact: true })
    .click();
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Robot list", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Select NEREUS", exact: true })
    .click();
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "NEREUS USV" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: "test-results/mobile-workspace.png",
    fullPage: true,
  });
});
