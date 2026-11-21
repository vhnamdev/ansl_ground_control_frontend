import { test, expect } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import {
  CreateUserRequestSchema,
  CreateUserResponseSchema,
  DeleteUserRequestSchema,
  DeleteUserResponseSchema,
  ListUsersResponseSchema,
  ResetPasswordRequestSchema,
  ResetPasswordResponseSchema,
} from "../src/gen/orgcs/api/v1/user_service_pb";
import {
  DecidePasswordResetRequestSchema,
  DecidePasswordResetResponseSchema,
  ListPasswordResetRequestsResponseSchema,
  RequestPasswordResetRequestSchema,
  RequestPasswordResetResponseSchema,
} from "../src/gen/orgcs/api/v1/user_service_pb";
import { stubBackend, login, binary, openAdvanced } from "./backend-stub";

const adminPermissions = [
  "robot.view",
  "media.view",
  "alert.view",
  "mission.view",
  "fleet.maintain",
  "user.manage",
  "control.stop",
  "control.revoke",
  "audit.view",
  "alert.ack",
];

test("an admin manages accounts: create a member, reset a password, delete with the typed username", async ({
  page,
}) => {
  const created: ReturnType<
    typeof fromBinary<typeof CreateUserRequestSchema>
  >[] = [];
  const deleted: string[] = [];
  const resets: ReturnType<
    typeof fromBinary<typeof ResetPasswordRequestSchema>
  >[] = [];
  const users = [
    {
      subject: "s-m1",
      username: "member1",
      role: "member",
      email: "m1@lab.test",
      enabled: true,
    },
    {
      subject: "s-v1",
      username: "viewer1",
      role: "viewer",
      email: "v1@lab.test",
      enabled: true,
    },
  ];
  await stubBackend(page, adminPermissions, {
    handlers: {
      ListUsers: () => binary(ListUsersResponseSchema, { users }),
      CreateUser: (b) => {
        const r = fromBinary(CreateUserRequestSchema, b);
        created.push(r);
        const u = {
          subject: "s-new",
          username: r.username,
          role: r.role,
          email: r.email,
          enabled: true,
        };
        users.push(u);
        return binary(CreateUserResponseSchema, { user: u });
      },
      ResetPassword: (b) => {
        resets.push(fromBinary(ResetPasswordRequestSchema, b));
        return binary(ResetPasswordResponseSchema, {});
      },
      DeleteUser: (b) => {
        deleted.push(fromBinary(DeleteUserRequestSchema, b).username);
        return binary(DeleteUserResponseSchema, {});
      },
    },
  });
  await login(page, "admin");
  await page.getByRole("button", { name: "Users", exact: true }).click();
  const table = page.locator(".users-table");
  await expect(table).toContainText("member1");
  await expect(table).toContainText("viewer1");

  await page.getByRole("button", { name: "New account" }).click();
  const form = page.getByRole("dialog", { name: "New account" });
  await form.getByRole("textbox", { name: "Username" }).fill("pilot01");
  await form.getByRole("textbox", { name: "Email" }).fill("pilot01@lab.test");
  await form.getByRole("combobox", { name: "Role" }).selectOption("member");
  await form.getByLabel("Password", { exact: true }).fill("short");
  await expect(
    form.getByRole("button", { name: "Create account" }),
  ).toBeDisabled();
  await form.getByLabel("Password", { exact: true }).fill("a-long-password-1");
  await form.getByRole("button", { name: "Create account" }).click();
  await expect(table).toContainText("pilot01");
  expect(created).toHaveLength(1);
  expect(created[0].username).toBe("pilot01");
  expect(created[0].role).toBe("member");
  expect(created[0].email).toBe("pilot01@lab.test");
  expect(created[0].password).toBe("a-long-password-1");

  await page
    .getByRole("button", { name: "Reset password for member1" })
    .click();
  const reset = page.getByRole("dialog", { name: "Reset password" });
  await reset.getByLabel("New password").fill("another-password-2");
  await reset.getByRole("button", { name: "Set password" }).click();
  await expect(reset).toHaveCount(0);
  expect(resets[0].username).toBe("member1");
  expect(resets[0].temporary).toBe(false);

  await page.getByRole("button", { name: "Delete viewer1" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete account" });
  const del = confirm.getByRole("button", { name: "Delete account" });
  await expect(del).toBeDisabled();
  await confirm
    .getByRole("textbox", { name: "Type the username to confirm" })
    .fill("viewer");
  await expect(del).toBeDisabled();
  await confirm
    .getByRole("textbox", { name: "Type the username to confirm" })
    .fill("viewer1");
  await del.click();
  await expect(confirm).toHaveCount(0);
  expect(deleted).toEqual(["viewer1"]);
});

test("members and viewers do not see the Users page", async ({ page }) => {
  await stubBackend(page, [
    "robot.view",
    "robot.create",
    "robot.share",
    "mission.view",
    "control.lease",
    "control.command",
    "control.stop",
  ]);
  await login(page, "member1");
  await expect(
    page.getByRole("button", { name: "Users", exact: true }),
  ).toHaveCount(0);
});

test("forgot password sends a request to the admins without signing in", async ({
  page,
}) => {
  const asked: string[] = [];
  const stub = await stubBackend(page, [], {
    handlers: {
      RequestPasswordReset: (b) => {
        asked.push(fromBinary(RequestPasswordResetRequestSchema, b).username);
        return binary(RequestPasswordResetResponseSchema, {});
      },
    },
  });
  await page.goto("/");
  await openAdvanced(page);
  await page
    .getByRole("textbox", { name: "API URL" })
    .fill("http://backend.test");
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByRole("textbox", { name: "Your username" }).fill("member1");
  await page.getByRole("button", { name: "Ask an administrator" }).click();
  await expect(
    page.getByText("An administrator will review your request"),
  ).toBeVisible();
  expect(asked).toEqual(["member1"]);
  // No token: the user is not signed in.
  expect(stub.auth).toEqual([""]);
});

test("an admin approves or rejects password reset requests", async ({
  page,
}) => {
  const decisions: { id: string; approve: boolean }[] = [];
  let requests = [
    { requestId: "r-1", username: "member1", email: "m1@lab.test", status: 1 },
    { requestId: "r-2", username: "viewer1", email: "v1@lab.test", status: 1 },
  ];
  await stubBackend(page, adminPermissions, {
    handlers: {
      ListPasswordResetRequests: () =>
        binary(ListPasswordResetRequestsResponseSchema, { requests }),
      DecidePasswordReset: (b) => {
        const d = fromBinary(DecidePasswordResetRequestSchema, b);
        decisions.push({ id: d.requestId, approve: d.approve });
        requests = requests.filter((r) => r.requestId !== d.requestId);
        return binary(DecidePasswordResetResponseSchema, {
          request: { requestId: d.requestId, status: d.approve ? 2 : 3 },
        });
      },
    },
  });
  await login(page, "admin");
  await expect(
    page
      .getByRole("button", { name: "Users", exact: true })
      .locator(".rail-notification"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Users", exact: true }).click();
  const box = page.locator(".reset-requests");
  await expect(box).toContainText("member1");
  await expect(box).toContainText("m1@lab.test");
  await box.getByRole("button", { name: "Approve reset for member1" }).click();
  await expect(box).not.toContainText("member1");
  await box.getByRole("button", { name: "Reject reset for viewer1" }).click();
  await expect(box).toContainText("No open requests");
  expect(decisions).toEqual([
    { id: "r-1", approve: true },
    { id: "r-2", approve: false },
  ]);
});
