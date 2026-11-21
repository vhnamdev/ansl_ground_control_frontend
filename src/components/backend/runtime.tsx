"use client";
import { useEffect } from "react";
import { Code, ConnectError } from "@connectrpc/connect";
import { useGcs } from "@/lib/store";
import {
  useBackend,
  putRobot,
  putSnapshot,
  rebuild,
  loadHistory,
} from "@/lib/backend/store";
import { watchForever } from "@/lib/backend/stream";
import { openTeleop, closeTeleop } from "@/lib/backend/teleop";
import { apiError } from "@/lib/backend/api";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
export function BackendRuntime() {
  const api = useBackend((s) => s.api);
  const selectedId = useGcs((s) => s.selectedId);
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const status = (name: string) => (connected: boolean, error?: unknown) => {
      if (signal.aborted) return;
      useBackend.setState((s) => ({
        connected: { ...s.connected, [name]: connected },
        ...(error ? { error: apiError(error) } : {}),
      }));
      if (error && ConnectError.from(error).code === Code.Unauthenticated)
        useBackend.setState({ lease: undefined, sessionExpired: true });
    };
    void watchForever(
      (s) => api.fleet.watchFleet({}, { signal: s }),
      (message) => {
        if (message.event.case === "upsert") putRobot(message.event.value);
        if (message.event.case === "removedRobotId") {
          const id = message.event.value;
          useBackend.setState((state) => ({
            registry: Object.fromEntries(
              Object.entries(state.registry).filter(([key]) => key !== id),
            ),
          }));
          rebuild();
        }
      },
      signal,
      status("fleet"),
      async () => {
        const result = await api.fleet.listRobots({}, { signal });
        useBackend.setState({
          registry: Object.fromEntries(
            result.robots.map((r) => [r.robotId, r]),
          ),
        });
        rebuild();
      },
    );
    void watchForever(
      (s) =>
        api.telemetry.watchTelemetry(
          { robotIds: [], maxRateHz: 2, includeHealth: true },
          { signal: s },
        ),
      (message) => {
        if (message.update.case === "state") putSnapshot(message.update.value);
        if (message.update.case === "health") {
          const health = message.update.value;
          useBackend.setState((s) => ({
            health: { ...s.health, [health.robotId]: health },
          }));
        }
        if (message.update.case === "freshness") {
          const f = message.update.value;
          useBackend.setState((s) => ({
            snapshots: s.snapshots[f.robotId]
              ? {
                  ...s.snapshots,
                  [f.robotId]: {
                    ...s.snapshots[f.robotId],
                    freshness: f.freshness,
                  },
                }
              : s.snapshots,
          }));
          rebuild();
        }
      },
      signal,
      (connected, error) => {
        status("telemetry")(connected, error);
        if (!connected) {
          useBackend.setState((s) => ({
            snapshots: Object.fromEntries(
              Object.entries(s.snapshots).map(([id, value]) => [
                id,
                { ...value, freshness: Freshness.STALE },
              ]),
            ),
          }));
          rebuild();
        }
      },
    );
    if (useBackend.getState().principal?.permissions.includes("alert.view"))
      void watchForever(
        (s) => api.alerts.watchAlerts({}, { signal: s }),
        (message) => {
          if (message.alert)
            useBackend.setState((s) => ({
              alerts: { ...s.alerts, [message.alert!.alertId]: message.alert! },
            }));
        },
        signal,
        status("alerts"),
        async () => {
          const result = await api.alerts.listAlerts(
            { activeOnly: false, limit: 100 },
            { signal },
          );
          useBackend.setState({
            alerts: Object.fromEntries(
              result.alerts.map((a) => [a.alertId, a]),
            ),
          });
        },
      );
    const freshnessTimer = setInterval(() => {
      const now = performance.now();
      let changed = false;
      useBackend.setState((s) => ({
        snapshots: Object.fromEntries(
          Object.entries(s.snapshots).map(([id, snapshot]) => {
            const age =
              Number(snapshot.ageMs) +
              Math.max(0, now - (s.arrivals[id] ?? now));
            const freshness =
              age >= 10000
                ? Freshness.OFFLINE
                : age >= 2000 && snapshot.freshness === Freshness.FRESH
                  ? Freshness.STALE
                  : snapshot.freshness;
            if (freshness !== snapshot.freshness) changed = true;
            return [
              id,
              freshness === snapshot.freshness
                ? snapshot
                : { ...snapshot, freshness },
            ];
          }),
        ),
      }));
      if (changed) rebuild();
    }, 500);
    return () => {
      controller.abort();
      clearInterval(freshnessTimer);
    };
  }, [api]);
  useEffect(() => {
    if (!api || !selectedId) return;
    const controller = new AbortController();
    const { signal } = controller;
    useBackend.setState({ lease: undefined, commands: [] });
    const teleop = openTeleop(api.control, selectedId);
    const unsubscribe = useBackend.subscribe((s, prev) => {
      if (s.lease !== prev.lease) teleop.reconcile(s.lease);
    });
    // Seed lease holder, command history and position trail; the streams
    // below only carry changes from now on.
    void api.control
      .getLease({ robotId: selectedId }, { signal })
      .then(({ lease }) => {
        if (!signal.aborted && lease) useBackend.setState({ lease });
      })
      .catch(() => {});
    void api.control
      .listCommands({ robotId: selectedId, limit: 50 }, { signal })
      .then(({ commands }) => {
        if (signal.aborted) return;
        useBackend.setState((s) => {
          const live = new Set(s.commands.map((c) => c.commandId));
          return {
            commands: [
              ...s.commands,
              ...commands.filter((c) => !live.has(c.commandId)),
            ].slice(0, 50),
          };
        });
      })
      .catch(() => {});
    void loadHistory(api, selectedId, 15, signal).catch(() => {});
    void watchForever(
      (s) =>
        api.telemetry.watchTelemetry(
          { robotIds: [selectedId], maxRateHz: 10, includeHealth: false },
          { signal: s },
        ),
      (message) => {
        if (message.update.case === "state") putSnapshot(message.update.value);
      },
      controller.signal,
      () => {},
    );
    void watchForever(
      (s) => api.control.watchControl({ robotId: selectedId }, { signal: s }),
      (message) => {
        if (message.event.case === "lease")
          useBackend.setState({ lease: message.event.value.lease });
        if (message.event.case === "command") {
          const command = message.event.value;
          useBackend.setState((s) => ({
            commands: [
              command,
              ...s.commands.filter((c) => c.commandId !== command.commandId),
            ].slice(0, 50),
          }));
        }
        if (message.event.case === "setpointRejected")
          useBackend.setState({
            error: message.event.value.message || "Edge rejected the setpoint.",
            lease: undefined,
          });
      },
      controller.signal,
      (connected, error) => {
        if (controller.signal.aborted) return;
        useBackend.setState((s) => ({
          connected: { ...s.connected, control: connected },
          ...(error ? { error: apiError(error) } : {}),
        }));
      },
    );
    return () => {
      controller.abort();
      unsubscribe();
      closeTeleop(teleop);
    };
  }, [api, selectedId]);
  return null;
}
