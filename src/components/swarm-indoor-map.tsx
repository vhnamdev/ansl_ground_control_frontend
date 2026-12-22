"use client";

// Swarm on the last merged indoor map. Swarm plans in PX4 lat/lon; once both robots share the
// reference robot's SLAM frame (merge -> Use for Swarm), lat/lon and merged-frame metres convert
// through one simultaneous pair of the reference robot's SLAM pose and PX4 position.
import { useEffect, useMemo, useRef, useState } from "react";
import { useBackend, useFleet } from "@/lib/backend/store";
import { subscribeLocalMap } from "@/lib/backend/local-map-feed";
import { planSwarm, positionOf } from "@/lib/backend/swarm/plan";
import { parseFrameStatus, sharedFrame } from "@/lib/frame-alignment";
import { useI18n } from "@/lib/i18n";
import {
  cellsToRgba,
  fitBounds,
  parseHex,
  screenToWorld,
  worldToScreen,
  type Size,
} from "@/lib/local-map";
import { latLonToXy, xyToLatLon, type Pt } from "@/lib/map-merge-view";
import { useMerged } from "@/lib/merged-store";
import { useSwarm, setSwarmGoal, meetWaypoints } from "@/lib/swarm-store";

const COLORS = [
  "#a855f7",
  "#22c55e",
  "#38bdf8",
  "#f97316",
  "#e879f9",
  "#facc15",
];

