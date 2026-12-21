"use client";

import { useEffect, useMemo, useState } from "react";
import { parseNavSource, navSourceLabel } from "@/lib/nav-source";
import { Badge } from "./ui";
import { LocalMapPanel } from "./local-map-panel";
import { MergeMapView } from "./merge-map-view";
import { mergeBlocked } from "@/lib/map-merge-view";
import { useBackend, useFleet } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useGcs } from "@/lib/store";
import { useTeam } from "@/lib/team-store";
import {
  ROTATE_MS,
  TILE_STREAM_BUDGET,
  activeRobots,
  liveIds,
  tileColumns,
} from "@/lib/indoor-tiles";

/** SLAM view: one live SLAM tile per active robot that sends a map, plus an optional merged tile. */
export function IndoorTiles({ narrow = false }: { narrow?: boolean }) {
  const tr = useI18n();
  const fleet = useFleet();
  const health = useBackend((s) => s.health);
  const explore = useTeam((s) => s.explore);
  const selectedId = useGcs((s) => s.selectedId);
  const selectRobot = useGcs((s) => s.selectRobot);
  const [hasMap, setHasMap] = useState<Record<string, boolean>>({});
  const started = useTeam((s) => s.started);
  const mergeReady = useTeam((s) => s.mergeReady);
  const [merging, setMerging] = useState(false);
  const [tick, setTick] = useState(0);
  const candidates = useMemo(() => activeRobots(fleet), [fleet]);
  const ids = useMemo(() => candidates.map((r) => r.id), [candidates]);
  const rotating = ids.length > TILE_STREAM_BUDGET;
  useEffect(() => {
    if (!rotating) return;
    const timer = window.setInterval(() => setTick((v) => v + 1), ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [rotating]);
  const live = useMemo(
    () => liveIds(ids, selectedId, tick),
    [ids, selectedId, tick],
  );
  // Tiles stay mounted so a robot can start sending later; only those with a frame are shown.
  const shown = candidates.filter((r) => hasMap[r.id]);
  // Owner rule: merge after Stop team; the view replaces the tiles until closed.
  const blocked = mergeBlocked(
    mergeReady,
    started,
    !!explore?.running,
    shown.length,
  );
  const pair = shown.slice(0, 2) as [(typeof shown)[0], (typeof shown)[0]];
  const view = merging && !blocked;
  const count = shown.length;
  return (
    <div className="indoor-tiles" data-testid="indoor-tiles">
      <header className="indoor-header">
        <strong>{tr(narrow ? "Live robot maps" : "SLAM")}</strong>
        {shown.length >= 2 && (
          <button
            type="button"
            className={`button${!blocked && !view ? " primary" : ""}`}
            disabled={!!blocked && !view}
            title={blocked ? tr(blocked) : undefined}
            aria-pressed={view}
            onClick={() => setMerging(!view)}
          >
            {tr(view ? "Hide merged map" : "Merge maps")}
          </button>
        )}
      </header>
      {view && (
        <MergeMapView
          key={pair.map((r) => r.id).join()}
          robots={pair}
          onClose={() => setMerging(false)}
        />
      )}
      <div
        className="indoor-grid"
        hidden={view}
        data-count={count}
        style={{
          // Half-width pane: stack two maps, then two columns.
          gridTemplateColumns: `repeat(${narrow ? (Math.min(count, 3) <= 2 ? 1 : 2) : tileColumns(count)}, minmax(0, 1fr))`,
        }}
      >
        {candidates.map((r) => (
          <section
            key={r.id}
            className="indoor-tile"
            hidden={!hasMap[r.id]}
            data-testid="indoor-tile"
            data-robot={r.id}
            data-selected={r.id === selectedId}
            aria-label={r.name}
            onPointerDownCapture={() => selectRobot(r.id)}
          >
            <header>
              <span
                className="indoor-tile-dot"
                style={{ background: r.color }}
                aria-hidden="true"
              />
              <strong>{r.name}</strong>
              {parseNavSource(health[r.id]?.health) && (
                <Badge tone="muted">
                  {navSourceLabel(parseNavSource(health[r.id]?.health)!)}
                </Badge>
              )}
              <Badge tone="muted">{tr(r.status)}</Badge>
            </header>
            <LocalMapPanel
              robotId={r.id}
              live={live.includes(r.id)}
              followDefault
              onFrame={() =>
                setHasMap((old) => (old[r.id] ? old : { ...old, [r.id]: true }))
              }
            />
          </section>
        ))}
      </div>
      {shown.length === 0 && (
        <div className="indoor-empty" role="status">
          <strong>{tr("No robot is sending a SLAM map")}</strong>
          <span>
            {tr(
              "Start SLAM on an online robot; its map appears here automatically.",
            )}
          </span>
        </div>
      )}
    </div>
  );
}
