"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Maximize,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import type { LocalMap2D } from "@/gen/orgcs/urp/v1/sensor_pb";
import type { MergeLocalMapsResponse } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import {
  canDriveRobot,
  newRequestId,
  useBackend,
  useFleet,
  usePermission,
  type BackendState,
} from "@/lib/backend/store";
import {
  fleetLease,
  releaseFleetLease,
  retainFleetLease,
} from "@/lib/backend/fleet-mission-session";
import { apiError } from "@/lib/backend/api";
import { parseFrameStatus } from "@/lib/frame-alignment";
import { supportsCommand } from "@/lib/robot-contract";
import { subscribeLocalMap } from "@/lib/backend/local-map-feed";
import { useI18n } from "@/lib/i18n";
import { Badge } from "@/components/ui";
import {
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
  type Palette,
  type Size,
  type TrailPoint,
  type View,
} from "@/lib/local-map";
import {
  IDENTITY,
  applyTf,
  defaultPair,
  nudge,
  pairKey,
  poseInMerged,
  shouldRefresh,
  type Nudge,
  type Pt,
  type Tf,
} from "@/lib/merged-map";

type Grid = { map: LocalMap2D; cells: Uint8Array };
type Pose = { x: number; y: number; yaw: number };
type Result = { key: string; res: MergeLocalMapsResponse; grid?: Grid };

function frameCommandReason(
  ids: (string | undefined)[],
  state: Pick<BackendState, "api" | "registry" | "principal" | "snapshots">,
  canCommand: boolean,
) {
  if (!state.api) return "Backend is not connected.";
  if (ids.length !== 2 || !ids[0] || !ids[1] || ids[0] === ids[1])
    return "Pick two robots first.";
  for (const id of [ids[0], ids[1]]) {
    const raw = state.registry[id];
    if (!supportsCommand(raw, CommandKind.SET_FRAME_ALIGNMENT))
      return "Both robots must support frame alignment.";
    if (!raw || !canDriveRobot(raw, state.principal) || !canCommand)
      return "You need permission to control both robots.";
    if (state.snapshots[id]?.state?.mode?.armed)
      return "Disarm both robots first.";
  }
  return "";
}

/** One robot's own SLAM stream: latest grid, pose and trail (in its own map frame). */
function useRobotMap(robotId: string | undefined) {
  const api = useBackend((s) => s.api);
  const [state, setState] = useState<{
    id?: string;
    grid?: Grid;
    pose?: Pose;
    trail: TrailPoint[];
  }>({ trail: [] });
  const ticket = useRef(0);
  useEffect(() => {
    if (!api || !robotId) return;
    return subscribeLocalMap(api, robotId, (message) => {
      const map = message.map;
      if (message.robotId !== robotId || !map) return;
      const t = Date.now();
      if (map.pose) {
        const p = { x: map.pose.xM, y: map.pose.yM, yaw: map.pose.yawRad };
        setState((old) => ({
          ...(old.id === robotId ? old : { trail: [] }),
          id: robotId,
          pose: p,
          trail: pushTrail(old.id === robotId ? old.trail : [], {
            x: p.x,
            y: p.y,
            t,
          }),
        }));
      }
      if (map.width > 0 && map.height > 0) {
        const mine = ++ticket.current;
        decodeCells(map.cellsZlib, map.width, map.height).then(
          (cells) => {
            if (mine === ticket.current)
              setState((old) => ({
                ...old,
                id: robotId,
                grid: { map, cells },
              }));
          },
          () => {},
        );
      }
    });
  }, [api, robotId]);
  return state.id === robotId ? state : { trail: [] as TrailPoint[] };
}

