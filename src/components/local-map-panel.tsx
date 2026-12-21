"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed, Maximize } from "lucide-react";
import { Badge } from "./ui";
import type { LocalMap2D } from "@/gen/orgcs/urp/v1/sensor_pb";
import { useBackend } from "@/lib/backend/store";
import { subscribeLocalMap } from "@/lib/backend/local-map-feed";
import { useI18n } from "@/lib/i18n";
import { useTeam } from "@/lib/team-store";
import {
  currentNavProgress,
  onboardPath,
  homeMarker,
  parseOnboardNav,
} from "@/lib/onboard-nav";
import {
  STALE_MS,
  cellsToRgba,
  decodeCells,
  fitBounds,
  niceStep,
  panBy,
  parseHex,
  pushTrail,
  screenToWorld,
  worldToScreen,
  zoomAt,
  type Bounds,
  type Palette,
  type Size,
  type TrailPoint,
  type View,
} from "@/lib/local-map";

type Grid = { map: LocalMap2D; cells: Uint8Array };
type Pose = { x: number; y: number; yaw: number };

/** Read-only SLAM occupancy map with robot pose and trail; sends no commands. */
export function LocalMapPanel({
  robotId,
  live = true,
  followDefault = false,
  onFrame,
}: {
  robotId: string;
  /** false: close the stream and keep the last frame (round-robin tiles). */
  live?: boolean;
  followDefault?: boolean;
  /** Called with whether the robot sent a map frame, once per frame. */
  onFrame?: () => void;
}) {
  const tr = useI18n();
  const api = useBackend((state) => state.api);
  const progress = useBackend((s) => s.snapshots[robotId]?.state?.navProgress);
  const health = useBackend((s) => s.health[robotId]?.health);
  const onboard = useTeam((s) => s.onboard?.[robotId]);
  const exploring = useTeam((s) => s.explore?.running);
  const canvas = useRef<HTMLCanvasElement>(null);
  const bitmap = useRef<{ grid: Grid; key: string; canvas: HTMLCanvasElement }>(
    undefined,
  );
  const decoding = useRef(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const onFrameRef = useRef(onFrame);
  useEffect(() => {
    onFrameRef.current = onFrame;
  });
  const [grid, setGrid] = useState<Grid>();
  const [pose, setPose] = useState<Pose>();
  const [trail, setTrail] = useState<TrailPoint[]>([]);
  const [arrivedMs, setArrivedMs] = useState(0);
  const [now, setNow] = useState(0);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [manual, setManual] = useState<View>();
  const [follow, setFollow] = useState(followDefault);
  const [theme, setTheme] = useState(0);

  useEffect(() => {
    if (!api || !live) return;
    return subscribeLocalMap(api, robotId, (message) => {
      const map = message.map;
      if (message.robotId !== robotId || !map) return;
      const t = Date.now();
      onFrameRef.current?.();
      setArrivedMs(t);
      setNow(t);
      if (map.pose) {
        const p = { x: map.pose.xM, y: map.pose.yM, yaw: map.pose.yawRad };
        setPose(p);
        setTrail((old) => pushTrail(old, { x: p.x, y: p.y, t }));
      }
      // Pose-only frames keep the last grid.
      if (map.width > 0 && map.height > 0) {
        const ticket = ++decoding.current;
        decodeCells(map.cellsZlib, map.width, map.height).then(
          (cells) => {
            if (ticket === decoding.current) setGrid({ map, cells });
          },
          () => {},
        );
      }
    });
  }, [api, robotId, live]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    // Redraw (and recolour the grid) when the light/dark theme flips.
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const bump = () => setTheme((v) => v + 1);
    media.addEventListener("change", bump);
    const attr = new MutationObserver(bump);
    attr.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      observer.disconnect();
      media.removeEventListener("change", bump);
      attr.disconnect();
    };
  }, []);

  const ready = size.width > 0 && size.height > 0;
  const view = useMemo((): View | undefined => {
    const xs: number[] = [];
    const ys: number[] = [];
    if (grid) {
      const { map } = grid;
      xs.push(map.originXM, map.originXM + map.width * map.resolutionM);
      ys.push(map.originYM, map.originYM + map.height * map.resolutionM);
    }
    if (pose) {
      xs.push(pose.x);
      ys.push(pose.y);
    }
    const bounds: Bounds | undefined = xs.length
      ? {
          minX: Math.min(...xs),
          maxX: Math.max(...xs),
          minY: Math.min(...ys),
          maxY: Math.max(...ys),
        }
      : undefined;
    const base =
      manual ?? (bounds && ready ? fitBounds(bounds, size) : undefined);
    return follow && pose && base ? { ...base, cx: pose.x, cy: pose.y } : base;
  }, [grid, pose, manual, follow, size, ready]);

  const home = useMemo(
    () => homeMarker(progress, grid?.map.slamSession),
    [progress, grid],
  );

  const hasFrame = arrivedMs > 0;
  const fresh = hasFrame && now - arrivedMs < STALE_MS;
  const ageS = hasFrame ? Math.max(0, now - arrivedMs) / 1000 : 0;
  const navPath = useMemo(
    () =>
      parseOnboardNav(health).status === "ok" &&
      !onboard?.finished &&
      (!onboard || exploring)
        ? onboardPath(
            currentNavProgress(progress, onboard?.taskId),
            grid?.map.slamSession,
          )
        : [],
    [health, progress, onboard, exploring, grid],
  );

  useEffect(() => {
    const element = canvas.current;
    if (!element || !ready) return;
    const dpr = window.devicePixelRatio || 1;
    element.width = Math.round(size.width * dpr);
    element.height = Math.round(size.height * dpr);
    const ctx = element.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(element);
    const token = (name: string) => css.getPropertyValue(name).trim();
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.fillStyle = token("--slam-bg");
    ctx.fillRect(0, 0, size.width, size.height);
    if (!view) return;
    ctx.font = "10px var(--font-mono), monospace";

    // Metre grid.
    const step = niceStep(60 / view.scale);
    const tl = screenToWorld(view, size, 0, 0);
    const br = screenToWorld(view, size, size.width, size.height);
    ctx.strokeStyle = token("--slam-grid");
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = Math.ceil(tl.x / step) * step; x <= br.x; x += step) {
      const sx = Math.round(worldToScreen(view, size, x, 0).x) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, size.height);
    }
    for (let y = Math.ceil(br.y / step) * step; y <= tl.y; y += step) {
      const sy = Math.round(worldToScreen(view, size, 0, y).y) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(size.width, sy);
    }
    ctx.stroke();

    // Occupancy grid, cached as an image until the grid or palette changes.
    if (grid) {
      const palette: Palette = {
        free: parseHex(token("--slam-free")),
        occupied: parseHex(token("--slam-occupied")),
      };
      const key = JSON.stringify(palette);
      if (bitmap.current?.grid !== grid || bitmap.current.key !== key) {
        const image = document.createElement("canvas");
        image.width = grid.map.width;
        image.height = grid.map.height;
        const data = cellsToRgba(
          grid.cells,
          grid.map.width,
          grid.map.height,
          palette,
        );
        image
          .getContext("2d")
          ?.putImageData(
            new ImageData(
              data as Uint8ClampedArray<ArrayBuffer>,
              image.width,
              image.height,
            ),
            0,
            0,
          );
        bitmap.current = { grid, key, canvas: image };
      }
      const { map } = grid;
      const topLeft = worldToScreen(
        view,
        size,
        map.originXM,
        map.originYM + map.height * map.resolutionM,
      );
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        bitmap.current.canvas,
        topLeft.x,
        topLeft.y,
        map.width * map.resolutionM * view.scale,
        map.height * map.resolutionM * view.scale,
      );
    }

    // Fading trail.
    const t = Date.now();
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = token("--slam-trail");
    for (let i = 1; i < trail.length; i++) {
      const age = Math.min(1, Math.max(0, (t - trail[i].t) / 120_000));
      ctx.globalAlpha = 1 - age * 0.9;
      const a = worldToScreen(view, size, trail[i - 1].x, trail[i - 1].y);
      const b = worldToScreen(view, size, trail[i].x, trail[i].y);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Planned onboard path is in this robot's own SLAM frame, just like its local grid.
    if (navPath.length > 1) {
      ctx.save();
      ctx.strokeStyle = token("--slam-robot");
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      navPath.forEach((point, i) => {
        const p = worldToScreen(view, size, point.x, point.y);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Recorded home: house glyph in the robot colour, same SLAM session only.
    if (home) {
      const h = worldToScreen(view, size, home.x, home.y);
      ctx.save();
      ctx.fillStyle = token("--slam-robot");
      ctx.strokeStyle = token("--slam-bg");
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(h.x, h.y - 10);
      ctx.lineTo(h.x + 9, h.y - 2);
      ctx.lineTo(h.x + 6, h.y - 2);
      ctx.lineTo(h.x + 6, h.y + 7);
      ctx.lineTo(h.x - 6, h.y + 7);
      ctx.lineTo(h.x - 6, h.y - 2);
      ctx.lineTo(h.x - 9, h.y - 2);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.restore();
    }

    // Robot arrow, dimmed when the stream is stale.
    if (pose) {
      const p = worldToScreen(view, size, pose.x, pose.y);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-pose.yaw);
      ctx.globalAlpha = fresh ? 1 : 0.45;
      ctx.fillStyle = token("--slam-robot");
      ctx.strokeStyle = token("--slam-bg");
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(10, 0);
      ctx.lineTo(-7, 6);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-7, -6);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.restore();
    }

    // Scale bar.
    const bar = niceStep(100 / view.scale);
    const barPx = bar * view.scale;
    ctx.fillStyle = token("--slam-text");
    ctx.strokeStyle = token("--slam-text");
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(12, size.height - 14);
    ctx.lineTo(12 + barPx, size.height - 14);
    ctx.moveTo(12, size.height - 18);
    ctx.lineTo(12, size.height - 10);
    ctx.moveTo(12 + barPx, size.height - 18);
    ctx.lineTo(12 + barPx, size.height - 10);
    ctx.stroke();
    ctx.fillText(`${bar} m`, 12, size.height - 22);
  }, [view, grid, pose, trail, fresh, size, ready, theme, navPath, home]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !view) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const next = zoomAt(
        view,
        size,
        event.clientX - rect.left,
        event.clientY - rect.top,
        Math.exp(-event.deltaY * 0.0015),
      );
      setManual(follow ? { ...next, cx: view.cx, cy: view.cy } : next);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [view, size, follow]);

  const onPointerMove = (event: React.PointerEvent) => {
    const old = pointers.current.get(event.pointerId);
    if (!old || !view) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const next = { x: event.clientX, y: event.clientY };
    const others = [...pointers.current.entries()].filter(
      ([id]) => id !== event.pointerId,
    );
    if (others.length) {
      // Pinch: zoom about the midpoint by the change in finger distance.
      const other = others[0][1];
      const factor =
        Math.hypot(next.x - other.x, next.y - other.y) /
        Math.max(1, Math.hypot(old.x - other.x, old.y - other.y));
      setManual(
        zoomAt(
          view,
          size,
          (next.x + other.x) / 2 - rect.left,
          (next.y + other.y) / 2 - rect.top,
          factor,
        ),
      );
    } else {
      setFollow(false);
      setManual(panBy(view, next.x - old.x, next.y - old.y));
    }
    pointers.current.set(event.pointerId, next);
  };

  const mapW = grid ? grid.map.width * grid.map.resolutionM : 0;
  const mapH = grid ? grid.map.height * grid.map.resolutionM : 0;
  return (
    <div className="camera-panel slam-panel">
      <div className="slam-toolbar">
        <Badge tone={fresh ? "green" : "muted"}>
          {tr(fresh ? "LIVE" : hasFrame ? "Stale" : "No data")}
        </Badge>
        {navPath.length > 1 && <Badge tone="muted">{tr("Onboard path")}</Badge>}
        <span className="slam-stats" data-testid="slam-stats">
          {grid
            ? `${mapW.toFixed(1)}×${mapH.toFixed(1)} m · ${grid.map.resolutionM.toFixed(2)} m/${tr("cell")} · ${tr("seq")} ${grid.map.mapSeq} · ${ageS.toFixed(1)} s`
            : hasFrame
              ? `${ageS.toFixed(1)} s`
              : ""}
        </span>
        <span className="slam-actions">
          <button
            type="button"
            aria-label={tr("Follow robot")}
            aria-pressed={follow}
            title={tr("Follow robot")}
            disabled={!pose}
            onClick={() => setFollow((value) => !value)}
          >
            <LocateFixed size={14} />
          </button>
          <button
            type="button"
            aria-label={tr("Reset view")}
            title={tr("Reset view")}
            onClick={() => {
              setManual(undefined);
              setFollow(false);
            }}
          >
            <Maximize size={14} />
          </button>
        </span>
      </div>
      <div className="slam-stage">
        <canvas
          ref={canvas}
          className="slam-canvas"
          role="img"
          aria-label={tr("SLAM map")}
          data-state={!hasFrame ? "empty" : fresh ? "live" : "stale"}
          data-pose={
            pose
              ? `${pose.x.toFixed(2)},${pose.y.toFixed(2)},${pose.yaw.toFixed(2)}`
              : undefined
          }
          data-map-seq={grid?.map.mapSeq}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            pointers.current.set(event.pointerId, {
              x: event.clientX,
              y: event.clientY,
            });
          }}
          onPointerMove={onPointerMove}
          onPointerUp={(event) => pointers.current.delete(event.pointerId)}
          onPointerCancel={(event) => pointers.current.delete(event.pointerId)}
        />
        {!hasFrame && (
          <p className="slam-empty muted">
            {tr("No SLAM map from this robot yet")}
          </p>
        )}
      </div>
    </div>
  );
}
