import { test, expect } from "@playwright/test";
import { stubBackend, login } from "./backend-stub";

test("backend viewer receives real streams, SIM and stale indicators; capability/permission gates; invalid positions disappear", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const stub = await stubBackend(page, [
    "robot.view",
    "media.view",
    "alert.view",
    "mission.view",
  ]);
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Acquire control" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "STOP · network command" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Select API ROBOT on map" }),
  ).toBeVisible();
  await expect(page.locator(".backend-telemetry")).toContainText("SIM");
  await expect(page.locator(".backend-telemetry")).toContainText("75.00");
  stub.setInvalid();
  await expect(
    page.getByRole("button", { name: "Select API ROBOT on map" }),
  ).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator(".backend-telemetry")).toContainText("STALE");
  await expect(page.locator(".backend-telemetry")).toContainText(
    "Invalid position",
  );
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await expect(
    page
      .locator("main")
      .getByRole("button", { name: "Add robot", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Alerts & audit", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Acknowledge", exact: true }),
  ).toHaveCount(0);
  expect(
    stub.auth.every((value) => value === "Bearer dev:viewer1"),
  ).toBeTruthy();
  expect(errors).toEqual([]);
});

test("admin has network STOP without teleop; ACCEPTED differs from APPLIED; admins cannot register robots", async ({
  page,
}) => {
  const stub = await stubBackend(page, [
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
  ]);
  await login(page, "admin");
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Acquire control" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "STOP · network command" }).click();
  await expect(page.locator(".command-result").first()).toContainText(
    "ACCEPTED",
  );
  expect(stub.commands[0].command.case).toBe("stopMotion");
  expect(stub.commands[0].leaseId).toBe("");
  expect(stub.commands[0].confirmed).toBe(false);
  expect(stub.commands[0].requestId).toMatch(/^[A-Za-z0-9-]{1,64}$/);
  stub.setApplied();
  await page.getByRole("button", { name: "STOP · network command" }).click();
  await expect(page.locator(".command-result").first()).toContainText(
    "APPLIED",
  );
  // One request id per user action.
  expect(stub.commands[1].requestId).not.toBe(stub.commands[0].requestId);
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await expect(
    page
      .locator("main")
      .getByRole("button", { name: "Add robot", exact: true }),
  ).toBeDisabled();
  expect(stub.auth.every((value) => value === "Bearer dev:admin")).toBeTruthy();
});

test("a member registers a robot (becomes its owner) through an authenticated RPC", async ({
  page,
}) => {
  const stub = await stubBackend(page, [
    "robot.view",
    "robot.create",
    "robot.share",
    "media.view",
    "alert.view",
    "mission.view",
    "control.lease",
    "control.command",
    "control.stop",
  ]);
  await login(page, "member1");
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await page.getByRole("button", { name: "Robots", exact: true }).click();
  await page
    .locator("main")
    .getByRole("button", { name: "Add robot", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Access groups" }),
  ).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "Robot ID", exact: true })
    .fill("api-new");
  await page
    .getByRole("textbox", { name: "Robot name", exact: true })
    .fill("API REGISTERED");
  await page
    .getByRole("textbox", { name: "Robot model", exact: true })
    .fill("Test model");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add robot", exact: true })
    .click();
  await expect(
    page.locator("tbody tr").filter({ hasText: "API REGISTERED" }),
  ).toBeVisible();
  expect(
    stub.auth.every((value) => value === "Bearer dev:member1"),
  ).toBeTruthy();
});

