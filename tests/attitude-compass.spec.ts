import { test, expect } from "@playwright/test";
import { stubBackend, login } from "./backend-stub";

const view = ["robot.view"];

test("robot card shows attitude horizon and compass heading", async ({
  page,
}) => {
  await stubBackend(page, view, {});
  await login(page, "viewer1");
  await page.getByRole("button", { name: "Health", exact: true }).click();
  const widget = page.getByTestId("attitude-compass");
  await expect(widget).toBeVisible();
  await expect(page.getByTestId("compass-heading")).toHaveText("45°");
  await expect(page.getByTestId("attitude-stale")).toContainText("45°");
  const box = await widget.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390);
});

test("fits 390px without horizontal scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await stubBackend(page, view, {});
  await login(page, "viewer1");
  await page.getByRole("button", { name: "Health", exact: true }).click();
  await expect(page.getByTestId("compass-heading")).toHaveText("45°");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
});
