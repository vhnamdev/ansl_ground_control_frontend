// One WatchLocalMap stream per robot, shared by every subscriber (tiles, panels, merged view),
// so the browser's per-host stream budget is spent per robot, not per widget.
import type { WatchLocalMapResponse } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import type { BackendApi } from "./api";
import { watchForever } from "./stream";

type Feed = {
  controller: AbortController;
  listeners: Set<(m: WatchLocalMapResponse) => void>;
};
const feeds = new Map<string, Feed>();

/** Returns the unsubscribe function; the stream closes with the last subscriber. */
export function subscribeLocalMap(
  api: BackendApi,
  robotId: string,
  listener: (m: WatchLocalMapResponse) => void,
) {
  const key = robotId;
  let feed = feeds.get(key);
  if (!feed) {
    const created: Feed = {
      controller: new AbortController(),
      listeners: new Set(),
    };
    feed = created;
    feeds.set(key, created);
    void watchForever(
      (signal) => api.telemetry.watchLocalMap({ robotId }, { signal }),
      (m) => created.listeners.forEach((l) => l(m)),
      created.controller.signal,
      () => {},
    );
  }
  const mine = feed;
  mine.listeners.add(listener);
  return () => {
    mine.listeners.delete(listener);
    if (mine.listeners.size === 0) {
      mine.controller.abort();
      if (feeds.get(key) === mine) feeds.delete(key);
    }
  };
}
