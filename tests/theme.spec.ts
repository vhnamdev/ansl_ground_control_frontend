import { test, expect, type Page } from "@playwright/test";

// Spec 2026-11-21-ui-redesign: light = clean lab (A), dark = navy (B);
// readable type; status colors are not the brand color.

/** Open the app signed out and dismiss the sign-in dialog (there is no demo data). */
const home = async (page: Page) => {
  await page.goto("/");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
};

const bg = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

/** Visible elements that draw their own text smaller than min px. */
const tinyText = (page: Page, min: number) =>
  page.evaluate((min) => {
    const out: string[] = [];
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>("body *"),
    )) {
      const own = Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== "",
      );
      if (!own) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      const size = parseFloat(cs.fontSize);
      if (size < min)
        out.push(
          `${el.className || el.tagName}: ${size}px "${el.textContent!.trim().slice(0, 30)}"`,
        );
    }
    return out;
  }, min);

test.describe("light mode follows the OS on first visit", () => {
  test.use({ colorScheme: "light" });
  test("clean light lab palette", async ({ page }) => {
    await home(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await bg(page)).toBe("rgb(245, 247, 250)");
  });
});

test.describe("dark mode follows the OS on first visit", () => {
  test.use({ colorScheme: "dark" });
  test("navy dark palette, toggle switches to light and is remembered", async ({
    page,
  }) => {
    await home(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await bg(page)).toBe("rgb(11, 18, 32)");
    await page.getByRole("button", { name: "Switch to light mode" }).click();
    expect(await bg(page)).toBe("rgb(245, 247, 250)");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });
});

test("no visible text smaller than 11 px on the main screens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await home(page);
  for (const section of [
    "Overview",
    "Single robot",
    "Missions",
    "Robots",
    "Alerts & audit",
  ]) {
    await page
      .getByRole("button", { name: section, exact: true })
      .first()
      .click();
    await page.waitForTimeout(400);
    expect(await tinyText(page, 11), section).toEqual([]);
  }
});

test("online status is green, the primary action is the brand blue", async ({
  page,
}) => {
  await home(page);
  const online = await page
    .locator(".dot.green")
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  const primary = await page
    .locator(".button.primary")
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(online).not.toBe(primary);
  // Blue-ish: blue channel dominates.
  const [r, g, b] = primary.match(/\d+/g)!.map(Number);
  expect(b).toBeGreaterThan(r);
  expect(b).toBeGreaterThan(g);
});
