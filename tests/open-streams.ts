import { createServer } from "node:http";
import type { Page } from "@playwright/test";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { binary, stream } from "./backend-stub";
import { WatchFleetResponseSchema } from "../src/gen/orgcs/api/v1/fleet_service_pb";
import { WatchControlResponseSchema } from "../src/gen/orgcs/api/v1/control_service_pb";
import {
  StateSnapshotSchema,
  WatchTelemetryResponseSchema,
} from "../src/gen/orgcs/api/v1/telemetry_service_pb";

/** Production-like held streams: connection events plus fresh states for every robot. */
export function connectedStreamMessages(
  states: MessageInitShape<typeof StateSnapshotSchema>[],
) {
  let telemetryIndex = 0;
  return (method?: string) => {
    const state = states[telemetryIndex % states.length];
    if (method === "WatchTelemetry") telemetryIndex++;
    return {
      WatchFleet: binary(WatchFleetResponseSchema, {}),
      WatchControl: binary(WatchControlResponseSchema, {}),
      WatchTelemetry: binary(WatchTelemetryResponseSchema, {
        update: { case: "state", value: state },
      }),
    };
  };
}

/** Open Connect streams keep real connection gates alive for browser control tests. */
export async function openStreams(
  page: Page,
  messages: (
    method?: string,
    robotId?: string,
  ) => Partial<Record<string, Buffer>>,
  activity?: {
    onOpen?: (method: string, active: number) => void;
    onClose?: (method: string, active: number) => void;
  },
) {
  const active = new Set<object>();
  const server = createServer((req, res) => {
    const method = req.url?.split("/").at(-1) ?? "";
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    // Server-streaming requests carry one enveloped message; field 1 is the robot id.
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => serve(Buffer.concat(chunks)));
    function serve(body: Buffer) {
      const robotId =
        body.length > 7 && body[5] === 0x0a
          ? body.subarray(7, 7 + body[6]).toString()
          : undefined;
      const request = {};
      active.add(request);
      activity?.onOpen?.(method, active.size);
      res.writeHead(200, { "content-type": "application/connect+proto" });
      res.flushHeaders();
      const write = () => {
        const message = messages(method, robotId)[method];
        if (message) res.write(stream(message).subarray(0, -7));
      };
      write();
      const timer = setInterval(write, 150);
      res.on("close", () => {
        clearInterval(timer);
        active.delete(request);
        activity?.onClose?.(method, active.size);
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No stub port");
  const watched = activity
    ? /http:\/\/backend\.test\/.*\/Watch(Fleet|Telemetry|Control|Alerts|Lidar|LocalMap)$/
    : /http:\/\/backend\.test\/.*\/Watch(Fleet|Telemetry|Control|Lidar|LocalMap)$/;
  await page.route(watched, (route) =>
    route.continue({
      url: route
        .request()
        .url()
        .replace("http://backend.test", `http://127.0.0.1:${address.port}`),
    }),
  );
  return async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}
