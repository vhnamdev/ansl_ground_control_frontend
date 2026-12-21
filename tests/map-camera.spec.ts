import { test, expect } from "@playwright/test";
import { binary, stubBackend, login } from "./backend-stub";
import { ListCamerasResponseSchema } from "../src/gen/orgcs/api/v1/media_service_pb";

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
  // The camera belongs to the always-large live map.
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText("Camera feed");
  await expect(
    overlay.getByRole("combobox", { name: "Select camera" }),
  ).toHaveValue("front");
  const toggle = page.getByRole("button", { name: "Camera", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(overlay).toHaveCount(0);
  await toggle.click();
  await expect(overlay).toBeVisible();
});

test("no camera stream for a robot without cameras", async ({ page }) => {
  await stubBackend(page, member, { ownerSubject: "user-test" });
  await login(page, "member1");
  await expect(page.locator(".map-camera-overlay .backend-camera")).toHaveCount(
    0,
  );
  await expect(page.locator(".map-camera-overlay")).toContainText(
    "No camera fitted on this robot",
  );
  await expect(
    page.getByRole("button", { name: "Camera", exact: true }),
  ).toBeVisible();
});

test("camera list retries after an empty response", async ({ page }) => {
  let calls = 0;
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    capabilities: {
      cameras: [{ cameraId: "front", name: "Front camera" }],
      missions: { supported: true, itemKinds: [1] },
    },
    handlers: {
      ListCameras: () =>
        binary(ListCamerasResponseSchema, {
          cameras:
            calls++ === 0
              ? []
              : [
                  {
                    descriptor: {
                      cameraId: "front",
                      name: "Front camera",
                    },
                  },
                ],
        }),
    },
  });
  await login(page, "member1");
  const camera = page.locator(".backend-camera").first();
  await expect(camera).toContainText("No available camera");
  await expect(
    camera.getByRole("combobox", { name: "Select camera" }),
  ).toHaveValue("front", { timeout: 5000 });
  expect(calls).toBeGreaterThan(1);
});
