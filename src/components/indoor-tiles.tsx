"use client";

import { useEffect, useMemo, useState } from "react";
import { parseNavSource, navSourceLabel } from "@/lib/nav-source";
import { Badge } from "./ui";
import { LocalMapPanel } from "./local-map-panel";
import { MergedMapPanel } from "./merged-map-panel";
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

/** Indoor map view: one live SLAM tile per active robot that sends a map, plus an optional merged tile. */
export function IndoorTiles() {
  const tr = useI18n();
  const fleet = useFleet();
  const snapshots = useBackend((s) => s.snapshots);
  const health = useBackend((s) => s.health);
  const explore = useTeam((s) => s.explore);
  const selectedId = useGcs((s) => s.selectedId);
  const selectRobot = useGcs((s) => s.selectRobot);
  const [hasMap, setHasMap] = useState<Record<string, boolean>>({});
  // A new explore status invalidates the request: merging after a mission needs a fresh click.
  const [mergeRequest, setMergeRequest] = useState<{
    explore: typeof explore;
  }>();
  const [tick, setTick] = useState(0);
  const candidates = useMemo(
    () => activeRobots(fleet, snapshots, health),
    [fleet, snapshots, health],
  );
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
  const canMerge = shown.length >= 2 && !explore?.running;
  const merged = canMerge && !!mergeRequest && mergeRequest.explore === explore;
  const count = shown.length + (merged ? 1 : 0);
  return (
    <div className="indoor-tiles" data-testid="indoor-tiles">
      <header className="indoor-header">
        <strong>{tr("Indoor map")}</strong>
        {canMerge && (
          <button
            type="button"
            className={`button${explore?.finished && !merged ? " primary" : ""}`}
            aria-expanded={merged}
            onClick={() => setMergeRequest(merged ? undefined : { explore })}
          >
            {tr(merged ? "Hide merged map" : "Merge maps")}
          </button>
        )}
      </header>
      <div
        className="indoor-grid"
        data-count={count}
        style={{
          gridTemplateColumns: `repeat(${tileColumns(count)}, minmax(0, 1fr))`,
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
        {merged && (
          <section
            className="indoor-tile indoor-tile-merged"
            data-testid="indoor-merged-tile"
            aria-label={tr("Merged map")}
          >
            <header>
              <strong>{tr("Merged map")}</strong>
            </header>
            <MergedMapPanel only={shown.map((r) => r.id)} autoMerge />
          </section>
        )}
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
