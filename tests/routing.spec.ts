import { test, expect } from "@playwright/test";
import { stubBackend, login } from "./backend-stub";

const rail = (page: import("@playwright/test").Page, name: string) =>
  page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name, exact: true });

test("/ redirects to /single-robot", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/single-robot$/);
});

test("direct load of /multi-robot/swarm opens the Swarm tab", async ({
  page,
}) => {
  await page.goto("/multi-robot/swarm");
  await expect(
    page.getByRole("tab", { name: "Swarm", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("rail click changes URL, back returns, reload keeps the section", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  await login(page);
  await rail(page, "Missions").click();
  await expect(page).toHaveURL(/\/missions$/);
  await rail(page, "Robots").click();
  await expect(page).toHaveURL(/\/robots$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/missions$/);
  await expect(rail(page, "Missions")).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(page).toHaveURL(/\/missions$/);
  await expect(rail(page, "Missions")).toHaveAttribute("aria-current", "page");
});

test("Team and Swarm tabs switch the URL", async ({ page }) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  await login(page);
  await rail(page, "Multi-robot").click();
  await expect(page).toHaveURL(/\/multi-robot\/team$/);
  await page.getByRole("tab", { name: "Swarm", exact: true }).click();
  await expect(page).toHaveURL(/\/multi-robot\/swarm$/);
});

test("/users without the permission leaves the Users URL", async ({ page }) => {
  await stubBackend(page, ["robot.view", "mission.view"]);
  await login(page);
  await page.goto("/users");
  await expect(page).toHaveURL(/\/single-robot$/);
});
