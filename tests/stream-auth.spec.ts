import { test, expect } from "@playwright/test";
import { ConnectError, Code } from "@connectrpc/connect";
import { createApi } from "../src/lib/backend/api";
import { watchForever } from "../src/lib/backend/stream";

test("expired stream reopens once with fresh authentication and resumes live data", async () => {
  let attempts = 0;
  const received: string[] = [],
    failures: unknown[] = [];
  const controller = new AbortController();
  await watchForever(
    async function* () {
      if (++attempts === 1)
        throw new ConnectError("expired", Code.Unauthenticated);
      yield "new-token-data";
    },
    (message) => {
      received.push(message);
      controller.abort();
    },
    controller.signal,
    (_connected, error) => {
      if (error) failures.push(error);
    },
  );
  expect(attempts).toBe(2);
  expect(received).toEqual(["new-token-data"]);
  expect(failures).toEqual([]);
});

test("persistent auth rejection and permission denial stop reconnects", async () => {
  for (const code of [Code.Unauthenticated, Code.PermissionDenied]) {
    let attempts = 0,
      terminal = 0;
    await watchForever<string>(
      async function* () {
        attempts++;
        throw new ConnectError("denied", code);
      },
      () => {},
      new AbortController().signal,
      (_connected, error) => {
        if (error) terminal++;
      },
    );
    expect(attempts).toBe(code === Code.Unauthenticated ? 2 : 1);
    expect(terminal).toBe(1);
  }
});

test("missing credentials never open a protected network stream", async () => {
  const api = createApi(
    "http://credentials-must-not-leave-this-process.invalid",
    async () => undefined,
  );
  let code: Code | undefined;
  try {
    await api.identity.getMe({});
  } catch (error) {
    code = ConnectError.from(error).code;
  }
  expect(code).toBe(Code.Unauthenticated);
});