/** mode "view": the merged indoor map with the robots only (Single robot / Team), no swarm overlays or clicks. */
export function SwarmIndoorMap({
  mode = "swarm",
}: {
  mode?: "swarm" | "view";
}) {
  const forSwarm = mode === "swarm";
  const tr = useI18n();
  const merged = useMerged((s) => s.merged);
  const backend = useBackend();
  const fleet = useFleet();
  const swarm = useSwarm();
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [refXy, setRefXy] = useState<Pt>();
  const ref = merged?.ids[0];
  const shared =
    !!merged &&
    sharedFrame(
      merged.ids.map((id) => parseFrameStatus(backend.health[id]?.health)),
    );
  const refLatLon = ref ? positionOf(ref, backend) : undefined;

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setSize({ width: e.contentRect.width, height: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The reference robot's own SLAM pose = its pose in the merged frame.
  useEffect(() => {
    const api = useBackend.getState().api;
    if (!api || !ref) return;
    return subscribeLocalMap(api, ref, (r) => {
      const p = r.map?.pose;
      if (
        r.robotId === ref &&
        p &&
        Number.isFinite(p.xM) &&
        Number.isFinite(p.yM)
      )
        setRefXy({ x: p.xM, y: p.yM });
    });
  }, [ref]);

  const toXy = useMemo(
    () =>
      refXy && refLatLon
        ? (ll: [number, number]) => latLonToXy(ll, refXy, refLatLon)
        : undefined,
    [refXy, refLatLon],
  );
  const preview = useMemo(() => {
    if (!forSwarm) return [];
    if (swarm.running) return swarm.routes;
    try {
      return planSwarm(swarm, backend).routes;
    } catch {
      return [];
    }
  }, [swarm, backend, forSwarm]);

  const grid = merged?.grid;
  const view = useMemo(() => {
    if (!grid || !size.width || !size.height) return undefined;
    return fitBounds(
      {
        minX: grid.ox,
        minY: grid.oy,
        maxX: grid.ox + grid.width * grid.res,
        maxY: grid.oy + grid.height * grid.res,
      },
      size,
      16,
    );
  }, [grid, size]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || !grid || !view) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.width * dpr);
    el.height = Math.round(size.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(el);
    const token = (n: string) => css.getPropertyValue(n).trim();
    ctx.fillStyle = token("--slam-bg");
    ctx.fillRect(0, 0, size.width, size.height);
    const off = document.createElement("canvas");
    off.width = grid.width;
    off.height = grid.height;
    off.getContext("2d")?.putImageData(
      new ImageData(
        cellsToRgba(grid.cells, grid.width, grid.height, {
          free: parseHex(token("--slam-free")),
          occupied: parseHex(token("--slam-occupied")),
        }) as Uint8ClampedArray<ArrayBuffer>,
        grid.width,
        grid.height,
      ),
      0,
      0,
    );
    const tl = worldToScreen(
      view,
      size,
      grid.ox,
      grid.oy + grid.height * grid.res,
    );
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      off,
      tl.x,
      tl.y,
      grid.width * grid.res * view.scale,
      grid.height * grid.res * view.scale,
    );
    // View mode still places the reference robot: the merged frame is its own SLAM frame.
    if (!toXy || (forSwarm && !shared)) return;
    const at = (ll: [number, number]) => {
      const p = toXy(ll);
      return worldToScreen(view, size, p.x, p.y);
    };
    const dot = (ll: [number, number], color: string, r = 5, label = "") => {
      const q = at(ll);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(q.x, q.y, r, 0, 2 * Math.PI);
      ctx.fill();
      if (label) {
        ctx.font = "11px var(--font-mono), monospace";
        ctx.fillText(label, q.x + 7, q.y - 7);
      }
    };
    if (forSwarm && swarm.behaviour === "coverage" && swarm.area.length) {
      ctx.strokeStyle = "#f5a524";
      ctx.lineWidth = 2;
      ctx.beginPath();
      swarm.area.forEach((ll, i) => {
        const q = at(ll);
        if (i) ctx.lineTo(q.x, q.y);
        else ctx.moveTo(q.x, q.y);
      });
      if (swarm.area.length >= 3) ctx.closePath();
      ctx.stroke();
    }
    preview.forEach((r, i) => {
      ctx.strokeStyle = COLORS[i % COLORS.length];
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      r.path.forEach((ll, k) => {
        const q = at(ll);
        if (k) ctx.lineTo(q.x, q.y);
        else ctx.moveTo(q.x, q.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    });
    if (
      forSwarm &&
      swarm.target &&
      (swarm.behaviour === "formation" || swarm.behaviour === "rendezvous")
    ) {
      const w =
        swarm.behaviour === "rendezvous" && swarm.meetMode === "meet"
          ? meetWaypoints(swarm)
          : [swarm.target];
      w.forEach((p, i) =>
        dot(p, "#f5a524", 6, i === w.length - 1 ? tr("Goal") : String(i + 1)),
      );
    }
    for (const r of fleet) {
      const ll = positionOf(r.id, backend);
      if (ll && merged?.ids.includes(r.id) && (shared || r.id === ref))
        dot(ll, r.color, 6, r.name);
    }
  }, [
    grid,
    view,
    size,
    toXy,
    shared,
    swarm,
    preview,
    ref,
    fleet,
    backend,
    merged,
    tr,
    forSwarm,
  ]);

  const click = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const t = useSwarm.getState();
    if (!forSwarm || t.running || !view || !refXy || !refLatLon || !shared)
      return;
    const box = e.currentTarget.getBoundingClientRect();
    const w = screenToWorld(
      view,
      size,
      e.clientX - box.left,
      e.clientY - box.top,
    );
    const ll = xyToLatLon({ x: w.x, y: w.y }, refXy, refLatLon);
    if (t.behaviour === "coverage" && t.drawing)
      t.patch({ area: [...t.area, ll] });
    else if (t.behaviour === "formation" || t.behaviour === "rendezvous")
      setSwarmGoal(ll);
  };

  const note = !merged
    ? tr(
        forSwarm
          ? "No merged map yet: SLAM → Stop team → Merge maps → Use for Swarm."
          : "No indoor map yet: it appears after SLAM → Stop team → Merge maps (Multi-robot).",
      )
    : !shared
      ? tr(
          forSwarm
            ? "The robots do not share this map's frame yet: open Merge maps and press Use for Swarm (robots disarmed)."
            : "Only the reference robot is placed: the other joins after Merge maps → Use for Swarm (robots disarmed).",
        )
      : !refXy || !refLatLon
        ? tr("Waiting for the reference robot's SLAM pose and position…")
        : "";
  return (
    <div
      className="swarm-indoor"
      data-testid={forSwarm ? "swarm-indoor-map" : "merged-indoor-map"}
    >
      {note && (
        <p className="swarm-indoor-note" role="status">
          {note}
        </p>
      )}
      <div className="merge-view-stage" ref={stage}>
        <canvas
          ref={canvas}
          className="merge-view-canvas"
          style={{
            cursor:
              !forSwarm || swarm.running || !shared ? "default" : "crosshair",
          }}
          onClick={click}
          aria-label={tr("Indoor map")}
        />
      </div>
    </div>
  );
}