function gridBitmap(grid: Grid, palette: Palette) {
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
  return image;
}

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div className="merge-bar">
      <span>{label}</span>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={value}
      >
        <i
          style={{
            width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`,
          }}
        />
      </div>
      <b>{value.toFixed(2)}</b>
    </div>
  );
}

/** Two robots' SLAM maps merged by the server, with explicit navigation alignment. */
export function MergedMapPanel({
  only,
  autoMerge = false,
}: {
  only?: string[];
  /** The Indoor map header already requested a merge; run it once for the chosen pair. */
  autoMerge?: boolean;
} = {}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const registry = useBackend((s) => s.registry);
  const principal = useBackend((s) => s.principal);
  const snapshots = useBackend((s) => s.snapshots);
  const health = useBackend((s) => s.health);
  const canCommand = usePermission("control.command");
  const fleet = useFleet();
  // `only` limits the pair to robots shown in the indoor tiles.
  const robots = useMemo(
    () => (only ? fleet.filter((r) => only.includes(r.id)) : fleet),
    [fleet, only],
  );
  const [choice, setChoice] = useState<[string?, string?]>([]);
  const fallback = useMemo(() => defaultPair(robots), [robots]);
  const has = (id?: string) => !!id && robots.some((r) => r.id === id);
  const a = has(choice[0]) ? choice[0] : fallback[0];
  const b =
    has(choice[1]) && choice[1] !== a
      ? choice[1]
      : fallback[1] !== a
        ? fallback[1]
        : undefined;
  const key = a && b ? pairKey(a, b) : "";
  const aligned = useBackend((s) => s.mergedAlignments[key]);
  const mapA = useRobotMap(a);
  const mapB = useRobotMap(b);

  const [result, setResult] = useState<Result>();
  const [error, setError] = useState<{ key: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    key: string;
    clear: boolean;
  }>();
  const [alignmentMessage, setAlignmentMessage] = useState<{
    key: string;
    text: string;
    error: boolean;
  }>();
  const [nudged, setNudged] = useState<{ key: string; tf: Tf }>();
  const busyRef = useRef(false);
  const lastRef = useRef(0);
  const shown = result?.key === key ? result : undefined;
  const nudgeTf = nudged?.key === key ? nudged.tf : undefined;
  const res = shown?.res;
  const pending = confirmation?.key === key ? confirmation : undefined;
  const reason = frameCommandReason(
    [a, b],
    { api, registry, principal, snapshots },
    canCommand,
  );
  const navigationReason =
    reason ||
    (!res?.accepted
      ? "An accepted merge is required for navigation."
      : res.robots.length !== 2 ||
          ![a, b].every((id) =>
            res.robots.some(
              (r) => r.robotId === id && r.slamSession > 0 && r.transform,
            ),
          )
        ? "Both robots need SLAM sessions and transforms. Merge again."
        : "");
  const serverB = res?.robots.find((r) => r.robotId === b)?.transform;
  const tfB: Tf =
    nudgeTf ??
    (serverB
      ? { xM: serverB.xM, yM: serverB.yM, yawRad: serverB.yawRad }
      : IDENTITY);

  const setAligned = (tf?: Tf) =>
    useBackend.setState((s) => {
      const next = { ...s.mergedAlignments };
      if (tf) next[key] = tf;
      else delete next[key];
      return { mergedAlignments: next };
    });

  async function alignFrames(clear: boolean) {
    if (!api || !a || !b || busyRef.current) return;
    const ids = [a, b];
    const acquired: { robotId: string; leaseId: string }[] = [];
    const runKey = key;
    const check = () => {
      const state = useBackend.getState();
      const block = frameCommandReason(
        ids,
        state,
        state.mode === "mock" ||
          !!state.principal?.permissions.includes("control.command"),
      );
      if (block || (!clear && navigationReason))
        throw new Error(tr(block || navigationReason));
    };
    const leaseFor = (id: string) => {
      const state = useBackend.getState();
      const selected = state.lease;
      return (
        fleetLease(id) ??
        (selected?.robotId === id &&
        selected.operatorId === state.principal?.subject
          ? selected
          : undefined)
      );
    };
    busyRef.current = true;
    setBusy(true);
    setAlignmentMessage(undefined);
    try {
      check();
      // Reuse existing team/manual control; release only leases acquired here.
      for (const robotId of ids) {
        if (!leaseFor(robotId)) {
          const lease = await retainFleetLease(robotId);
          acquired.push({ robotId, leaseId: lease.leaseId });
        }
      }
      const targets = clear
        ? ids.map((robotId) => ({
            robotId,
            transform: undefined,
            slamSession: 0,
          }))
        : res!.robots;
      for (const robot of targets) {
        check();
        const lease = leaseFor(robot.robotId);
        if (!lease)
          throw new Error(`${robot.robotId}: ${tr("Control lease lost.")}`);
        const request = {
          robotId: robot.robotId,
          leaseId: lease.leaseId,
          requestId: newRequestId(),
          confirmed: true,
          command: {
            case: "setFrameAlignment" as const,
            value: clear
              ? { clear: true }
              : {
                  xM: robot.transform!.xM,
                  yM: robot.transform!.yM,
                  yawRad: robot.transform!.yawRad,
                  referenceRobotId: res!.robots[0].robotId,
                  slamSession: robot.slamSession,
                  clear: false,
                },
          },
        };
        const response = await api.control
          .issueCommand(request)
          .catch((e: unknown) => {
            const code = ConnectError.from(e).code;
            if (code === Code.Unavailable || code === Code.DeadlineExceeded)
              return api.control.issueCommand(request);
            throw e;
          });
        const status = response.command?.status ?? CommandStatus.UNSPECIFIED;
        if (
          status !== CommandStatus.APPLIED &&
          status !== CommandStatus.ACCEPTED
        )
          throw new Error(
            `${robot.robotId}: ${CommandStatus[status]}${response.command?.message ? `: ${response.command.message}` : ""}`,
          );
      }
      setAlignmentMessage({
        key: runKey,
        text: tr("Alignment commands accepted. Waiting for robot health."),
        error: false,
      });
    } catch (e) {
      setAlignmentMessage({
        key: runKey,
        text: e instanceof ConnectError ? apiError(e) : (e as Error).message,
        error: true,
      });
    } finally {
      await Promise.all(
        acquired.map(({ robotId, leaseId }) =>
          fleetLease(robotId)?.leaseId === leaseId
            ? releaseFleetLease(robotId)
            : undefined,
        ),
      );
      busyRef.current = false;
      setBusy(false);
      setConfirmation(undefined);
    }
  }

  const run = async (o: { hint?: Tf; refine: boolean; force?: boolean }) => {
    if (!api || !a || !b || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const runKey = key;
    try {
      const r = await api.telemetry.mergeLocalMaps({
        robotIds: [a, b],
        hint: o.hint,
        refineOnly: o.refine,
      });
      const m = r.merged;
      const grid =
        m && m.width > 0 && m.height > 0
          ? { map: m, cells: await decodeCells(m.cellsZlib, m.width, m.height) }
          : undefined;
      setResult({ key: runKey, res: r, grid });
      setError(undefined);
      const t = r.robots.find((x) => x.robotId === b)?.transform;
      if (t && (o.force || r.accepted))
        useBackend.setState((s) => ({
          mergedAlignments: {
            ...s.mergedAlignments,
            [runKey]: { xM: t.xM, yM: t.yM, yawRad: t.yawRad },
          },
        }));
      if (o.force) setNudged(undefined);
    } catch (e) {
      setError({ key: runKey, text: ConnectError.from(e).rawMessage });
    } finally {
      busyRef.current = false;
      lastRef.current = Date.now();
      setBusy(false);
    }
  };

  const autoMergedKey = useRef("");
  const mergeRequested = useEffectEvent(() => {
    setAligned(undefined);
    void run({ refine: false });
  });
  useEffect(() => {
    if (!autoMerge || !api || !key || autoMergedKey.current === key) return;
    autoMergedKey.current = key;
    mergeRequested();
  }, [autoMerge, api, key]);

  // Accepted alignment: keep refining around it as the robots drive.
  const nudging = !!nudgeTf;
  useEffect(() => {
    if (!key || confirmation?.key === key) return;
    const timer = window.setInterval(() => {
      const hint = useBackend.getState().mergedAlignments[key];
      if (
        hint &&
        shouldRefresh({
          aligned: true,
          busy: busyRef.current,
          nudging,
          lastMs: lastRef.current,
          nowMs: Date.now(),
        })
      )
        void run({ hint, refine: true });
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nudging, api, confirmation?.key]);

  // ---- view and drawing ----
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [manual, setManual] = useState<View>();
  const [theme, setTheme] = useState(0);
  const pointers = useRef(new Map<number, Pt>());
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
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

  const colourOf = (id?: string) =>
    robots.find((r) => r.id === id)?.color ?? "#d9480f";
  const nameOf = (id?: string) =>
    robots.find((r) => r.id === id)?.name ?? id ?? "";
  // Live poses in the merged frame; the response pose until the stream delivers one.
  const poseOf = (
    id: string | undefined,
    tf: Tf,
    live?: Pose,
  ): Pose | undefined => {
    if (live) return poseInMerged(tf, live);
    const p = res?.robots.find((r) => r.robotId === id)?.pose;
    return p ? { x: p.xM, y: p.yM, yaw: p.yawRad } : undefined;
  };
  const poseA = poseOf(a, IDENTITY, mapA.pose);
  const poseB = poseOf(b, tfB, mapB.pose);

  const ready = size.width > 0 && size.height > 0;
  const fit = useMemo((): View | undefined => {
    const m = shown?.grid?.map;
    if (!m || !ready) return undefined;
    return fitBounds(
      {
        minX: m.originXM,
        minY: m.originYM,
        maxX: m.originXM + m.width * m.resolutionM,
        maxY: m.originYM + m.height * m.resolutionM,
      },
      size,
    );
  }, [shown?.grid, size, ready]);
  const view = manual ?? fit;
  const suggestion = !!res && !res.accepted;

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
    ctx.fillStyle = token("--slam-bg");
    ctx.fillRect(0, 0, size.width, size.height);
    if (!view) return;
    ctx.font = "10px var(--font-mono), monospace";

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

    const palette: Palette = {
      free: parseHex(token("--slam-free")),
      occupied: parseHex(token("--slam-occupied")),
    };
    const drawGrid = (grid: Grid, tf: Tf, alpha: number) => {
      const { map } = grid;
      const o = worldToScreen(view, size, tf.xM, tf.yM);
      ctx.save();
      ctx.translate(o.x, o.y);
      ctx.rotate(-tf.yawRad);
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        gridBitmap(grid, palette),
        map.originXM * view.scale,
        -(map.originYM + map.height * map.resolutionM) * view.scale,
        map.width * map.resolutionM * view.scale,
        map.height * map.resolutionM * view.scale,
      );
      ctx.restore();
    };
    // While nudging, show the two robots' own grids so B's shift is visible.
    if (nudgeTf && mapA.grid && mapB.grid) {
      drawGrid(mapA.grid, IDENTITY, 0.9);
      drawGrid(mapB.grid, nudgeTf, 0.7);
    } else if (shown?.grid) {
      drawGrid(shown.grid, IDENTITY, suggestion ? 0.55 : 1);
      if (suggestion) {
        const m = shown.grid.map;
        const p = worldToScreen(
          view,
          size,
          m.originXM,
          m.originYM + m.height * m.resolutionM,
        );
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = token("--slam-robot");
        ctx.lineWidth = 2;
        ctx.strokeRect(
          p.x,
          p.y,
          m.width * m.resolutionM * view.scale,
          m.height * m.resolutionM * view.scale,
        );
        ctx.restore();
      }
    }

    const t = Date.now();
    for (const [id, tf, trail] of [
      [a, IDENTITY, mapA.trail],
      [b, tfB, mapB.trail],
    ] as const) {
      ctx.strokeStyle = colourOf(id);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      for (let i = 1; i < trail.length; i++) {
        ctx.globalAlpha =
          1 - Math.min(1, Math.max(0, (t - trail[i].t) / 120_000)) * 0.9;
        const p = worldToScreen(view, size, ...pt(applyTf(tf, trail[i - 1])));
        const q = worldToScreen(view, size, ...pt(applyTf(tf, trail[i])));
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    for (const [id, pose] of [
      [a, poseA],
      [b, poseB],
    ] as const) {
      if (!pose) continue;
      const p = worldToScreen(view, size, pose.x, pose.y);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-pose.yaw);
      ctx.fillStyle = colourOf(id);
      ctx.strokeStyle = token("--slam-bg");
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(11, 0);
      ctx.lineTo(-8, 7);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-8, -7);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = token("--slam-text");
      ctx.fillText(nameOf(id), p.x + 12, p.y - 10);
    }

    const bar = niceStep(100 / view.scale);
    ctx.strokeStyle = token("--slam-text");
    ctx.fillStyle = token("--slam-text");
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(12, size.height - 14);
    ctx.lineTo(12 + bar * view.scale, size.height - 14);
    ctx.stroke();
    ctx.fillText(`${bar} m`, 12, size.height - 20);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    view,
    size,
    ready,
    theme,
    shown,
    nudgeTf,
    mapA,
    mapB,
    suggestion,
    a,
    b,
    robots,
  ]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !view) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      setManual(
        zoomAt(
          view,
          size,
          event.clientX - rect.left,
          event.clientY - rect.top,
          Math.exp(-event.deltaY * 0.0015),
        ),
      );
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [view, size]);

  const onPointerMove = (event: React.PointerEvent) => {
    const old = pointers.current.get(event.pointerId);
    if (!old || !view) return;
    const next = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, next);
    const dx = next.x - old.x;
    const dy = next.y - old.y;
    if (event.shiftKey && b && shown) {
      // Shift-drag moves robot B's map (merged frame, y up).
      setNudged({
        key,
        tf: {
          ...tfB,
          xM: tfB.xM + dx / view.scale,
          yM: tfB.yM - dy / view.scale,
        },
      });
    } else setManual(panBy(view, dx, dy));
  };

  const pivot: Pt | undefined = poseB;
  const doNudge = (kind: Nudge) => {
    if (shown) setNudged({ key, tf: nudge(tfB, kind, pivot) });
  };
  const nudgeButtons: [Nudge, string, typeof ArrowUp][] = [
    ["left", "Nudge left", ArrowLeft],
    ["right", "Nudge right", ArrowRight],
    ["up", "Nudge up", ArrowUp],
    ["down", "Nudge down", ArrowDown],
    ["ccw", "Rotate counter-clockwise", RotateCcw],
    ["cw", "Rotate clockwise", RotateCw],
  ];
  const errorText = error?.key === key ? error.text : "";
  const options = robots.map((r) => (
    <option key={r.id} value={r.id}>
      {r.name}
    </option>
  ));

  return (
    <div className="camera-panel slam-panel merged-panel">
      <div className="merge-pickers">
        <select
          aria-label={tr("Robot A")}
          value={a ?? ""}
          disabled={busy || !!pending}
          onChange={(e) => setChoice([e.target.value, b])}
        >
          {options}
        </select>
        <select
          aria-label={tr("Robot B")}
          value={b ?? ""}
          disabled={busy || !!pending}
          onChange={(e) => setChoice([a, e.target.value])}
        >
          {options}
        </select>
        <button
          type="button"
          className="merge-primary"
          disabled={!key || busy || !!pending}
          onClick={() => {
            setAligned(undefined);
            setManual(undefined);
            void run({ refine: false });
          }}
        >
          {tr(shown ? "Re-merge from scratch" : "Merge")}
        </button>
        <button
          type="button"
          aria-label={tr("Reset view")}
          title={tr("Reset view")}
          onClick={() => setManual(undefined)}
        >
          <Maximize size={14} />
        </button>
      </div>
      <div className="merge-pickers" aria-live="polite">
        {[a, b].map((id) => {
          if (!id) return null;
          const status = parseFrameStatus(health[id]?.health);
          const label =
            status.state === "aligned"
              ? `${tr("aligned to")} ${status.ref}`
              : status.state === "stale"
                ? tr("stale — SLAM restarted")
                : tr(status.state);
          return (
            <Badge
              key={id}
              tone={
                status.state === "stale"
                  ? "amber"
                  : status.state === "aligned"
                    ? "green"
                    : "muted"
              }
            >
              {nameOf(id)}: {label}
            </Badge>
          );
        })}
      </div>
      <div className="merge-pickers">
        <button
          type="button"
          className="merge-primary"
          disabled={!!navigationReason || busy || !!pending}
          onClick={() => setConfirmation({ key, clear: false })}
        >
          {tr("Use for navigation")}
        </button>
        <button
          type="button"
          disabled={!!reason || busy || !!pending}
          onClick={() => setConfirmation({ key, clear: true })}
        >
          {tr("Clear alignment")}
        </button>
      </div>
      {navigationReason && (
        <p className="small muted" role="status">
          {tr(navigationReason)}
        </p>
      )}
      {pending && (
        <div className="merge-status">
          <p>
            {tr("Both robots must be stopped and disarmed.")}{" "}
            {pending.clear
              ? tr("Their positions will jump back into their own frames.")
              : tr("Their positions will jump into {ref}'s frame.").replace(
                  "{ref}",
                  res?.robots[0]?.robotId ?? "",
                )}
          </p>
          <div className="merge-pickers">
            <button
              type="button"
              disabled={busy || !!(pending.clear ? reason : navigationReason)}
              onClick={() => void alignFrames(pending.clear)}
            >
              {tr("Confirm")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmation(undefined)}
            >
              {tr("Cancel")}
            </button>
          </div>
        </div>
      )}
      {alignmentMessage?.key === key && (
        <p
          className={alignmentMessage.error ? "merge-error" : "small muted"}
          role={alignmentMessage.error ? "alert" : "status"}
        >
          {alignmentMessage.text}
        </p>
      )}
      {errorText && (
        <p className="merge-error" role="alert">
          {errorText}
        </p>
      )}
      {res && (
        <div className="merge-status" data-testid="merge-status">
          {suggestion && (
            <p className="merge-warning" role="status">
              {tr(
                "Suggestion only: the match is not reliable. Nothing is sent to robots.",
              )}
            </p>
          )}
          <Bar label={tr("Score")} value={res.score} />
          <Bar label={tr("Overlap")} value={res.overlap} />
          {res.message && <p className="muted">{res.message}</p>}
          {suggestion && !aligned && (
            <button
              type="button"
              onClick={() => {
                if (serverB)
                  setAligned({
                    xM: serverB.xM,
                    yM: serverB.yM,
                    yawRad: serverB.yawRad,
                  });
                lastRef.current = Date.now();
              }}
            >
              {tr("Accept anyway")}
            </button>
          )}
          {aligned && (
            <span className="merge-live">{tr("Auto-refresh every 5 s")}</span>
          )}
        </div>
      )}
      <div className="slam-stage">
        <canvas
          ref={canvas}
          className="slam-canvas"
          role="img"
          aria-label={tr("Merged map")}
          data-state={!shown ? "empty" : suggestion ? "suggestion" : "merged"}
          data-robots={shown ? [a, b].join(",") : undefined}
          data-nudged={nudgeTf ? "true" : undefined}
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
        {!shown && (
          <p className="slam-empty muted">
            {tr(busy ? "Merging…" : "Pick two robots and press Merge")}
          </p>
        )}
      </div>
      {shown && (
        <div
          className="merge-nudge"
          role="group"
          aria-label={tr("Adjust alignment")}
        >
          {nudgeButtons.map(([kind, label, Icon]) => (
            <button
              key={kind}
              type="button"
              aria-label={tr(label)}
              title={tr(label)}
              onClick={() => doNudge(kind)}
            >
              <Icon size={14} />
            </button>
          ))}
          <button
            type="button"
            className="merge-primary"
            disabled={!nudgeTf || busy || !!pending}
            onClick={() =>
              nudgeTf && void run({ hint: nudgeTf, refine: true, force: true })
            }
          >
            {tr("Use this alignment")}
          </button>
          <button
            type="button"
            disabled={!nudgeTf}
            onClick={() => setNudged(undefined)}
          >
            {tr("Cancel adjustment")}
          </button>
          <span className="muted">{tr("Shift-drag moves robot B's map")}</span>
        </div>
      )}
    </div>
  );
}

const pt = (p: Pt): [number, number] => [p.x, p.y];
