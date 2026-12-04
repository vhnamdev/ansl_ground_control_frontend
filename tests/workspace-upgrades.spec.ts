import { test, expect } from "@playwright/test";

// The app opens the backend sign-in on first visit; these tests use the
// local mock workspace.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("ansl-mock-chosen", "1"),
  );
});

test("waypoints can be dragged, undone, saved and locked during mission simulation", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Plan mission", exact: true }).click();
  const marker = page.getByRole("button", {
    name: "Move waypoint 1",
    exact: true,
  });
  await expect(marker).toBeVisible();
  const coordinates = page.locator(".waypoint-row .mono").first();
  const before = await coordinates.textContent();
  const bounds = await marker.boundingBox();
  expect(bounds).toBeTruthy();
  await page.mouse.move(
    bounds!.x + bounds!.width / 2,
    bounds!.y + bounds!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(bounds!.x + 50, bounds!.y + 20, { steps: 15 });
  await page.mouse.up();
  await expect(coordinates).not.toHaveText(before!);
  await page.getByRole("button", { name: "Undo waypoint change" }).click();
  await expect(coordinates).toHaveText(before!);
  await marker.focus();
  await page.keyboard.press("ArrowRight");
  await expect(coordinates).not.toHaveText(before!);
  const moved = await coordinates.textContent();
  await page.reload();
  await page.getByRole("button", { name: "Plan mission", exact: true }).click();
  await expect(coordinates).toHaveText(moved!);
  await page
    .getByRole("button", { name: "Validate mission", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Run in simulator", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Move waypoint 1", exact: true }),
  ).toHaveCount(0);
});

test("light/dark and Korean/English preferences update the interface and persist", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  // First visit follows the OS setting; start from dark to test the switch.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page
    .getByRole("combobox", { name: "Interface language", exact: true })
    .selectOption("ko");
  await expect(
    page.getByRole("heading", { name: "실시간 운영", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "로봇", exact: true }).click();
  await expect(
    page.getByRole("heading", {
      name: "로봇 등록 관리",
      exact: true,
      level: 1,
    }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "로봇 유형 필터" })
    .selectOption("USV");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page
    .getByRole("combobox", { name: "로봇 유형 필터" })
    .selectOption("All types");
  await expect(page.locator("tbody tr")).toHaveCount(5);
  await page.getByRole("button", { name: "실시간 운영", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "지도에서 ATLAS 선택" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/light-korean-desktop.png",
    fullPage: true,
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "실시간 운영", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page
    .getByRole("combobox", { name: "인터페이스 언어" })
    .selectOption("en");
  await expect(
    page.getByRole("heading", { name: "Live operations", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("register all vehicle types, connect/disconnect simulator and save an edge gateway without network traffic", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  for (const [index, type] of ["UGV", "USV", "UAV"].entries()) {
    await page
      .locator("main")
      .getByRole("button", { name: "Add robot", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: new RegExp(`^${type}`) }).click();
    await dialog
      .getByRole("textbox", { name: "Robot ID", exact: true })
      .fill(`${type.toLowerCase()}-test`);
    await dialog
      .getByRole("textbox", { name: "Robot name", exact: true })
      .fill(`${type} DEMO`);
    await dialog
      .getByRole("textbox", { name: "Robot model", exact: true })
      .fill("Test platform");
    await dialog
      .getByRole("button", { name: "Add & connect simulator", exact: true })
      .click();
    await expect(page.locator("tbody tr")).toHaveCount(6 + index);
    const row = page.locator("tbody tr").filter({ hasText: `${type} DEMO` });
    await expect(row).toContainText("Online");
  }
  await page
    .getByRole("button", { name: "Connection UGV DEMO", exact: true })
    .click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(
    page.locator("tbody tr").filter({ hasText: "UGV DEMO" }),
  ).toContainText("Offline");
  await page
    .getByRole("button", { name: "Connection UGV DEMO", exact: true })
    .click();
  await page.getByRole("button", { name: "Edge Gateway", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Gateway URL", exact: true })
    .fill("ftp://gateway.example");
  await page
    .getByRole("button", { name: "Save configuration", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "valid HTTP(S)",
  );
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("gateway.example")) requests.push(request.url());
  });
  await page
    .getByRole("textbox", { name: "Gateway URL", exact: true })
    .fill("https://gateway.example/connect");
  await page
    .getByRole("button", { name: "Save configuration", exact: true })
    .click();
  await expect(
    page.locator('.toast[data-toast-kind="info"]').filter({
      hasText: "Backend connection is not active",
    }),
  ).toContainText("Backend connection is not active");
  await page.reload();
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(8);
  await expect(
    page.locator("tbody tr").filter({ hasText: "USV DEMO" }),
  ).toContainText("Offline");
  await page
    .getByRole("button", { name: "Connection UGV DEMO", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Gateway URL", exact: true }),
  ).toHaveValue("https://gateway.example/connect");
  expect(requests).toEqual([]);
});

test("duplicate robot IDs are rejected and Korean mobile connection form stays usable", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await page
    .locator("main")
    .getByRole("button", { name: "Add robot", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Robot ID", exact: true })
    .fill("ugv-001");
  await page
    .getByRole("textbox", { name: "Robot name", exact: true })
    .fill("Duplicate");
  await page
    .getByRole("textbox", { name: "Robot model", exact: true })
    .fill("Demo");
  await page
    .getByRole("button", { name: "Add & connect simulator", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "already exists",
  );
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page
    .getByRole("combobox", { name: "Interface language", exact: true })
    .selectOption("ko");
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .locator("main")
    .getByRole("button", { name: "로봇 추가", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "추가 및 시뮬레이터 연결" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: "test-results/korean-mobile-connection.png",
    fullPage: true,
  });
});

test("recenter places the selected marker at the map center with multiple robots", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Select RANGER", exact: true })
    .click();
  const marker = page.getByRole("button", {
    name: "Select RANGER on map",
    exact: true,
  });
  await expect(marker).toBeVisible();
  await page
    .getByRole("button", { name: "Center selected robot", exact: true })
    .click();
  await expect
    .poll(async () => {
      const point = (await marker.boundingBox())!;
      const map = (await page.locator(".maplibregl-canvas").boundingBox())!;
      return Math.hypot(
        point.x + point.width / 2 - map.x - map.width / 2,
        point.y + point.height / 2 - map.y - map.height / 2,
      );
    })
    .toBeLessThan(2);
});