test("geographic basemap follows valid GPS, pauses on manual pan and resumes on recenter", async ({
  page,
}) => {
  const tiles: string[] = [];
  await page.route("https://tile.openstreetmap.org/**", async (route) => {
    tiles.push(route.request().url());
    await route.fulfill({
      contentType: "image/png",
      path: "tests/fixtures/map-tile.png",
      headers: {
        "cache-control": "public, max-age=604800",
        "access-control-allow-origin": "*",
      },
    });
  });
  const stub = await stubBackend(page, [
    "robot.view",
    "media.view",
    "alert.view",
    "mission.view",
  ]);
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect.poll(() => tiles.length).toBeGreaterThan(0);
  await expect(
    page.getByRole("link", { name: "OpenStreetMap", exact: true }),
  ).toBeVisible();
  const center = page.getByTestId("map-center");
  await expect(center).toContainText("21.029000");
  stub.setPosition(37.56, 126.97);
  await expect(center).toContainText("37.560000");
  await expect(center).toContainText("126.970000");
  const follow = page.getByRole("button", {
    name: "Follow selected robot",
    exact: true,
  });
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  const canvas = page.locator(".maplibregl-canvas");
  const bounds = (await canvas.boundingBox())!;
  // The Health overlay is a floating panel that can cover part of the canvas: start the
  // drag on a point where the map canvas itself is the topmost element.
  const start = await page.evaluate(
    ([x, y, w, h]) => {
      for (const fx of [0.4, 0.3, 0.5, 0.2, 0.6, 0.7])
        for (const fy of [0.65, 0.5, 0.35, 0.8, 0.2]) {
          const px = x + w * fx;
          const py = y + h * fy;
          const el = document.elementFromPoint(px, py);
          if (el?.classList.contains("maplibregl-canvas")) return [px, py];
        }
      return null;
    },
    [bounds.x, bounds.y, bounds.width, bounds.height],
  );
  expect(start, "a free spot on the map canvas").not.toBeNull();
  await page.mouse.move(start![0], start![1]);
  await page.mouse.down();
  await page.mouse.move(start![0] + 40, start![1] + 20, { steps: 15 });
  await page.mouse.up();
  await expect(follow).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".map-canvas")).toHaveAttribute(
    "data-map-moving",
    "false",
  );
  const panned = await center.textContent();
  stub.setPosition(37.57, 126.98);
  await expect(page.locator(".backend-telemetry .position-card")).toContainText(
    "37.570000",
  );
  await expect(center).toHaveText(panned!);
  await page
    .getByRole("button", { name: "Center selected robot", exact: true })
    .click();
  await expect(center).toContainText("37.570000");
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  stub.setInvalid();
  await expect(
    page.getByText("GPS unavailable · map follow paused", { exact: true }),
  ).toBeVisible();
  await expect(center).toContainText("37.570000");
});

test("tile failures keep GPS markers available and show a clear basemap warning", async ({
  page,
}) => {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.abort("failed"),
  );
  await stubBackend(page, [
    "robot.view",
    "media.view",
    "alert.view",
    "mission.view",
  ]);
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect(
    page.getByText(
      "Basemap unavailable · check map server or internet connection",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select API ROBOT on map" }),
  ).toBeVisible();
  await expect(page.getByTestId("map-center")).toContainText("21.029000");
});

test("satellite basemap: switching requests imagery tiles and shows the imagery attribution; street brings OSM back", async ({
  page,
}) => {
  const tile =
    (urls: string[]) => async (route: import("@playwright/test").Route) => {
      urls.push(route.request().url());
      await route.fulfill({
        contentType: "image/png",
        path: "tests/fixtures/map-tile.png",
        headers: { "access-control-allow-origin": "*" },
      });
    };
  const osm: string[] = [];
  const sat: string[] = [];
  await page.route("https://tile.openstreetmap.org/**", tile(osm));
  await page.route("https://server.arcgisonline.com/**", tile(sat));
  await stubBackend(page, [
    "robot.view",
    "media.view",
    "alert.view",
    "mission.view",
  ]);
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await expect.poll(() => osm.length).toBeGreaterThan(0);
  expect(sat).toHaveLength(0);
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await expect.poll(() => sat.length).toBeGreaterThan(0);
  expect(sat[0]).toMatch(/World_Imagery\/MapServer\/tile\/\d+\/\d+\/\d+/);
  const attribution = page.locator(".maplibregl-ctrl-attrib");
  await expect(attribution).toContainText("Esri");
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Street map", exact: true }).click();
  await expect(attribution).not.toContainText("Esri");
  await expect(
    page.getByRole("link", { name: "OpenStreetMap", exact: true }),
  ).toBeVisible();
});
