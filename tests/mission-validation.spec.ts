import { test, expect } from "@playwright/test";
import {
  validateMission,
  routeDistance,
  initialWaypoints,
} from "../src/lib/fleet";

// The app opens the backend sign-in on first visit; these tests use the
// local mock workspace.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("ansl-mock-chosen", "1"),
  );
});

test("mission validation rejects malformed, unsafe and out-of-geofence drafts", () => {
  expect(validateMission(initialWaypoints)).toBeNull();
  expect(validateMission(initialWaypoints.slice(0, 1))).toContain(
    "at least two",
  );
  expect(
    validateMission(initialWaypoints.map((p) => ({ ...p, speed: 4 }))),
  ).toContain("Speed");
  expect(
    validateMission(initialWaypoints.map((p) => ({ ...p, lat: NaN }))),
  ).toContain("Invalid");
  expect(
    validateMission(initialWaypoints.map((p) => ({ ...p, lng: 128 }))),
  ).toContain("geofence");
});

test("route distance uses geographic meters", () => {
  const distance = routeDistance([
    { id: "a", lng: 0, lat: 0, speed: 1 },
    { id: "b", lng: 0, lat: 1, speed: 1 },
  ]);
  expect(distance).toBeCloseTo(111194.93, 1);
  expect(routeDistance([])).toBe(0);
});

test("mission import accepts a valid export and rejects an invalid route without replacing it", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Plan mission", exact: true }).click();
  const input = page.locator("input[type=file]");
  await input.setInputFiles({
    name: "valid.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        format: "ansl-mission-v1",
        name: "Imported survey",
        waypoints: initialWaypoints.slice(0, 3),
      }),
    ),
  });
  await expect(page.getByRole("textbox", { name: "Mission name" })).toHaveValue(
    "Imported survey",
  );
  await expect(
    page.getByRole("spinbutton", { name: "Waypoint 4 speed" }),
  ).toHaveCount(0);
  await input.setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        format: "ansl-mission-v1",
        name: "Invalid survey",
        waypoints: initialWaypoints.map((p) => ({ ...p, lng: 128 })),
      }),
    ),
  });
  await expect(
    page.locator('.toast[data-toast-kind="error"]').filter({
      hasText: "outside the simulator geofence",
    }),
  ).toContainText("outside the simulator geofence");
  await expect(page.getByRole("textbox", { name: "Mission name" })).toHaveValue(
    "Imported survey",
  );
});
