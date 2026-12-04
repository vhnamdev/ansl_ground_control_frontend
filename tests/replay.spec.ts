import { test, expect } from "@playwright/test";
import { GetStateHistoryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { binary, login, stubBackend } from "./backend-stub";

test("replay seeks and plays historical samples without issuing robot commands", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const start = Math.floor(Date.now() / 1000) - 20;
  const stub = await stubBackend(
    page,
    ["robot.view", "mission.view", "media.view", "alert.view"],
    {
      handlers: {
        GetStateHistory: () =>
          binary(GetStateHistoryResponseSchema, {
            samples: [0, 5, 10].map((seconds, index) => ({
              time: { seconds: BigInt(start + seconds), nanos: 0 },
              latitudeDeg: 21 + index * 0.001,
              longitudeDeg: 105,
              positionValid: index !== 1,
              headingDeg: 10 + index * 10,
              groundSpeedMps: index,
              batteryPercent: index === 0 ? 70 : 0,
              batteryAvailability: index === 1 ? 4 : 1,
              quality: index === 0 ? 3 : 1,
              simulated: index === 0,
            })),
          }),
      },
    },
  );
  await login(page);
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  const telemetry = page.locator(".replay-telemetry-panel");
  await expect(telemetry).toContainText("10.00°");
  await expect(telemetry).toContainText("70.0%");
  await expect(telemetry).toContainText("SIM");
  const timeline = page.getByRole("slider", { name: "Replay timeline" });
  await timeline.fill("5000");
  await expect(telemetry).toContainText("20.00°");
  await expect(
    telemetry.locator(".telemetry-item").filter({ hasText: "Battery" }),
  ).toContainText("N/A");
  await expect(telemetry).toContainText("N/A");
  await timeline.fill("10000");
  await expect(telemetry).toContainText("30.00°");
  await expect(
    telemetry.locator(".telemetry-item").filter({ hasText: "Battery" }),
  ).toContainText("0.0%");
  await page.getByTitle("Stop playback", { exact: true }).click();
  await expect(timeline).toHaveValue("0");
  await page.getByLabel("Playback speed", { exact: true }).selectOption("4");
  await page.getByTitle("Play", { exact: true }).click();
  await expect
    .poll(async () => Number(await timeline.inputValue()))
    .toBeGreaterThanOrEqual(4000);
  await page.getByTitle("Pause", { exact: true }).click();
  const paused = await timeline.inputValue();
  await page.waitForTimeout(350);
  await expect(timeline).toHaveValue(paused);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".replay-page")).toHaveCount(0);
  expect(stub.commands).toHaveLength(0);
  expect(errors).toEqual([]);
});
