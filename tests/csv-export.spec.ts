import { test, expect } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import { readFile } from "node:fs/promises";
import {
  GetStateHistoryRequestSchema,
  GetStateHistoryResponseSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  ListRobotEventsRequestSchema,
  ListRobotEventsResponseSchema,
} from "../src/gen/orgcs/api/v1/audit_service_pb";
import { binary, login, stubBackend } from "./backend-stub";

test("CSV export splits downsampled telemetry and downloads all rows for the chosen robot", async ({
  page,
}) => {
  const requests: ReturnType<
    typeof fromBinary<typeof GetStateHistoryRequestSchema>
  >[] = [];
  const stub = await stubBackend(page, ["robot.view"], {
    extraRobots: [
      { robotId: "robot-two", displayName: "SECOND ROBOT", lat: 21, lng: 105 },
    ],
    handlers: {
      GetStateHistory: (body) => {
        const request = fromBinary(GetStateHistoryRequestSchema, body);
        if (request.maxPoints !== 10000)
          return binary(GetStateHistoryResponseSchema, {});
        requests.push(request);
        const start = request.start!.seconds;
        const end = request.end!.seconds;
        return binary(GetStateHistoryResponseSchema, {
          downsampled: end - start > 60n,
          samples: [start, end].map((seconds) => ({
            time: { seconds },
            mode: "HOLD",
            batteryPercent: 76,
            latitudeDeg: 21,
            longitudeDeg: 105,
            positionValid: true,
            quality: 1,
          })),
        });
      },
    },
  });
  await login(page);
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Export robot" })
    .selectOption("robot-two");
  const panel = page.getByRole("region", { name: "CSV export", exact: true });
  await panel
    .getByLabel("From (local time)", { exact: true })
    .fill("2026-11-01T00:00");
  await panel
    .getByLabel("To (local time)", { exact: true })
    .fill("2026-11-01T00:02");
  const downloadPromise = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download CSV" }).click();
  const download = await downloadPromise;
  const csv = await readFile((await download.path())!, "utf8");
  expect(download.suggestedFilename()).toMatch(/^robot-two_telemetry_.*\.csv$/);
  expect(csv).toContain("timestamp_utc,timestamp_local");
  expect(csv.trim().split("\r\n")).toHaveLength(4);
  expect(requests).toHaveLength(3);
  expect(
    requests.every(
      (request) =>
        request.robotId === "robot-two" && request.maxPoints === 10000,
    ),
  ).toBe(true);
  await expect(panel.getByRole("status")).toContainText("Rows loaded: 3");
  expect(stub.commands).toHaveLength(0);
});

test("event CSV follows tokens, filters the range, escapes text, and supports Korean and mobile themes", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  const tokens: string[] = [];
  await stubBackend(page, ["robot.view"], {
    handlers: {
      ListRobotEvents: (body) => {
        const request = fromBinary(ListRobotEventsRequestSchema, body);
        tokens.push(request.pageToken);
        const seconds = request.since!.seconds;
        return binary(ListRobotEventsResponseSchema, {
          nextPageToken: request.pageToken ? "" : "page-2",
          events: (request.pageToken
            ? [seconds - 1n, seconds + 60n]
            : [seconds + 180n]
          ).map((time) => ({
            receivedAt: { seconds: time },
            event: {
              eventId: `event-${time}`,
              message: 'message, "quoted"',
              severity: 2,
            },
          })),
        });
      },
    },
  });
  await login(page);
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  const panel = page.getByRole("region", { name: "CSV export", exact: true });
  await panel.getByLabel("Dataset", { exact: true }).selectOption("events");
  await panel
    .getByLabel("From (local time)", { exact: true })
    .fill("2026-11-01T00:00");
  await panel
    .getByLabel("To (local time)", { exact: true })
    .fill("2026-11-01T00:02");
  const downloadPromise = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download CSV" }).click();
  const download = await downloadPromise;
  const csv = await readFile((await download.path())!, "utf8");
  expect(tokens).toEqual(["", "page-2"]);
  expect(csv.trim().split("\r\n")).toHaveLength(2);
  expect(csv).toContain('"message, ""quoted"""');
  await page
    .getByRole("combobox", { name: "Interface language", exact: true })
    .selectOption("ko");
  const koreanPanel = page.getByRole("region", {
    name: "CSV 내보내기",
    exact: true,
  });
  await expect(
    koreanPanel.getByRole("button", { name: "CSV 다운로드" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "다크 모드로 전환", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await koreanPanel.scrollIntoViewIfNeeded();
  expect(
    await koreanPanel.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});
