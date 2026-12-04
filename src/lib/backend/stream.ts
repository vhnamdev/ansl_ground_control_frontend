// Reconnecting stream loop with backoff and jitter.
import { Code, ConnectError } from "@connectrpc/connect";
export async function watchForever<T>(
  open: (signal: AbortSignal) => AsyncIterable<T>,
  onMessage: (message: T) => void,
  signal: AbortSignal,
  onStatus: (connected: boolean, error?: unknown) => void,
  prepare?: () => Promise<void>,
) {
  let backoff = 500;
  let retriedAuthentication = false;
  while (!signal.aborted) {
    try {
      await prepare?.();
      for await (const message of open(signal)) {
        if (signal.aborted) return;
        backoff = 500;
        retriedAuthentication = false;
        onStatus(true);
        onMessage(message);
      }
      if (!signal.aborted) onStatus(false);
    } catch (error) {
      if (signal.aborted) return;
      // Reopening obtains a fresh token through the transport interceptor.
      // Retry authentication once; persistent rejection stops every control path.
      const code = ConnectError.from(error).code;
      if (code === Code.Unauthenticated && !retriedAuthentication) {
        retriedAuthentication = true;
        onStatus(false);
        continue;
      }
      onStatus(false, error);
      if (
        [Code.Unauthenticated, Code.PermissionDenied].includes(
          ConnectError.from(error).code,
        )
      )
        return;
    }
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const abort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(
        () => {
          signal.removeEventListener("abort", abort);
          resolve();
        },
        backoff + Math.random() * 250,
      );
      signal.addEventListener("abort", abort, { once: true });
    });
    backoff = Math.min(backoff * 2, 10000);
  }
}
