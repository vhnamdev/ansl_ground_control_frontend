import { test, expect, type Page } from "@playwright/test";
import { create, clone, fromBinary } from "@bufbuild/protobuf";
import {
  configurationExport,
  configurationImport,
} from "../src/lib/configuration-file";
import {
  ConfigurationModulesSchema,
  RobotConfigurationSchema,
  GetRobotConfigurationResponseSchema,
  ListRobotConfigurationRevisionsResponseSchema,
  SaveRobotConfigurationRequestSchema,
  SaveRobotConfigurationResponseSchema,
  ValidateRobotConfigurationResponseSchema,
  RestoreRobotConfigurationRequestSchema,
  RestoreRobotConfigurationResponseSchema,
} from "../src/gen/orgcs/api/v1/configuration_pb";
import { stubBackend, binary, login } from "./backend-stub";

const modules = () =>
  create(ConfigurationModulesSchema, {
    schemaVersion: 1,
    telemetry: { maxRateHz: 10, historyWindowMinutes: 15 },
    mission: { defaultSpeedMps: 1, acceptanceRadiusM: 2 },
    camera: { preferredCameraId: "front", showOverlay: true },
  });
async function configurationBackend(page: Page, owner = true) {
  let head = create(RobotConfigurationSchema, {
    robotId: "api-ugv",
    modules: { schemaVersion: 1 },
  });
  const history: (typeof head)[] = [];
  const saves: ReturnType<
    typeof fromBinary<typeof SaveRobotConfigurationRequestSchema>
  >[] = [];
  const restores: ReturnType<
    typeof fromBinary<typeof RestoreRobotConfigurationRequestSchema>
  >[] = [];
  let invalid = false;
  const stub = await stubBackend(
    page,
    ["robot.view", ...(owner ? ["robot.create"] : [])],
    {
      ownerSubject: owner ? "user-test" : "other",
      grants: owner
        ? []
        : [{ subject: "user-test", username: "viewer", level: 1 }],
      capabilities: {
        telemetry: [{ kind: 1, nominalRateHz: 10 }],
        controls: [],
        modes: [],
        cameras: [{ cameraId: "front", name: "Front" }],
        missions: { supported: true, itemKinds: [1], maxItems: 100 },
      },
      handlers: {
        GetRobotConfiguration: () =>
          binary(GetRobotConfigurationResponseSchema, { configuration: head }),
        ListRobotConfigurationRevisions: () =>
          binary(ListRobotConfigurationRevisionsResponseSchema, {
            configurations: history,
          }),
        ValidateRobotConfiguration: () =>
          binary(
            ValidateRobotConfigurationResponseSchema,
            invalid
              ? {
                  valid: false,
                  issues: [
                    {
                      fieldPath: "camera.preferredCameraId",
                      message: "Camera no longer declared",
                    },
                  ],
                }
              : { valid: true },
          ),
        SaveRobotConfiguration: (body) => {
          const req = fromBinary(SaveRobotConfigurationRequestSchema, body);
          saves.push(req);
          if (req.expectedRevision !== head.revision)
            return {
              code: "aborted",
              message: "Configuration changed; reload latest revision",
            };
          head = create(RobotConfigurationSchema, {
            robotId: "api-ugv",
            revision: head.revision + 1n,
            modules: req.modules,
            createdBy: "user-test",
            note: req.note,
          });
          history.unshift(clone(RobotConfigurationSchema, head));
          return binary(SaveRobotConfigurationResponseSchema, {
            configuration: head,
          });
        },
        RestoreRobotConfiguration: (body) => {
          const req = fromBinary(RestoreRobotConfigurationRequestSchema, body);
          restores.push(req);
          if (req.expectedRevision !== head.revision)
            return {
              code: "aborted",
              message: "Configuration changed; reload latest revision",
            };
          const old = history.find((r) => r.revision === req.sourceRevision);
          if (!old) return { code: "not_found", message: "Revision not found" };
          head = create(RobotConfigurationSchema, {
            robotId: "api-ugv",
            revision: head.revision + 1n,
            modules: old.modules,
            createdBy: "user-test",
            note: req.note,
            restoredFromRevision: req.sourceRevision,
          });
          history.unshift(clone(RobotConfigurationSchema, head));
          return binary(RestoreRobotConfigurationResponseSchema, {
            configuration: head,
          });
        },
      },
    },
  );
  return {
    ...stub,
    saves,
    restores,
    remoteChange: () => {
      head = create(RobotConfigurationSchema, {
        robotId: "api-ugv",
        revision: 5n,
        modules: modules(),
      });
      history.unshift(head);
    },
    reject: () => {
      invalid = true;
    },
  };
}
async function open(page: Page) {
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Configuration", exact: true })
    .click();
  const panel = page.getByRole("region", {
    name: "Robot configuration",
    exact: true,
  });
  await expect(panel).toContainText("Saved revision");
  return panel;
}

