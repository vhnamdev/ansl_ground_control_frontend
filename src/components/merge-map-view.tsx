"use client";

// Read-only merge of two robots' SLAM maps, shown as a process: edges -> compare -> result.
// Issues no robot commands (no frame alignment, no nudges).
import { useEffect, useRef, useState } from "react";
import { ConnectError } from "@connectrpc/connect";
import type { MergeLocalMapsResponse } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import type { LocalMap2D } from "@/gen/orgcs/urp/v1/sensor_pb";
import { useBackend } from "@/lib/backend/store";
import { subscribeLocalMap } from "@/lib/backend/local-map-feed";
import { useI18n } from "@/lib/i18n";
import {
  cellsToRgba,
  decodeCells,
  fitBounds,
  parseHex,
  worldToScreen,
  type Size,
  type View,
} from "@/lib/local-map";
import {
  IDENTITY,
  applyTf,
  edgePoints,
  lerpTf,
  matches,
  share,
  type MapGrid,
  type Pt,
  type Tf,
} from "@/lib/map-merge-view";
import { Badge } from "./ui";
import { useMerged } from "@/lib/merged-store";
import { alignFrames, mergeAlignBlock } from "@/lib/backend/frame-align";

type Robot = { id: string; name: string; color: string };
type Phase = "loading" | "edges" | "compare" | "result" | "error";
const EDGES_MS = 2500;
const MOVE_MS = 2200;
const HOLD_MS = 1200;

async function toGrid(m: LocalMap2D): Promise<MapGrid> {
  return {
    cells: await decodeCells(m.cellsZlib, m.width, m.height),
    width: m.width,
    height: m.height,
    res: m.resolutionM,
    ox: m.originXM,
    oy: m.originYM,
  };
}

/** First full grid on the robot's own map stream (5 s timeout). */
function latestMap(id: string): Promise<LocalMap2D> {
  const api = useBackend.getState().api;
  if (!api) return Promise.reject(new Error("Not connected."));
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      stop();
      reject(new Error(`${id}: no map received.`));
    }, 5000);
    const stop = subscribeLocalMap(api, id, (r) => {
      if (r.robotId !== id || !r.map?.width || !r.map.height) return;
      window.clearTimeout(timer);
      stop();
      resolve(r.map);
    });
  });
}

type Data = {
  a: MapGrid;
  aPts: Pt[];
  bPts: Pt[];
  final: Tf;
  res: MergeLocalMapsResponse;
  merged?: MapGrid;
};

