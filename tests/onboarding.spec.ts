import { expect, test, type Page } from "@playwright/test";
import { fromBinary } from "@bufbuild/protobuf";
import { binary, login, stubBackend } from "./backend-stub";
import {
  GetMyPreferencesResponseSchema,
  UpdateMyPreferencesRequestSchema,
  UpdateMyPreferencesResponseSchema,
  type UpdateMyPreferencesRequest,
} from "../src/gen/orgcs/api/v1/user_service_pb";

function preferenceHandlers(
  completed: boolean,
  language = "en",
  updates: UpdateMyPreferencesRequest[] = [],
) {
  return {
    GetMyPreferences: () =>
      binary(GetMyPreferencesResponseSchema, {
        preferences: {
          language,
          onboardingCompletedAt: completed ? { seconds: 1n } : undefined,
        },
      }),
    UpdateMyPreferences: (body: Buffer) => {
      const request = fromBinary(UpdateMyPreferencesRequestSchema, body);
      updates.push(request);
      return binary(UpdateMyPreferencesResponseSchema, {
        preferences: {
          language: request.language ?? language,
          onboardingCompletedAt: request.onboardingCompletedAt ?? {
            seconds: 1n,
          },
        },
      });
    },
  };
}

async function next(page: Page) {
  await page.getByRole("button", { name: "Next", exact: true }).click();
}

test("first-run member tour reaches Add your first robot without control calls", async ({
  page,
}) => {
  const methods: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("backend.test"))
      methods.push(request.url().split("/").at(-1)!);
  });
  const updates: UpdateMyPreferencesRequest[] = [];
  await stubBackend(page, ["robot.view", "robot.create"], {
    handlers: preferenceHandlers(false, "en", updates),
  });
  await login(page, "member1");
  await expect(
    page.getByRole("dialog", { name: "Welcome to ANSL Ground Control" }),
  ).toBeVisible();
  await next(page);
  await expect(
    page.getByRole("heading", { name: "Choose your language" }),
  ).toBeVisible();
  for (const title of [
    "Fleet list",
    "Live map",
    "Robot panel",
    "Manual, Mission, and AI",
    "STOP",
    "Missions",
  ]) {
    await next(page);
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
  }
  await next(page);
  await expect(
    page.getByRole("heading", { name: "Add your first robot" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Add your first robot", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Robot setup wizard" }),
  ).toBeVisible();
  expect(updates.at(-1)?.onboardingCompletedAt).toBeDefined();
  expect(
    methods.filter((method) =>
      /AcquireLease|IssueCommand|Send|SetOperatingMode/.test(method),
    ),
  ).toEqual([]);
});

test("tour can be skipped from the first step", async ({ page }) => {
  const updates: UpdateMyPreferencesRequest[] = [];
  await stubBackend(page, ["robot.view"], {
    handlers: preferenceHandlers(false, "en", updates),
  });
  await login(page, "viewer1");
  await page.getByRole("button", { name: "Skip tour" }).click();
  await expect(
    page.getByRole("dialog", { name: "Welcome to ANSL Ground Control" }),
  ).toHaveCount(0);
  expect(updates).toHaveLength(1);
  expect(updates[0].onboardingCompletedAt).toBeDefined();
});

test("completed tour can be replayed from the user menu", async ({ page }) => {
  await stubBackend(page, ["robot.view"], {
    handlers: preferenceHandlers(true),
  });
  await login(page, "viewer1");
  await expect(
    page.getByRole("dialog", { name: "Welcome to ANSL Ground Control" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Open user menu" }).click();
  await page.getByRole("menuitem", { name: "Show tour again" }).click();
  await expect(
    page.getByRole("dialog", { name: "Welcome to ANSL Ground Control" }),
  ).toBeVisible();
});

test("server language is loaded and later changes are persisted", async ({
  page,
}) => {
  const updates: UpdateMyPreferencesRequest[] = [];
  await stubBackend(page, ["robot.view"], {
    handlers: preferenceHandlers(true, "ko", updates),
  });
  await login(page, "viewer1");
  const language = page.getByRole("combobox", {
    name: "인터페이스 언어",
    exact: true,
  });
  await expect(language).toHaveValue("ko");
  await language.selectOption("en");
  await expect.poll(() => updates.at(-1)?.language).toBe("en");
});

test("Vietnamese can be selected, renders and is persisted", async ({
  page,
}) => {
  const updates: UpdateMyPreferencesRequest[] = [];
  await stubBackend(page, ["robot.view"], {
    handlers: preferenceHandlers(true, "en", updates),
  });
  await login(page, "viewer1");
  await page
    .getByRole("combobox", { name: "Interface language", exact: true })
    .selectOption("vi");
  await expect.poll(() => updates.at(-1)?.language).toBe("vi");
  const language = page.getByRole("combobox", {
    name: "Ngôn ngữ giao diện",
    exact: true,
  });
  await expect(language).toHaveValue("vi");
  await expect(page.locator("html")).toHaveAttribute("lang", "vi-VN");
  await expect(
    page.getByText("Điều khiển", { exact: true }).first(),
  ).toBeVisible();
});
