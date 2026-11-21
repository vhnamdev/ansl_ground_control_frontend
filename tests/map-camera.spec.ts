import { test, expect } from "@playwright/test";
import { stubBackend, login } from "./backend-stub";

// Full-screen map (2026-11-21): the selected robot's camera sits in a corner
// of the map, and can be hidden from the map controls.
const member = ["robot.view", "media.view", "mission.view"];

test("expanded map shows the selected robot's camera in a corner, toggled from the map controls", async ({
  page,
}) => {
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    cameras: [{ cameraId: "front", name: "Front camera" }],
  });
  await login(page, "member1");
  const overlay = page.locator(".map-camera-overlay");
  // Small map: the camera is in the robot panel, not on the map.
  await expect(overlay).toHaveCount(0);
  await page.getByRole("button", { name: "Expand map" }).click();
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText("Camera feed");
  await expect(
    overlay.getByRole("combobox", { name: "Select camera" }),
  ).toHaveValue("front");
  const toggle = page.getByRole("button", { name: "Camera on map" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(overlay).toHaveCount(0);
  await toggle.click();
  await expect(overlay).toBeVisible();
});

test("no camera overlay for a robot without cameras", async ({ page }) => {
  await stubBackend(page, member, { ownerSubject: "user-test" });
  await login(page, "member1");
  await page.getByRole("button", { name: "Expand map" }).click();
  await expect(page.locator(".map-camera-overlay")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Camera on map" })).toHaveCount(
    0,
  );
});
