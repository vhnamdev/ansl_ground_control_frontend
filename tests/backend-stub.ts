// Shared Connect stub for backend-mode Playwright specs (not a spec itself).
import { expect, type Page } from "@playwright/test";
import {
  create,
  toBinary,
  fromBinary,
  type DescMessage,
  type MessageInitShape,
} from "@bufbuild/protobuf";
import { GetMeResponseSchema } from "../src/gen/orgcs/api/v1/identity_service_pb";
import {
  RobotSchema,
  ListRobotsResponseSchema,
  WatchFleetResponseSchema,
  RegisterRobotResponseSchema,
  RegisterRobotRequestSchema,
} from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchTelemetryResponseSchema } from "../src/gen/orgcs/api/v1/telemetry_service_pb";
import {
  WatchControlResponseSchema,
  IssueCommandResponseSchema,
  IssueCommandRequestSchema,
  CommandStatus,
} from "../src/gen/orgcs/api/v1/control_service_pb";
import {
  ListAlertsResponseSchema,
  WatchAlertsResponseSchema,
  ListAuditEntriesResponseSchema,
  AcknowledgeAlertResponseSchema,
} from "../src/gen/orgcs/api/v1/audit_service_pb";
import { ListCamerasResponseSchema } from "../src/gen/orgcs/api/v1/media_service_pb";
export const binary = <T extends DescMessage>(
  schema: T,
  value: MessageInitShape<T>,
) => Buffer.from(toBinary(schema, create(schema, value)));
export function stream(...messages: Buffer[]) {
  const parts: Buffer[] = [];
  for (const message of messages) {
    const frame = Buffer.alloc(5);
    frame.writeUInt32BE(message.length, 1);
    parts.push(frame, message);
  }
  return Buffer.concat([...parts, Buffer.from([2, 0, 0, 0, 2, 123, 125])]);
}
export type ExtraRobot = {
  robotId: string;
  displayName: string;
  vehicleType?: number;
  lat: number;
  lng: number;
  valid?: boolean;
  speed?: number;
  heading?: number;
};
export type StubOptions = {
  /** Robot owner; "user-test" is the signed-in user. */
  ownerSubject?: string;
  ownerUsername?: string;
  grants?: { subject: string; username: string; level: number }[];
  /** OperatingMode reported in telemetry (1 IDLE, 2 MANUAL, 3 MISSION, 4 AI). */
  operatingMode?: number;
  rc?: { present: boolean; stale: boolean; channelsUs: number[] };
  /** Mission progress reported by the main robot. */
  mission?: {
    missionId: string;
    version: number;
    checksum?: string;
    state: number;
    currentIndex: number;
    totalItems: number;
  };
  satellites?: number;
  /** Tuning parameters reported by the main robot (state.parameters). */
  parameters?: {
    name: string;
    label: string;
    unit: string;
    value: number;
    min: number;
    max: number;
  }[];
  /** Cameras of the main robot (ListCameras answers with them too). */
  cameras?: { cameraId: string; name: string }[];
  /** Extra control capabilities (CommandKind numbers) of the main robot. */
  controls?: number[];
  armed?: boolean;
  /** The RC selects the mode: no SET_OPERATING_MODE capability. */
  rcSelectsMode?: boolean;
  /** PX4 mode string reported by the main robot (default HOLD). */
  px4Mode?: string;
  /** More robots (same owner/grants), each streaming one state. */
  extraRobots?: ExtraRobot[];
  /** Extra RPC handlers: a response body, a Connect error, or undefined to fall through. */
  handlers?: Record<
    string,
    (request: Buffer) => Buffer | { code: string; message: string } | undefined
  >;
};
/** The role the dev user plays, from its permissions (spec §7.1). */
export function roleOf(permissions: string[]) {
  if (permissions.includes("user.manage")) return "admin";
  if (permissions.includes("robot.create")) return "member";
  return "viewer";
}
export async function stubBackend(
  page: Page,
  permissions: string[],
  options: StubOptions = {},
) {
  const robot = create(RobotSchema, {
    robotId: "api-ugv",
    displayName: "API ROBOT",
    vehicleType: 1,
    model: "Backend sim",
    enabled: true,
    connectivity: 2,
    ownerSubject: options.ownerSubject ?? "user-owner",
    ownerUsername: options.ownerUsername ?? "member1",
    grants: options.grants ?? [],
    identity: { simulated: true, adapterName: "ROS 2" },
    capabilities: {
      controls: [
        {
          kind: 1,
          frame: 4,
          limits: { maxLinearXMps: 1, maxAngularZRadps: 0.5 },
          allowedModes: ["MANUAL"],
        },
        { kind: 3 },
        ...(options.rcSelectsMode ? [] : [{ kind: 14 }]),
        ...(options.controls ?? []).map((kind) => ({ kind })),
      ],
      cameras: options.cameras ?? [],
      missions: { supported: true, itemKinds: [1] },
      modes: ["HOLD", "MANUAL"],
    },
  });
  const extras = (options.extraRobots ?? []).map((x) =>
    create(RobotSchema, {
      robotId: x.robotId,
      displayName: x.displayName,
      vehicleType: x.vehicleType ?? 2,
      enabled: true,
      connectivity: 2,
      ownerSubject: options.ownerSubject ?? "user-owner",
      ownerUsername: options.ownerUsername ?? "member1",
      grants: options.grants ?? [],
      identity: { simulated: true, adapterName: "mavlink" },
      capabilities: { controls: [], cameras: [], modes: [] },
    }),
  );
  const registry = [robot, ...extras];
  let valid = true;
  let latitude = 21.029;
  let longitude = 105.853;
  let freshness = 1;
  let commandStatus = CommandStatus.ACCEPTED;
  const auth: string[] = [];
  const commands: ReturnType<
    typeof fromBinary<typeof IssueCommandRequestSchema>
  >[] = [];
  await page.route("http://backend.test/**", async (route) => {
    const req = route.request();
    const method = new URL(req.url()).pathname.split("/").at(-1);
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST,OPTIONS",
      "access-control-allow-headers": "*",
    };
    if (req.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    auth.push(req.headers()["authorization"] ?? "");
    let body: Buffer;
    let streaming = false;
    const extra = options.handlers?.[method ?? ""]?.(
      req.postDataBuffer() ?? Buffer.alloc(0),
    );
    if (extra && !Buffer.isBuffer(extra)) {
      const status =
        { invalid_argument: 400, permission_denied: 403, not_found: 404 }[
          extra.code
        ] ?? 500;
      await route.fulfill({
        status,
        headers,
        contentType: "application/json",
        body: JSON.stringify(extra),
      });
      return;
    }
    if (extra) {
      await route.fulfill({
        status: 200,
        headers,
        contentType: "application/proto",
        body: extra,
      });
      return;
    }
    switch (method) {
      case "GetMe":
        body = binary(GetMeResponseSchema, {
          principal: {
            subject: "user-test",
            username: roleOf(permissions),
            roles: [roleOf(permissions)],
            groups: ["lab-a"],
            permissions,
          },
        });
        break;
      case "ListRobots":
        body = binary(ListRobotsResponseSchema, { robots: registry });
        break;
      case "WatchFleet":
        body = stream(
          ...registry.map((r) =>
            binary(WatchFleetResponseSchema, {
              event: { case: "upsert", value: r },
            }),
          ),
        );
        streaming = true;
        break;
      case "WatchTelemetry":
        body = stream(
          binary(WatchTelemetryResponseSchema, {
            update: {
              case: "state",
              value: {
                robotId: robot.robotId,
                freshness,
                ageMs: 25n,
                state: {
                  header: {
                    robotId: robot.robotId,
                    sessionId: "test",
                    sequence: 1n,
                  },
                  position: { latitudeDeg: latitude, longitudeDeg: longitude },
                  positionValid: valid,
                  quality: 3,
                  headingDeg: 45,
                  groundSpeedMps: 0.5,
                  battery: { percent: 75, availability: 1 },
                  mode: {
                    mode: options.px4Mode ?? "HOLD",
                    armed: options.armed ?? false,
                    operatingMode: options.operatingMode ?? 1,
                    rc: options.rc,
                  },
                  control: { watchdogTripped: false },
                  mission: options.mission,
                  satellites: options.satellites ?? 12,
                  parameters: options.parameters ?? [],
                  vehicle: {
                    case: "ugv",
                    value: { leftWheelMps: 0.5, rightWheelMps: 0.5 },
                  },
                },
              },
            },
          }),
          ...(options.extraRobots ?? []).map((x) =>
            binary(WatchTelemetryResponseSchema, {
              update: {
                case: "state",
                value: {
                  robotId: x.robotId,
                  freshness: 1,
                  ageMs: 30n,
                  state: {
                    header: {
                      robotId: x.robotId,
                      sessionId: "test",
                      sequence: 1n,
                    },
                    position: { latitudeDeg: x.lat, longitudeDeg: x.lng },
                    positionValid: x.valid ?? true,
                    quality: 3,
                    headingDeg: x.heading ?? 90,
                    groundSpeedMps: x.speed ?? 1.25,
                    battery: { percent: 64, voltageV: 24.1, availability: 1 },
                    mode: { mode: "AUTO", armed: true, operatingMode: 3 },
                    satellites: x.valid === false ? 0 : 9,
                  },
                },
              },
            }),
          ),
        );
        streaming = true;
        break;
      case "WatchControl":
        body = stream(
          binary(WatchControlResponseSchema, {
            event: {
              case: "lease",
              value: { robotId: robot.robotId, reason: "snapshot" },
            },
          }),
        );
        streaming = true;
        break;
      case "WatchAlerts":
        body = stream(
          binary(WatchAlertsResponseSchema, {
            alert: {
              alertId: "alert-1",
              robotId: robot.robotId,
              code: "link.stale",
              message: "Test backend warning",
              state: 1,
            },
          }),
        );
        streaming = true;
        break;
      case "ListAlerts":
        body = binary(ListAlertsResponseSchema, {
          alerts: [
            {
              alertId: "alert-1",
              robotId: robot.robotId,
              code: "link.stale",
              message: "Test backend warning",
              state: 1,
            },
          ],
        });
        break;
      case "ListAuditEntries":
        body = binary(ListAuditEntriesResponseSchema, {
          entries: [
            {
              entryId: "audit-1",
              actorName: "operator",
              action: "control.stop",
              robotId: robot.robotId,
            },
          ],
        });
        break;
      case "ListCameras":
        body = binary(ListCamerasResponseSchema, {
          cameras: (options.cameras ?? []).map((c) => ({ descriptor: c })),
        });
        break;
      // Seeds and history the app loads on connect / robot selection: an
      // empty protobuf message is a valid "nothing yet" for each of them.
      case "GetLatestStates":
      case "GetLease":
      case "ListCommands":
      case "GetStateHistory":
      case "ListMissions":
      case "ListUploads":
      case "ListRobotEvents":
      case "ListUsers":
      case "ListPasswordResetRequests":
        body = Buffer.alloc(0);
        break;
      case "IssueCommand": {
        const command = fromBinary(
          IssueCommandRequestSchema,
          req.postDataBuffer()!,
        );
        commands.push(command);
        body = binary(IssueCommandResponseSchema, {
          command: {
            commandId: "cmd-test",
            robotId: robot.robotId,
            status: commandStatus,
            message:
              commandStatus === CommandStatus.APPLIED
                ? "Observed effect"
                : "Edge received command",
          },
        });
        break;
      }
      case "AcknowledgeAlert":
        body = binary(AcknowledgeAlertResponseSchema, {
          alert: {
            alertId: "alert-1",
            robotId: robot.robotId,
            code: "link.stale",
            message: "Test backend warning",
            state: 2,
          },
        });
        break;
      case "RegisterRobot": {
        const input = fromBinary(
          RegisterRobotRequestSchema,
          req.postDataBuffer()!,
        );
        const added = create(RobotSchema, {
          robotId: input.robotId,
          displayName: input.displayName,
          vehicleType: input.vehicleType,
          model: input.model,
          ownerSubject: "user-test",
          ownerUsername: "member",
          enabled: true,
          connectivity: 1,
        });
        registry.push(added);
        body = binary(RegisterRobotResponseSchema, { robot: added });
        break;
      }
      default:
        await route.fulfill({
          status: 404,
          headers,
          contentType: "application/json",
          body: JSON.stringify({
            code: "not_found",
            message: `Unexpected test method ${method}`,
          }),
        });
        return;
    }
    await route.fulfill({
      status: 200,
      headers,
      contentType: streaming
        ? "application/connect+proto"
        : "application/proto",
      body,
    });
  });
  return {
    auth,
    commands,
    setPosition: (lat: number, lng: number) => {
      latitude = lat;
      longitude = lng;
      valid = true;
      freshness = 1;
    },
    setInvalid: () => {
      valid = false;
      freshness = 2;
    },
    setApplied: () => {
      commandStatus = CommandStatus.APPLIED;
    },
  };
}
/** Opens "Advanced connection settings" in the sign-in dialog. */
export async function openAdvanced(page: Page) {
  await page
    .locator("details.advanced-settings")
    .evaluate((d) => ((d as HTMLDetailsElement).open = true));
}
export async function login(page: Page, user = "viewer1") {
  await page.goto("/");
  await openAdvanced(page);
  // The sign-in dialog opens by itself on first visit.
  await page
    .getByRole("combobox", { name: "Authentication" })
    .selectOption("dev");
  await page
    .getByRole("textbox", { name: "API URL" })
    .fill("http://backend.test");
  await page
    .getByRole("combobox", { name: "Development user" })
    .selectOption(user);
  await page
    .getByRole("button", { name: "Connect backend", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "API ROBOT" })).toBeVisible();
}
