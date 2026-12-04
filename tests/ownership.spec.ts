import { test, expect } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import {
  ShareRobotRequestSchema,
  ShareRobotResponseSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { stubBackend, login, binary } from "./backend-stub";

const memberPermissions = [
  "robot.view",
  "robot.create",
  "robot.share",
  "media.view",
  "alert.view",
  "mission.view",
  "mission.edit",
  "mission.publish",
  "mission.upload",
  "control.lease",
  "control.command",
  "control.stop",
];

test("a viewer sees View only, no control and no sharing", async ({ page }) => {
  await stubBackend(
    page,
    ["robot.view", "media.view", "alert.view", "mission.view"],
    {
      grants: [{ subject: "user-test", username: "viewer", level: 1 }],
    },
  );
  await login(page);
  await expect(page.getByText("View only", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Acquire control" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Share" })).toHaveCount(0);
});

test("a member with a VIEW share cannot take control", async ({ page }) => {
  await stubBackend(page, memberPermissions, {
    grants: [{ subject: "user-test", username: "member", level: 1 }],
  });
  await login(page, "member2");
  await expect(page.getByText("View only", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Acquire control" }),
  ).toHaveCount(0);
});

test("a member with a DRIVE share may take control but not share", async ({
  page,
}) => {
  await stubBackend(page, memberPermissions, {
    grants: [{ subject: "user-test", username: "member", level: 2 }],
  });
  await login(page, "member2");
  await expect(
    page.getByRole("button", { name: "Acquire control" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Share" })).toHaveCount(0);
});

test("the owner shares: grants are listed, drive to a non-member is refused with the server's reason", async ({
  page,
}) => {
  const shares: ReturnType<
    typeof fromBinary<typeof ShareRobotRequestSchema>
  >[] = [];
  await stubBackend(page, memberPermissions, {
    ownerSubject: "user-test",
    ownerUsername: "member",
    grants: [{ subject: "s-v1", username: "viewer1", level: 1 }],
    handlers: {
      ShareRobot: (b) => {
        const r = fromBinary(ShareRobotRequestSchema, b);
        shares.push(r);
        if (r.level === 2 && r.username === "viewer1")
          return {
            code: "invalid_argument",
            message: "drive access can only be shared with members",
          };
        return binary(ShareRobotResponseSchema, {});
      },
    },
  });
  await login(page, "member1");
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  const own = page.locator(".robot-ownership");
  await expect(own).toContainText("You own this robot");
  await expect(own).toContainText("viewer1");
  await expect(
    page.getByRole("button", { name: "Acquire control" }),
  ).toBeVisible();
  await own.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: "Share robot" });
  await dialog.getByRole("textbox", { name: "Username" }).fill("viewer1");
  await dialog.getByRole("combobox", { name: "Access" }).selectOption("2");
  await expect(dialog).toContainText("Drive access works only for members");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "drive access can only be shared with members",
  );
  expect(shares[0].level).toBe(2);
});
