"use client";
// Connect clients for every backend service, with the auth interceptor.
import {
  createClient,
  type Interceptor,
  ConnectError,
  Code,
  type Transport,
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
import { TeamService } from "@/gen/orgcs/api/v1/team_service_pb";
import { UserService } from "@/gen/orgcs/api/v1/user_service_pb";
export function createApi(
  baseUrl: string,
  getToken: () => Promise<string | undefined>,
) {
  const auth: Interceptor = (next) => async (request) => {
    const token = await getToken();
    if (
      !token &&
      !request.url.endsWith("/orgcs.api.v1.UserService/RequestPasswordReset")
    ) {
      throw new ConnectError(
        "Sign in is required before opening this connection.",
        Code.Unauthenticated,
      );
    }
    if (token) request.header.set("Authorization", `Bearer ${token}`);
    return next(request);
  };
  const unaryTransport = createConnectTransport({
    baseUrl,
    useBinaryFormat: true,
    interceptors: [auth],
  });
  // Browsers allow only 6 HTTP/1.1 connections per host across all tabs, and
  // long-lived streams hold theirs open. Streams use a second host name so
  // unary calls (lease renewals, STOP, commands) never queue behind them.
  const streamTransport = createConnectTransport({
    baseUrl: streamBaseUrl(baseUrl),
    useBinaryFormat: true,
    interceptors: [auth],
  });
  const transport: Transport = {
    unary: (...args) => unaryTransport.unary(...args),
    stream: (...args) => streamTransport.stream(...args),
  };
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
    team: createClient(TeamService, transport),
  };
}
export type BackendApi = ReturnType<typeof createApi>;

/** Host for streaming RPCs: NEXT_PUBLIC_API_STREAM_URL, else the loopback alias of a local API, else the API itself. */
export function streamBaseUrl(baseUrl: string) {
  const configured = process.env.NEXT_PUBLIC_API_STREAM_URL;
  if (configured) return configured;
  try {
    const url = new URL(baseUrl);
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    else if (url.hostname === "127.0.0.1") url.hostname = "localhost";
    else return baseUrl;
    return url.toString().replace(/\/$/, "");
  } catch {
    return baseUrl;
  }
}
export function apiError(error: unknown) {
  const e = ConnectError.from(error);
  // Only transport failures (fetch threw, or no Connect response at all) get the
  // CORS hint; errors the server reported keep their own message.
  const transport =
    e.code === Code.Unknown ||
    (e.code === Code.Unavailable && e.cause !== undefined);
  return transport
    ? `${e.rawMessage} · Check API URL and ORGCS_CORS_ALLOWED_ORIGINS for this browser origin.`
    : e.rawMessage;
}
