import { test, expect } from "@playwright/test";
import { stubBackend, login } from "./backend-stub";

// GUI review 2026-12 change A: one STOP in the top bar on every page, single click.
test("top-bar STOP is on every page and stops the selected robot, Stop all stops all", async ({
  page,
}) => {
  const stub = await stubBackend(page, [
    "robot.view",
    "mission.view",
    "control.stop",
  ]);
  await login(page);
  const bar = page.getByRole("group", { name: "Emergency stop" });
  await expect(bar).toBeVisible();
  for (const nav of ["Missions", "Multi-robot", "Single robot"]) {
    await page.getByRole("button", { name: nav, exact: true }).click();
    await expect(bar).toBeVisible();
  }
  await bar.getByRole("button", { name: /^STOP / }).click();
  await expect
    .poll(
      () => stub.commands.filter((c) => c.command.case === "stopMotion").length,
    )
    .toBe(1);
  expect(stub.commands[0].leaseId).toBe("");
  await bar.getByRole("button", { name: "Stop all", exact: true }).click();
  await expect
    .poll(
      () => stub.commands.filter((c) => c.command.case === "stopMotion").length,
    )
    .toBeGreaterThan(1);
});
