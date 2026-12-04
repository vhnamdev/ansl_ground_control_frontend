"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Database } from "lucide-react";
import { useGcs } from "@/lib/store";
import { useBackend } from "@/lib/backend/store";
import type { BackendApi } from "@/lib/backend/api";
import { loadReplayHistory, type ReplaySample } from "@/lib/backend/replay";
import { useI18n } from "@/lib/i18n";
import { ReplayPanel } from "./replay-panel";
import { Badge } from "./ui";
import { CsvExport } from "./backend/csv-export";
import { VehicleLogs } from "./backend/vehicle-logs";
import { ReplayMissions, type MissionOverlay } from "./backend/replay-missions";

// Keyed by robot: changing selection unmounts playback and aborts its history request.
function ReplayHistory({
  api,
  robotId,
  overlay,
}: {
  api: BackendApi;
  robotId: string;
  overlay: MissionOverlay | null;
}) {
  const tr = useI18n();
  const windowStart = overlay?.startMs;
  const windowEnd = overlay?.endMs;
  const [result, setResult] = useState<{
    samples: ReplaySample[];
    loading: boolean;
    error?: string;
  }>({ samples: [], loading: true });
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const end = windowEnd ?? Date.now();
        const samples = await loadReplayHistory(
          api,
          robotId,
          windowStart ?? end - 15 * 60_000,
          end,
          900,
          controller.signal,
        );
        if (!controller.signal.aborted) setResult({ samples, loading: false });
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({
            samples: [],
            loading: false,
            error:
              error instanceof Error
                ? error.message
                : "Failed to load replay history",
          });
      }
    }
    void load();
    return () => controller.abort();
  }, [api, robotId, windowStart, windowEnd]);
  if (result.loading)
    return <p role="status">{tr("Loading historical data...")}</p>;
  if (result.error)
    return (
      <p className="form-error" role="alert">
        {tr(result.error)}
      </p>
    );
  if (!result.samples.length && !overlay)
    return <p>{tr("No replay data available")}</p>;
  const hm = (ms: number) =>
    new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <>
      {overlay && (
        <p className="mono" data-testid="replay-window">
          {tr("Showing")} {hm(overlay.startMs)}–{hm(overlay.endMs)} (
          {tr("mission sent")} {hm(overlay.sentMs)})
        </p>
      )}
      <ReplayPanel
        key={`${robotId}:${windowStart}:${result.samples[0]?.timestamp}`}
        samples={result.samples}
        overlay={overlay}
      />
    </>
  );
}

export function ReplayPage() {
  const tr = useI18n();
  const selectedId = useGcs((s) => s.selectedId);
  const setSection = useGcs((s) => s.setSection);
  const backendMode = useBackend((s) => s.mode) === "backend";
  const api = useBackend((s) => s.api);
  const subject = useBackend((s) => s.principal?.subject);
  const [overlayState, setOverlay] = useState<{
    robotId: string;
    value: MissionOverlay | null;
  }>({ robotId: "", value: null });
  const overlay =
    overlayState.robotId === selectedId ? overlayState.value : null;
  return (
    <section className="replay-page">
      <header className="replay-header">
        <button className="button" onClick={() => setSection("operations")}>
          <ArrowLeft size={16} />
          {tr("Back")}
        </button>
        <h2>
          <Database size={16} /> {tr("Replay — Historical Data")}
        </h2>
        <Badge tone="muted">{tr("Read Only")}</Badge>
        <span className="mono">{selectedId}</span>
      </header>
      {backendMode && api && (
        <CsvExport
          key={`${subject}:${selectedId}`}
          api={api}
          robotId={selectedId}
        />
      )}
      {backendMode && api && selectedId && (
        <VehicleLogs
          key={`logs:${subject}:${selectedId}`}
          robotId={selectedId}
        />
      )}
      {backendMode && api && selectedId && (
        <ReplayMissions
          key={`missions:${subject}:${selectedId}`}
          api={api}
          robotId={selectedId}
          overlay={overlay}
          onOverlay={(value) => setOverlay({ robotId: selectedId, value })}
        />
      )}
      {!backendMode || !api ? (
        <p>{tr("Connect to the backend to load recorded telemetry.")}</p>
      ) : !selectedId ? (
        <p>{tr("No robot selected")}</p>
      ) : (
        <ReplayHistory
          key={selectedId}
          api={api}
          robotId={selectedId}
          overlay={overlay}
        />
      )}
    </section>
  );
}
