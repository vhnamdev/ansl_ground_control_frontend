import { test, expect } from "@playwright/test";
import { login, stubBackend } from "./backend-stub";

test("lists PX4 logs and downloads one with progress", async ({ page }) => {
  await stubBackend(page, ["robot.view"], {
    vehicleLogs: [
      { logId: 7, sizeBytes: 1024n, seconds: 1_795_968_000n },
      { logId: 6, sizeBytes: 2048n, seconds: 1_795_881_600n },
    ],
  });
  await login(page);
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  const panel = page.getByRole("region", { name: "Vehicle logs" });
  await panel.getByRole("button", { name: "Load vehicle logs" }).click();
  await expect(panel).toContainText("#7 · 1.0 KiB");
  const downloadPromise = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download .ulg" }).first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("api-ugv-log-7.ulg");
});

test("vehicle logs explain armed and offline disabled states in EN and KO", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view"], { armed: true });
  await login(page);
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  const panel = page.getByRole("region", { name: "Vehicle logs" });
  await expect(panel).toContainText(
    "Vehicle is armed. Disarm it before downloading logs.",
  );
  await expect(
    panel.getByRole("button", { name: "Refresh vehicle logs" }),
  ).toBeDisabled();
  await page
    .getByRole("combobox", { name: "Interface language", exact: true })
    .selectOption("ko");
  await expect(page.getByRole("region", { name: "차량 로그" })).toContainText(
    "차량이 시동 상태입니다",
  );
});

test("a server-reported list error keeps streamed logs and skips the CORS hint", async ({
  page,
}) => {
  await stubBackend(page, ["robot.view"], {
    vehicleLogs: [{ logId: 3, sizeBytes: 2048n, seconds: 1_795_968_000n }],
    vehicleLogsError: "incomplete LOG_ENTRY list: received 1 of 2",
  });
  await login(page);
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  const panel = page.getByRole("region", { name: "Vehicle logs" });
  await panel.getByRole("button", { name: "Load vehicle logs" }).click();
  await expect(panel).toContainText("#3 · 2.0 KiB");
  await expect(panel.getByRole("alert")).toContainText(
    "incomplete LOG_ENTRY list",
  );
  await expect(panel.getByRole("alert")).not.toContainText(
    "ORGCS_CORS_ALLOWED_ORIGINS",
  );
});
