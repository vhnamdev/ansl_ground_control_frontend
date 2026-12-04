import { test, expect } from "@playwright/test";
import {
  GetMissionVersionResponseSchema,
  ListUploadsResponseSchema,
} from "../src/gen/orgcs/api/v1/mission_service_pb";
import { fromBinary } from "@bufbuild/protobuf";
import {
  GetStateHistoryRequestSchema,
  GetStateHistoryResponseSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import { binary, login, stubBackend } from "./backend-stub";

const perms = ["robot.view", "mission.view", "media.view", "alert.view"];
const now = Math.floor(Date.now() / 1000);
const upload = (
  id: string,
  mission: string,
  version: number,
  ago: number,
  status: number,
) => ({
  uploadId: id,
  missionId: mission,
  version,
  robotId: "api-ugv",
  status,
  requestedAt: { seconds: BigInt(now - ago), nanos: 0 },
});
const waypoint = (lat: number, lng: number) => ({
  kind: 1,
  position: { latitudeDeg: lat, longitudeDeg: lng },
});

const windows: { start: number; end: number }[] = [];
async function setup(page: import("@playwright/test").Page) {
  windows.length = 0;
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      path: "tests/fixtures/map-tile.png",
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await stubBackend(page, perms, {
    handlers: {
      GetStateHistory: (body) => {
        const r = fromBinary(GetStateHistoryRequestSchema, body);
        windows.push({
          start: Number(r.start!.seconds),
          end: Number(r.end!.seconds),
        });
        // Old windows have no recorded track.
        if (Number(r.end!.seconds) < now - 600)
          return binary(GetStateHistoryResponseSchema, { samples: [] });
        return binary(GetStateHistoryResponseSchema, {
          samples: [0, 5].map((s) => ({
            time: { seconds: BigInt(now - 20 + s), nanos: 0 },
            latitudeDeg: 21.029 + s * 0.0001,
            longitudeDeg: 105.853,
            positionValid: true,
          })),
        });
      },
      ListUploads: () =>
        binary(ListUploadsResponseSchema, {
          uploads: [
            upload("u1", "m-old", 1, 3600, 6),
            upload("u2", "m-new", 3, 60, 2),
          ],
        }),
      GetMissionVersion: (body) => {
        const isNew = Buffer.from(body).includes("m-new");
        return binary(GetMissionVersionResponseSchema, {
          version: {
            missionId: isNew ? "m-new" : "m-old",
            version: isNew ? 3 : 1,
            mission: {
              name: isNew ? "Perimeter patrol" : "Old route",
              items: [
                waypoint(21.029, 105.853),
                waypoint(21.03, 105.854),
                waypoint(21.031, 105.853),
                { kind: 5 },
              ],
            },
          },
        });
      },
    },
  });
  await login(page);
  await page.getByRole("button", { name: "Replay", exact: true }).click();
}

test("lists missions sent newest first and draws/clears the overlay", async ({
  page,
}) => {
  await setup(page);
  const box = page.getByRole("region", { name: "Missions sent" });
  const items = box
    .getByRole("list", { name: "Missions sent list" })
    .getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText("Perimeter patrol · v3");
  await expect(items.first()).toContainText("Accepted");
  await expect(items.nth(1)).toContainText("Old route · v1");
  await items.first().getByRole("button").click();
  const pins = page.getByTestId("replay-mission-pin");
  await expect(pins).toHaveCount(3);
  await expect(pins.last()).toHaveText("3");
  await items.first().getByRole("button").click();
  await expect(pins).toHaveCount(0);
  await items.nth(1).getByRole("button").click();
  // Old upload (1h ago, next upload 60 s ago): window is [-1 min, min(+30 min, next)].
  await expect(pins).toHaveCount(3);
  await expect(
    page.getByText("No recorded track in this window"),
  ).toBeVisible();
  await expect(page.getByTestId("replay-window")).toContainText("mission sent");
  const last = windows.at(-1)!;
  expect(last.start).toBeGreaterThanOrEqual(now - 3600 - 61);
  expect(last.start).toBeLessThanOrEqual(now - 3600 - 59 + 5);
  expect(last.end).toBeGreaterThanOrEqual(now - 1800 - 1);
  expect(last.end).toBeLessThanOrEqual(now - 1800 + 1);
  await box.getByRole("button", { name: "Clear overlay" }).click();
  await expect(pins).toHaveCount(0);
});

test("missions sent has a KO label", async ({ page }) => {
  await setup(page);
  await page
    .getByRole("combobox", { name: "Interface language", exact: true })
    .selectOption("ko");
  await expect(page.getByRole("region", { name: "전송된 미션" })).toContainText(
    "수락됨",
  );
});
