import { test, expect } from "@playwright/test";
import { ValidateMissionResponseSchema } from "../src/gen/orgcs/api/v1/mission_service_pb";
import { stubBackend, login, binary, type StubOptions } from "./backend-stub";
import { connectedStreamMessages, openStreams } from "./open-streams";

// The planner calls ValidateMission while editing: errors block Upload,
// warnings do not, and a failed call never blocks.

const member = [
  "robot.view",
  "robot.create",
  "mission.view",
  "mission.edit",
  "mission.publish",
  "mission.upload",
];
const result = {
  valid: true,
  totalDistanceM: 420,
  estimatedDurationS: 300,
  issues: [] as {
    severity: number;
    code: string;
    message: string;
    itemIndex: number;
  }[],
};

async function open(
  page: import("@playwright/test").Page,
  h: StubOptions["handlers"],
) {
  await stubBackend(page, member, { ownerSubject: "user-test", handlers: h });
  await openStreams(
    page,
    connectedStreamMessages([
      {
        robotId: "api-ugv",
        freshness: 1,
        ageMs: 25n,
        state: {
          header: { robotId: "api-ugv", sessionId: "t", sequence: 1n },
          position: { latitudeDeg: 21.029, longitudeDeg: 105.853 },
          positionValid: true,
          quality: 3,
        },
      },
    ]),
  );
  await login(page, "member1");
  await page
    .getByRole("button", { name: "Missions", exact: true })
    .first()
    .click();
  const panel = page.locator(".backend-missions");
  await panel.getByRole("button", { name: "New route at robot" }).click();
  return panel;
}

test("error issues are shown and block Upload", async ({ page }) => {
  const panel = await open(page, {
    ValidateMission: () =>
      binary(ValidateMissionResponseSchema, {
        result: {
          ...result,
          valid: false,
          issues: [
            {
              severity: 2,
              code: "item.outside_geofence",
              message: "raw",
              itemIndex: 1,
            },
          ],
        },
      }),
  });
  await expect(panel).toContainText("WP 2: Waypoint is outside the geofence.");
  await expect(panel).toContainText("Route length: 420 m");
  const upload = panel.getByRole("button", { name: "Upload to robot" });
  await expect(upload).toBeDisabled();
  await expect(upload).toHaveAttribute("title", /Fix the errors/);
});

test("warnings are shown and Upload stays allowed", async ({ page }) => {
  const panel = await open(page, {
    ValidateMission: () =>
      binary(ValidateMissionResponseSchema, {
        result: {
          ...result,
          issues: [
            {
              severity: 1,
              code: "item.long_leg",
              message: "Leg is very long",
              itemIndex: 1,
            },
          ],
        },
      }),
  });
  await expect(panel).toContainText("Leg is very long");
  await expect(
    panel.getByRole("button", { name: "Upload to robot" }),
  ).toBeEnabled();
});

test("a failed validation call shows a note and does not block", async ({
  page,
}) => {
  const panel = await open(page, {
    ValidateMission: () => ({ code: "internal", message: "down" }),
  });
  await expect(panel).toContainText("Validation unavailable");
  await expect(
    panel.getByRole("button", { name: "Upload to robot" }),
  ).toBeEnabled();
});