test("configuration import/export retains typed modules and rejects unknown or cross-robot fields", () => {
  const c = modules();
  const text = JSON.stringify(configurationExport("robot-a", c));
  expect(configurationImport(text, "robot-a")).toEqual(c);
  expect(() => configurationImport(text, "robot-b")).toThrow(/selected robot/);
  expect(() =>
    configurationImport(
      JSON.stringify({
        format: "ansl.robot-config.v1",
        robotId: "robot-a",
        modules: { schemaVersion: 2 },
      }),
      "robot-a",
    ),
  ).toThrow(/Unsupported/);
  expect(() =>
    configurationImport(
      JSON.stringify({
        format: "ansl.robot-config.v1",
        robotId: "robot-a",
        modules: { schemaVersion: 1, credentials: "secret" },
      }),
      "robot-a",
    ),
  ).toThrow();
  expect(() => configurationImport("x".repeat(65537), "robot-a")).toThrow(
    /64 KiB/,
  );
  expect(Object.keys(JSON.parse(text))).toEqual([
    "format",
    "robotId",
    "modules",
  ]);
});

test("owner saves independent modules, reloads, exports and restores as a new revision without robot commands", async ({
  page,
}) => {
  const stub = await configurationBackend(page);
  const panel = await open(page);
  await panel
    .getByRole("checkbox", { name: "Include telemetry module", exact: true })
    .check();
  await panel
    .getByRole("checkbox", { name: "Include mission module", exact: true })
    .check();
  await panel
    .getByRole("checkbox", { name: "Include camera module", exact: true })
    .check();
  await panel
    .getByRole("textbox", { name: "Revision note", exact: true })
    .fill("Initial desired settings");
  await panel
    .getByRole("button", { name: "Save new revision", exact: true })
    .click();
  expect(stub.saves).toHaveLength(0);
  await expect(page.getByRole("dialog")).toContainText(
    "The robot applies it when online.",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await expect(panel).toContainText(
    "Configuration saved and sent to the robot. It applies when the robot is online.",
  );
  await expect(panel.getByTestId("config-applied")).toContainText("pending");
  expect(stub.saves[0]).toMatchObject({
    expectedRevision: 0n,
    modules: {
      schemaVersion: 1,
      telemetry: { maxRateHz: 10 },
      mission: { defaultSpeedMps: 1 },
      camera: { preferredCameraId: "front" },
    },
  });
  await panel
    .getByRole("button", { name: "Reload configuration", exact: true })
    .click();
  await expect(
    panel.getByRole("spinbutton", { name: "Default speed (m/s)", exact: true }),
  ).toHaveValue("1");
  await panel
    .getByRole("heading", { name: "Modular configuration", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    panel.getByRole("heading", { name: "Modular configuration", exact: true }),
  ).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("configuration.png") });
  const download = page.waitForEvent("download");
  await panel
    .getByRole("button", { name: "Export configuration", exact: true })
    .click();
  const exported = await download;
  expect(exported.suggestedFilename()).toBe("api-ugv-configuration.json");
  await panel
    .getByRole("spinbutton", { name: "Default speed (m/s)", exact: true })
    .fill("2");
  await panel
    .getByRole("button", { name: "Save new revision", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await expect.poll(() => stub.saves.length).toBe(2);
  await panel.getByRole("button", { name: /Revision 1 ·/ }).click();
  await panel
    .getByRole("button", { name: "Restore as new revision", exact: true })
    .click();
  expect(stub.restores).toHaveLength(0);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await expect.poll(() => stub.restores.length).toBe(1);
  expect(stub.restores[0]).toMatchObject({
    expectedRevision: 2n,
    sourceRevision: 1n,
  });
  await expect(
    panel.getByRole("spinbutton", { name: "Default speed (m/s)", exact: true }),
  ).toHaveValue("1");
  await expect(panel.locator(".detail-row")).toContainText("3");
  expect(stub.commands).toHaveLength(0);
});

test("revision conflict preserves the draft and requires explicit reload", async ({
  page,
}) => {
  const stub = await configurationBackend(page);
  const panel = await open(page);
  await panel
    .getByRole("checkbox", { name: "Include telemetry module", exact: true })
    .check();
  await panel
    .getByRole("spinbutton", {
      name: "Requested maximum rate (Hz)",
      exact: true,
    })
    .fill("17");
  stub.remoteChange();
  await panel
    .getByRole("button", { name: "Save new revision", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await expect(panel).toContainText("Your draft is preserved.");
  await expect(
    panel.getByRole("spinbutton", {
      name: "Requested maximum rate (Hz)",
      exact: true,
    }),
  ).toHaveValue("17");
  expect(stub.saves).toHaveLength(1);
  await panel
    .getByRole("button", { name: "Reload configuration", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Reload replaces your unsaved draft.",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await expect(
    panel.getByRole("spinbutton", {
      name: "Requested maximum rate (Hz)",
      exact: true,
    }),
  ).toHaveValue("10");
  await expect(panel.locator(".detail-row")).toContainText("5");
});

test("viewer can inspect configuration but has no save import or restore actions", async ({
  page,
}) => {
  const stub = await configurationBackend(page, false);
  stub.remoteChange();
  const panel = await open(page);
  await expect(
    panel.getByRole("checkbox", {
      name: "Include mission module",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    panel.getByRole("button", { name: "Save new revision", exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Import configuration", exact: true }),
  ).toHaveCount(0);
  await panel.getByRole("button", { name: /Revision 5 ·/ }).click();
  await expect(
    panel.getByRole("button", { name: "Restore as new revision", exact: true }),
  ).toHaveCount(0);
  expect(stub.saves).toHaveLength(0);
  expect(stub.restores).toHaveLength(0);
});

test("import changes only the draft and backend validation can prevent saving", async ({
  page,
}) => {
  const stub = await configurationBackend(page);
  const panel = await open(page);
  await panel
    .getByLabel("Configuration JSON file", { exact: true })
    .setInputFiles({
      name: "configuration.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify(configurationExport("api-ugv", modules())),
      ),
    });
  await expect(panel).toContainText("Imported into draft.");
  expect(stub.saves).toHaveLength(0);
  stub.reject();
  await panel
    .getByRole("button", { name: "Save new revision", exact: true })
    .click();
  await expect(panel).toContainText("camera.preferredCameraId");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(stub.saves).toHaveLength(0);
  expect(stub.commands).toHaveLength(0);
});

test("an older backend reports unavailable configuration management without an automatic request loop", async ({
  page,
}) => {
  let reads = 0;
  await stubBackend(page, ["robot.view", "robot.create"], {
    ownerSubject: "user-test",
    handlers: {
      GetRobotConfiguration: () => {
        reads++;
        return { code: "unimplemented", message: "Configuration API absent" };
      },
      ListRobotConfigurationRevisions: () => ({
        code: "unimplemented",
        message: "Configuration API absent",
      }),
    },
  });
  await login(page);
  await page
    .getByRole("toolbar", { name: "Map overlays" })
    .getByRole("button", { name: "Health", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Configuration", exact: true })
    .click();
  const panel = page.getByRole("region", {
    name: "Robot configuration",
    exact: true,
  });
  await expect(panel).toContainText(
    "Configuration management is unavailable on this server.",
  );
  await expect(
    panel.getByRole("button", { name: "Save new revision", exact: true }),
  ).toHaveCount(0);
  await page.waitForTimeout(350);
  expect(reads).toBe(2); // One runtime lookup and one explicit editor load, with no retry loop.
});

test("configuration draft survives language changes and remains usable on mobile", async ({
  page,
}) => {
  const stub = await configurationBackend(page);
  const panel = await open(page);
  await panel
    .getByRole("checkbox", { name: "Include telemetry module", exact: true })
    .check();
  await panel
    .getByRole("spinbutton", {
      name: "Requested maximum rate (Hz)",
      exact: true,
    })
    .fill("17");
  await page
    .getByRole("combobox", { name: "Interface language", exact: true })
    .selectOption("ko");
  const korean = page.getByRole("region", { name: "로봇 설정", exact: true });
  await expect(
    korean.getByRole("heading", { name: "모듈별 설정", exact: true }),
  ).toBeVisible();
  await expect(
    korean.getByRole("spinbutton", {
      name: "요청 최대 주기 (Hz)",
      exact: true,
    }),
  ).toHaveValue("17");
  await page.setViewportSize({ width: 390, height: 844 });
  await korean
    .getByRole("spinbutton", { name: "요청 최대 주기 (Hz)", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    korean.getByRole("spinbutton", {
      name: "요청 최대 주기 (Hz)",
      exact: true,
    }),
  ).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.locator(".language-control select").selectOption("en");
  await expect(
    panel.getByRole("spinbutton", {
      name: "Requested maximum rate (Hz)",
      exact: true,
    }),
  ).toHaveValue("17");
  expect(stub.saves).toHaveLength(0);
});
