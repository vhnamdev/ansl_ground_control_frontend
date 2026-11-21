"use client";
import {
  createClient,
  type Interceptor,
  ConnectError,
  Code,
} from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { FleetService } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { TelemetryService } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { MissionService } from "@/gen/orgcs/api/v1/mission_service_pb";
import { ControlService } from "@/gen/orgcs/api/v1/control_service_pb";
import { MediaService } from "@/gen/orgcs/api/v1/media_service_pb";
import {
  AuditService,
  AlertService,
} from "@/gen/orgcs/api/v1/audit_service_pb";
import { IdentityService } from "@/gen/orgcs/api/v1/identity_service_pb";
import { UserService } from "@/gen/orgcs/api/v1/user_service_pb";
export function createApi(
  baseUrl: string,
  getToken: () => Promise<string | undefined>,
) {
  const auth: Interceptor = (next) => async (request) => {
    const token = await getToken();
    if (token) request.header.set("Authorization", `Bearer ${token}`);
    return next(request);
  };
  const transport = createConnectTransport({
    baseUrl,
    useBinaryFormat: true,
    interceptors: [auth],
  });
  return {
    identity: createClient(IdentityService, transport),
    fleet: createClient(FleetService, transport),
    telemetry: createClient(TelemetryService, transport),
    mission: createClient(MissionService, transport),
    control: createClient(ControlService, transport),
    media: createClient(MediaService, transport),
    audit: createClient(AuditService, transport),
    alerts: createClient(AlertService, transport),
    users: createClient(UserService, transport),
  };
}
export type BackendApi = ReturnType<typeof createApi>;
export function apiError(error: unknown) {
  const e = ConnectError.from(error);
  return e.code === Code.Unavailable
    ? `${e.rawMessage} · Check API URL and ORGCS_CORS_ALLOWED_ORIGINS for this browser origin.`
    : e.rawMessage;
}
