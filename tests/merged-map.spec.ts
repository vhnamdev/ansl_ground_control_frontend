import { test, expect, type Page } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import { login, mergeLocalMapsResponse, stubBackend } from "./backend-stub";
import { MergeLocalMapsRequestSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";

const member = ["robot.view", "media.view", "mission.view"];
type Req = ReturnType<typeof fromBinary<typeof MergeLocalMapsRequestSchema>>;

async function openPanel(
  page: Page,
  reply: (
    request: Req,
    count: number,
  ) =>
    | ReturnType<typeof mergeLocalMapsResponse>
    | { code: string; message: string },
) {
  const requests: Req[] = [];
  await stubBackend(page, member, {
    ownerSubject: "user-test",
    extraRobots: [
      {
        robotId: "api-ugv-2",
        displayName: "SECOND",
        vehicleType: 1,
        lat: 21,
        lng: 105,
      },
    ],
    handlers: {
      MergeLocalMaps: (body) => {
        const request = fromBinary(MergeLocalMapsRequestSchema, body);
        requests.push(request);
        return reply(request, requests.length);
      },
    },
  });
  await login(page, "member1");
  await page.getByRole("button", { name: "Merged map", exact: true }).click();
  return { panel: page.getByRole("region", { name: "Merged map" }), requests };
}

test("merge shows the grid, both robots and score", async ({ page }) => {
  const { panel, requests } = await openPanel(page, () =>
    mergeLocalMapsResponse(),
  );
  await panel.getByRole("button", { name: "Merge", exact: true }).click();
  const canvas = panel.getByRole("img", { name: "Merged map" });
  await expect(canvas).toHaveAttribute("data-state", "merged");
  await expect(canvas).toHaveAttribute("data-robots", "api-ugv,api-ugv-2");
  await expect(panel.getByRole("meter", { name: "Score" })).toHaveAttribute(
    "aria-valuenow",
    "0.91",
  );
  await expect(panel.getByRole("meter", { name: "Overlap" })).toHaveAttribute(
    "aria-valuenow",
    "0.42",
  );
  await expect(panel).toContainText("matched on 3 walls");
  expect(requests[0].robotIds).toEqual(["api-ugv", "api-ugv-2"]);
  expect(requests[0].refineOnly).toBe(false);
  expect(requests[0].hint).toBeUndefined();
  const painted = await canvas.evaluate((el: HTMLCanvasElement) => {
    const data = el
      .getContext("2d")!
      .getImageData(0, 0, el.width, el.height).data;
    const seen = new Set<string>();
    for (let i = 0; i < data.length; i += 4 * 97)
      seen.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    return seen.size;
  });
  expect(painted).toBeGreaterThan(3);
  await panel.screenshot({ path: "test-results/ui-review/merged-map.png" });
});

test("a non-accepted merge is a suggestion until the operator accepts", async ({
  page,
}) => {
  const { panel, requests } = await openPanel(page, (_r, n) =>
    mergeLocalMapsResponse({
      accepted: n > 1 ? true : false,
      score: 0.3,
      message: "weak match",
    }),
  );
  await panel.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(panel.getByRole("img", { name: "Merged map" })).toHaveAttribute(
    "data-state",
    "suggestion",
  );
  await expect(panel.getByRole("status")).toContainText("Suggestion only");
  await panel.getByRole("button", { name: "Accept anyway" }).click();
  await expect(panel).toContainText("Auto-refresh every 5 s");
  await expect
    .poll(() => requests.length, { timeout: 10_000 })
    .toBeGreaterThan(1);
  await expect(
    panel.getByRole("button", { name: "Accept anyway" }),
  ).toHaveCount(0);
});

test("refine requests carry the hint and refineOnly; nudge sends the shifted hint", async ({
  page,
}) => {
  const { panel, requests } = await openPanel(page, () =>
    mergeLocalMapsResponse(),
  );
  await panel.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(panel).toContainText("Auto-refresh every 5 s");
  await expect
    .poll(() => requests.length, { timeout: 10_000 })
    .toBeGreaterThan(1);
  expect(requests[1].refineOnly).toBe(true);
  expect(requests[1].hint?.xM).toBeCloseTo(1);

  await panel.getByRole("button", { name: "Nudge right" }).click();
  await panel.getByRole("button", { name: "Nudge right" }).click();
  await panel.getByRole("button", { name: "Rotate clockwise" }).click();
  await expect(panel.getByRole("img", { name: "Merged map" })).toHaveAttribute(
    "data-nudged",
    "true",
  );
  const before = requests.length;
  await panel.getByRole("button", { name: "Use this alignment" }).click();
  await expect.poll(() => requests.length).toBeGreaterThan(before);
  const sent = requests.find(
    (r, i) => i >= before && r.hint && r.hint.xM > 1.1,
  )!;
  expect(sent.refineOnly).toBe(true);
  // Two 0.1 m steps, then 1° clockwise about robot B (pose 3.5, 1.5).
  expect(sent.hint!.xM).toBeCloseTo(1.174, 2);
  expect(sent.hint!.yawRad).toBeCloseTo(-Math.PI / 180);
});

test("a FailedPrecondition message is shown inline", async ({ page }) => {
  const { panel } = await openPanel(page, () => ({
    code: "failed_precondition",
    message: "api-ugv has no SLAM map yet",
  }));
  await panel.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText(
    "api-ugv has no SLAM map yet",
  );
});