export function MergeMapView({
  robots,
  onClose,
}: {
  robots: [Robot, Robot];
  onClose: () => void;
}) {
  const tr = useI18n();
  const [A, B] = robots;
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");
  const [data, setData] = useState<Data>();
  const [match, setMatch] = useState(0);
  const [align, setAlign] = useState<{
    busy?: boolean;
    text?: string;
    error?: boolean;
  }>({});
  const armed = useBackend((s) =>
    [A.id, B.id].map((id) => !!s.snapshots[id]?.state?.mode?.armed).join(),
  );
  const runAlign = async (clear: boolean) => {
    setAlign({ busy: true });
    try {
      await alignFrames([A.id, B.id], clear ? undefined : data?.res);
      setAlign({
        text: tr(
          clear
            ? "Shared frame cleared."
            : "Shared frame set: Swarm can use the indoor map.",
        ),
      });
    } catch (e) {
      setAlign({
        text: e instanceof Error ? e.message : String(e),
        error: true,
      });
    }
  };
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setSize({ width: e.contentRect.width, height: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load both maps and the server merge, then run the steps by themselves.
  useEffect(() => {
    let alive = true;
    const timers: number[] = [];
    (async () => {
      const api = useBackend.getState().api;
      if (!api) throw new Error("Not connected.");
      const [ma, mb, res] = await Promise.all([
        latestMap(A.id),
        latestMap(B.id),
        api.telemetry.mergeLocalMaps({
          robotIds: [A.id, B.id],
          refineOnly: false,
        }),
      ]);
      const [a, b] = await Promise.all([toGrid(ma), toGrid(mb)]);
      const t = res.robots.find((r) => r.robotId === B.id)?.transform;
      const m = res.merged;
      const merged =
        m && m.width > 0 && m.height > 0 ? await toGrid(m) : undefined;
      if (!alive) return;
      setData({
        a,
        aPts: edgePoints(a),
        bPts: edgePoints(b),
        final: t ? { x: t.xM, y: t.yM, yaw: t.yawRad } : IDENTITY,
        res,
        merged,
      });
      useMerged
        .getState()
        .set({ ids: [A.id, B.id], res, grid: merged, at: Date.now() });
      setPhase("edges");
      timers.push(
        window.setTimeout(() => alive && setPhase("compare"), EDGES_MS),
      );
      timers.push(
        window.setTimeout(
          () => alive && setPhase("result"),
          EDGES_MS + MOVE_MS + HOLD_MS,
        ),
      );
    })().catch((e) => {
      if (!alive) return;
      setError(
        e instanceof ConnectError
          ? e.rawMessage
          : String(e instanceof Error ? e.message : e),
      );
      setPhase("error");
    });
    return () => {
      alive = false;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [A.id, B.id]);

  // Draw; the compare step animates B's walls from where they start to the server's placement.
  useEffect(() => {
    const el = canvas.current;
    if (!el || !data || !size.width || !size.height) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.width * dpr);
    el.height = Math.round(size.height * dpr);
    const css = getComputedStyle(el);
    const token = (n: string) => css.getPropertyValue(n).trim();
    const ok = token("--ok") || "#2ea043";
    const clear = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = token("--slam-bg");
      ctx.fillRect(0, 0, size.width, size.height);
    };
    const bounds = (pts: Pt[]) => {
      const b = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
      };
      for (const p of pts) {
        b.minX = Math.min(b.minX, p.x);
        b.maxX = Math.max(b.maxX, p.x);
        b.minY = Math.min(b.minY, p.y);
        b.maxY = Math.max(b.maxY, p.y);
      }
      return pts.length ? b : { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    };
    const dots = (
      pts: Pt[],
      v: View,
      s: Size,
      dx: number,
      color: string,
      on?: boolean[],
      onColor?: string,
    ) => {
      const r = Math.max(1, Math.min(3, v.scale * 0.05));
      pts.forEach((p, i) => {
        const q = worldToScreen(v, s, p.x, p.y);
        ctx.fillStyle = on?.[i] ? onColor! : color;
        ctx.fillRect(dx + q.x - r / 2, q.y - r / 2, r, r);
      });
    };
    const label = (text: string, x: number, color: string) => {
      ctx.font = "12px var(--font-mono), monospace";
      ctx.fillStyle = color;
      ctx.fillText(text, x, 16);
    };

    if (phase === "edges") {
      clear();
      const half = { width: size.width / 2, height: size.height };
      const va = fitBounds(bounds(data.aPts), half, 24);
      const vb = fitBounds(bounds(data.bPts), half, 24);
      dots(data.aPts, va, half, 0, A.color);
      dots(data.bPts, vb, half, half.width, B.color);
      label(`${A.name}: ${data.aPts.length}`, 8, A.color);
      label(`${B.name}: ${data.bPts.length}`, half.width + 8, B.color);
      return;
    }
    if (phase === "compare") {
      const all = [
        ...data.aPts,
        ...data.bPts.map((p) => applyTf(data.final, p)),
        ...data.bPts,
      ];
      const v = fitBounds(bounds(all), size, 24);
      const t0 = performance.now();
      let raf = 0;
      const frame = (now: number) => {
        const s = Math.min(1, (now - t0) / MOVE_MS);
        const t = lerpTf(IDENTITY, data.final, s);
        const placed = data.bPts.map((p) => applyTf(t, p));
        const hit = matches(data.a, data.bPts, t);
        clear();
        dots(data.aPts, v, size, 0, A.color);
        dots(placed, v, size, 0, B.color, hit, ok);
        setMatch(share(hit));
        if (s < 1) raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
      return () => cancelAnimationFrame(raf);
    }
    if (phase === "result" && data.merged) {
      clear();
      const g = data.merged;
      const img = new ImageData(
        cellsToRgba(g.cells, g.width, g.height, {
          free: parseHex(token("--slam-free")),
          occupied: parseHex(token("--slam-occupied")),
        }) as Uint8ClampedArray<ArrayBuffer>,
        g.width,
        g.height,
      );
      const off = document.createElement("canvas");
      off.width = g.width;
      off.height = g.height;
      off.getContext("2d")?.putImageData(img, 0, 0);
      const b = {
        minX: g.ox,
        minY: g.oy,
        maxX: g.ox + g.width * g.res,
        maxY: g.oy + g.height * g.res,
      };
      const v = fitBounds(b, size, 16);
      const tl = worldToScreen(v, size, b.minX, b.maxY);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        off,
        tl.x,
        tl.y,
        g.width * g.res * v.scale,
        g.height * g.res * v.scale,
      );
      for (const r of data.res.robots) {
        const p = r.pose;
        const who = robots.find((x) => x.id === r.robotId);
        if (!p || !who) continue;
        const q = worldToScreen(v, size, p.xM, p.yM);
        ctx.fillStyle = who.color;
        ctx.beginPath();
        ctx.arc(q.x, q.y, 5, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }, [phase, data, size, A, B, robots]);

  const step = { loading: 0, edges: 1, compare: 2, result: 3, error: 0 }[phase];
  const caption = {
    loading: tr("Reading both maps and matching them…"),
    edges: tr("1/3 Wall edges of each map"),
    compare: tr("2/3 Comparing edges: sliding one map onto the other"),
    result: tr("3/3 One merged map"),
    error: error,
  }[phase];
  const res = data?.res;
  return (
    <div className="merge-view" data-testid="merge-view" data-step={step}>
      <header>
        <strong>{tr("Merged map")}</strong>
        <span className="muted">{caption}</span>
        {phase === "compare" && (
          <Badge tone="muted">
            {tr("Edges matching")} {Math.round(match * 100)}%
          </Badge>
        )}
        {phase === "result" && res && (
          <>
            <Badge tone={res.accepted ? "ok" : "warn"}>
              {res.accepted
                ? tr("Maps agree")
                : tr("Not confident: best guess")}
            </Badge>
            <span className="muted">
              {tr("score")} {Math.round(res.score * 100)}% · {tr("overlap")}{" "}
              {Math.round(res.overlap * 100)}%
            </span>
          </>
        )}
        {phase === "result" && res && (
          <>
            <button
              type="button"
              className="button primary"
              disabled={align.busy || !!mergeAlignBlock(res, [A.id, B.id])}
              title={tr(
                mergeAlignBlock(res, [A.id, B.id]) ||
                  "Align both robots to this merge (robots must be disarmed).",
              )}
              data-armed={armed}
              onClick={() => void runAlign(false)}
            >
              {tr("Use for Swarm")}
            </button>
            <button
              type="button"
              className="button"
              disabled={align.busy}
              onClick={() => void runAlign(true)}
            >
              {tr("Clear shared frame")}
            </button>
          </>
        )}
        <button type="button" className="button" onClick={onClose}>
          {tr("Close")}
        </button>
      </header>
      {align.text && (
        <p
          className={`merge-view-note ${align.error ? "error" : "muted"}`}
          role="status"
        >
          {align.text}
        </p>
      )}
      {phase === "result" && res && !res.accepted && res.message && (
        <p className="muted merge-view-note">{res.message}</p>
      )}
      <div className="merge-view-stage" ref={stage}>
        <canvas ref={canvas} className="merge-view-canvas" />
      </div>
    </div>
  );
}
