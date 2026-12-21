import { test, expect, type Page } from "@playwright/test";
import { login, stubBackend } from "./backend-stub";

const labels = [
  "Control",
  "Health",
  "Camera",
  "LiDAR",
  "Fleet missions",
  "Mission progress & Events",
  "Robot list",
];
const kinds = [
  "control",
  "health",
  "camera",
  "lidar",
  "fleet",
  "events",
  "cards",
];
const toolbar = (page: Page) =>
  page.getByRole("toolbar", { name: "Map overlays" });
const toggle = (page: Page, name: string) =>
  toolbar(page).getByRole("button", { name, exact: true });

async function allPanels(page: Page) {
  for (const name of labels) {
    if ((await toggle(page, name).getAttribute("aria-pressed")) !== "true")
      await toggle(page, name).click();
  }
}

function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

async function fixture(page: Page) {
  return stubBackend(
    page,
    ["robot.view", "media.view", "mission.view", "control.stop"],
    {
      ownerSubject: "user-test",
      cameras: [{ cameraId: "front", name: "Front camera" }],
    },
  );
}

test("live panels toggle, collapse, raise, persist, reset, and keep STOP outside Control", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const stub = await fixture(page);
  await login(page, "member1");
  await expect(page.locator(".live-map-layout")).toBeVisible();
  await expect(page.locator(".fleet-wrapper")).toBeHidden();
  for (const [index, label] of labels.entries()) {
    const button = toggle(page, label);
    if ((await button.getAttribute("aria-pressed")) !== "true")
      await button.click();
    const panel = page.locator(`[data-panel="${kinds[index]}"]`);
    await expect(panel).toBeVisible();
    await button.click();
    await expect(panel).toBeHidden();
    await button.click();
    await expect(panel).toBeVisible();
  }
  const control = page.locator('[data-panel="control"]');
  // Moving a handle is keyboard accessible and raises its window above peers.
  const handle = page.getByLabel("Move Control panel", { exact: true });
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  const moved = (await control.boundingBox())!;
  const zIndex = await control.evaluate((node) =>
    Number(getComputedStyle(node).zIndex),
  );
  expect(zIndex).toBeGreaterThan(
    await page
      .locator('[data-panel="health"]')
      .evaluate((node) => Number(getComputedStyle(node).zIndex)),
  );
  await control
    .getByRole("button", { name: "Collapse panel", exact: true })
    .click();
  await expect(control.locator(".workspace-panel-content")).toBeHidden();
  await toggle(page, "Health").click();
  await page.reload();
  await expect(toggle(page, "Health")).toHaveAttribute("aria-pressed", "false");
  await expect(control).toHaveAttribute("data-collapsed", "true");
  const restored = (await control.boundingBox())!;
  expect(restored.x).toBeCloseTo(moved.x, 0);
  expect(restored.y).toBeCloseTo(moved.y, 0);
  await toggle(page, "Control").click();
  await expect(control).toBeHidden();
  const stop = page.getByRole("button", {
    name: "STOP · network command",
    exact: true,
  });
  await expect(stop).toBeVisible();
  await stop.click();
  await expect.poll(() => stub.commands.length).toBe(1);
  expect(stub.commands[0].command.case).toBe("stopMotion");
  expect(stub.commands[0].leaseId).toBe("");
  await toolbar(page)
    .getByRole("button", { name: "Reset layout", exact: true })
    .click();
  await expect(control).toBeVisible();
  await expect(control).toHaveAttribute("data-collapsed", "false");
  await expect(toggle(page, "Health")).toHaveAttribute("aria-pressed", "false");
  await expect(toggle(page, "Camera")).toHaveAttribute("aria-pressed", "true");
  const reset = (await control.boundingBox())!;
  expect(
    Math.abs(reset.x - moved.x) + Math.abs(reset.y - moved.y),
  ).toBeGreaterThan(10);
  await page.reload();
  await expect(control).toBeVisible();
  await expect(toggle(page, "Health")).toHaveAttribute("aria-pressed", "false");
  expect(errors).toEqual([]);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`phone sheet switches panels without overflow at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture(page);
    await login(page, "member1");
    await expect(page.locator(".map-sheet-layout")).toBeVisible();
    for (const [index, label] of labels.entries()) {
      const button = toggle(page, label);
      if ((await button.getAttribute("aria-pressed")) !== "true")
        await button.click();
      await expect(
        page.locator(`[data-panel="${kinds[index]}"]`),
      ).toBeVisible();
      if (kinds[index] === "fleet") continue; // docked bar, not a sheet panel
      await expect(page.locator(".workspace-map-panel:visible")).toHaveCount(1);
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      const map = (await page.locator(".map-shell").boundingBox())!;
      const panel = (await page
        .locator(".workspace-map-panel:visible")
        .boundingBox())!;
      expect(panel.y - map.y).toBeGreaterThan(map.height * 0.15);
      await expect(
        page.getByRole("button", {
          name: "STOP · network command",
          exact: true,
        }),
      ).toBeVisible();
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
}

test("Health retains clickable robot details, sharing and maintenance with every panel on", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await stubBackend(
    page,
    [
      "robot.view",
      "robot.share",
      "fleet.maintain",
      "media.view",
      "mission.view",
      "control.stop",
    ],
    { ownerSubject: "user-test" },
  );
  await login(page, "member1");
  await allPanels(page);
  const health = page.locator('[data-panel="health"]');
  await health
    .getByRole("button", { name: "Configuration", exact: true })
    .click();
  await expect(
    health.getByRole("region", { name: "Robot configuration", exact: true }),
  ).toBeVisible();
  await health
    .getByRole("button", { name: "Capabilities", exact: true })
    .click();
  await expect(
    health.getByRole("region", { name: "Robot capabilities", exact: true }),
  ).toBeVisible();
  await health
    .locator(".robot-ownership")
    .getByRole("button", { name: "Share", exact: true })
    .click();
  const share = page.getByRole("dialog", { name: "Share robot", exact: true });
  await expect(share).toBeInViewport();
  await share
    .getByRole("textbox", { name: "Username", exact: true })
    .fill("viewer1");
  await page.keyboard.press("Escape");
  await health
    .locator(".robot-admin")
    .getByRole("button", { name: "Quarantine robot", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Quarantine robot", exact: true }),
  ).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Map layers", exact: true }).click();
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await page.getByRole("button", { name: "Map layers", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Satellite", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Street map", exact: true }).click();
  expect(errors).toEqual([]);
});

// The reviewer runs these browser captures outside the sandbox. For a sheet,
// "all-on" records all panel visibility preferences with Control selected.
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`workspace UI review ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "dark" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture(page);
    await login(page, "member1");
    const prefix = `test-results/ui-review/workspace-${viewport.width}x${viewport.height}`;
    if (viewport.width >= 1024) {
      await expect
        .poll(async () => {
          const map = (await page.locator(".map-shell").boundingBox())!;
          const marker = {
            x: map.x + map.width / 2 - 40,
            y: map.y + map.height / 2 - 40,
            width: 80,
            height: 80,
          };
          const windows = await page
            .locator(".workspace-map-panel:visible")
            .all();
          for (const panel of windows)
            if (overlap((await panel.boundingBox())!, marker)) return false;
          return true;
        })
        .toBe(true);
    }
    await page.screenshot({ path: `${prefix}-default.png` });
    await allPanels(page);
    if (viewport.width >= 1024) {
      await expect
        .poll(async () => {
          const panels = await page
            .locator(".workspace-map-panel:visible")
            .all();
          const rectangles = await Promise.all(
            panels.map((panel) => panel.boundingBox()),
          );
          const stop = (await page
            .locator(".map-persistent-stop")
            .boundingBox())!;
          const controls = (await page.locator(".map-controls").boundingBox())!;
          for (const [index, rectangle] of rectangles.entries()) {
            if (
              !rectangle ||
              overlap(rectangle, stop) ||
              overlap(rectangle, controls)
            )
              return false;
            for (const other of rectangles.slice(index + 1))
              if (other && overlap(rectangle, other)) return false;
          }
          return true;
        })
        .toBe(true);
    } else {
      const stop = (await page.locator(".map-persistent-stop").boundingBox())!;
      for (const toast of await page.locator(".toast").all())
        expect(overlap((await toast.boundingBox())!, stop)).toBe(false);
      const tabs = await toolbar(page).getByRole("button").all();
      for (const tab of tabs) {
        const box = (await tab.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(40);
        expect(box.height).toBeLessThanOrEqual(48);
      }
    }
    if (await page.locator(".map-sheet-layout").count())
      await toggle(page, "Control").click();
    await page.screenshot({ path: `${prefix}-all-on.png` });
    await page
      .getByRole("button", { name: "Switch to light mode", exact: true })
      .click();
    await page.screenshot({ path: `${prefix}-all-on-light.png` });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
}

test("panels resize from the corner, keep their size after reload, and Reset layout clears it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await login(page, "member1");
  if ((await toggle(page, "LiDAR").getAttribute("aria-pressed")) !== "true")
    await toggle(page, "LiDAR").click();
  const lidar = page.locator('[data-panel="lidar"]');
  await expect(lidar).toBeVisible();
  expect(await lidar.evaluate((el) => getComputedStyle(el).resize)).toBe(
    "both",
  );
  const before = (await lidar.boundingBox())!;
  // Drag the native resize corner (bottom-right) outward.
  await page.mouse.move(
    before.x + before.width - 3,
    before.y + before.height - 3,
  );
  await page.mouse.down();
  await page.mouse.move(
    before.x + before.width + 200,
    before.y + before.height + 150,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect
    .poll(async () => (await lidar.boundingBox())!.width)
    .toBeGreaterThan(before.width + 100);
  await expect
    .poll(async () => (await lidar.boundingBox())!.height)
    .toBeGreaterThan(before.height + 100);
  await expect(lidar).toHaveAttribute("data-sized", "");
  const grown = (await lidar.boundingBox())!;
  const canvas = (await lidar.locator(".lidar-canvas").boundingBox())!;
  expect(canvas.width).toBeGreaterThan(before.width);
  await page.waitForTimeout(500);
  await page.reload();
  await expect(lidar).toBeVisible();
  await expect
    .poll(async () => Math.round((await lidar.boundingBox())!.width))
    .toBe(Math.round(grown.width));
  expect(Math.round((await lidar.boundingBox())!.height)).toBe(
    Math.round(grown.height),
  );
  await toolbar(page)
    .getByRole("button", { name: "Reset layout", exact: true })
    .click();
  if ((await toggle(page, "LiDAR").getAttribute("aria-pressed")) !== "true")
    await toggle(page, "LiDAR").click();
  await expect
    .poll(async () => Math.round((await lidar.boundingBox())!.width))
    .toBe(Math.round(before.width));
  await expect(lidar).not.toHaveAttribute("data-sized", "");
});

test("every toolbar panel can be dragged taller from its corner", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await login(page, "member1");
  for (const [index, label] of labels.entries()) {
    if (kinds[index] === "fleet") continue; // docked, not resizable
    for (const name of labels)
      if (
        name !== label &&
        (await toggle(page, name).getAttribute("aria-pressed")) === "true"
      )
        await toggle(page, name).click();
    if ((await toggle(page, label).getAttribute("aria-pressed")) !== "true")
      await toggle(page, label).click();
    const panel = page.locator(`[data-panel="${kinds[index]}"]`);
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    await page.mouse.move(box.x + box.width - 3, box.y + box.height - 3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 40, box.y + box.height + 180, {
      steps: 8,
    });
    await page.mouse.up();
    await expect
      .poll(async () => (await panel.boundingBox())!.height, { message: label })
      .toBeGreaterThan(box.height + 100);
  }
});
