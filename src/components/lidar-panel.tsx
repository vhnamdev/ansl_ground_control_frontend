"use client";

import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import { GripVertical, Radar } from "lucide-react";
import { Badge } from "./ui";
import type { LidarScan2D } from "@/gen/orgcs/urp/v1/sensor_pb";
import { useBackend } from "@/lib/backend/store";
import { watchForever } from "@/lib/backend/stream";
import { useI18n } from "@/lib/i18n";
import { telemetryNumber } from "@/lib/telemetry-values";

const ranges = [5, 10, 20] as const;
const SECTOR_COUNT = 12;
const WARNING_DISTANCE_M = 1;
const MIN_POINT_DISTANCE_M = 0.15;
const FRESH_FRAME_MS = 2000;

type Frame = { scan: LidarScan2D; receivedMs: number; arrivedMs: number };
type ProximityAlert = {
  closestDistanceM: number;
  frontDistanceM?: number;
};

function timestampMs(seconds: bigint, nanos: number) {
  return Number(seconds) * 1000 + nanos / 1_000_000;
}

export function LidarPanel({
  robotId,
  dragHandleProps,
}: {
  robotId: string;
  dragHandleProps?: HTMLAttributes<HTMLDivElement>;
}) {
  const tr = useI18n();
  const api = useBackend((state) => state.api);
  const heading = useBackend((state) => {
    const snapshot = state.snapshots[robotId]?.state;
    return telemetryNumber(snapshot?.headingDeg, snapshot?.quality);
  });
  const offline = useBackend(
    (state) =>
      state.robots.find((r) => r.id === robotId)?.freshness === "OFFLINE",
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frame, setFrame] = useState<Frame>();
  const [proximityAlert, setProximityAlert] = useState<ProximityAlert>();
  const [now, setNow] = useState(0);
  const [rangeIndex, setRangeIndex] = useState(1);
  const [sizeRevision, setSizeRevision] = useState(0);

  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    void watchForever(
      (signal) => api.telemetry.watchLidar({ robotId }, { signal }),
      (message) => {
        if (message.robotId !== robotId || !message.scan) return;
        const receivedMs = message.receivedAt
          ? timestampMs(message.receivedAt.seconds, message.receivedAt.nanos)
          : Date.now();
        setFrame({ scan: message.scan, receivedMs, arrivedMs: Date.now() });
        setNow(Date.now());
      },
      controller.signal,
      () => {},
    );
    return () => controller.abort();
  }, [api, robotId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!canvas.current) return;
    const observer = new ResizeObserver(() =>
      setSizeRevision((value) => value + 1),
    );
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, []);

  const ageMs = frame ? Math.max(0, now - frame.receivedMs) : Infinity;
  const fresh = !!frame && now - frame.arrivedMs < FRESH_FRAME_MS;
  const pointCount = frame ? Math.floor(frame.scan.pointsXyCm.length / 4) : 0;
  const visibleRange = ranges[rangeIndex];
  const headingLabel =
    heading === undefined
      ? "—"
      : `${Math.round(((heading % 360) + 360) % 360)}°`;

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    if (!width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    element.width = Math.round(width * dpr);
    element.height = Math.round(height * dpr);
    const context = element.getContext("2d");
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = "#07100d";
    context.fillRect(0, 0, width, height);
    const centerX = width / 2;
    const centerY = height / 2;
    const pixelsPerMetre = (Math.min(width, height) * 0.45) / visibleRange;
    context.strokeStyle = "rgba(181, 237, 117, 0.25)";
    context.fillStyle = "rgba(218, 230, 220, 0.65)";
    context.font = "10px var(--font-mono), monospace";
    context.lineWidth = 1;
    for (const radius of [2, 5, 10]) {
      if (radius > visibleRange) continue;
      const pixels = radius * pixelsPerMetre;
      context.beginPath();
      context.arc(centerX, centerY, pixels, 0, Math.PI * 2);
      context.stroke();
      const ringLabel = `${radius} m`;
      // Label each ring on its lower-left diagonal, clear of the proximity
      // arcs (radius 24 px) and the red distance label; tiny rings stay unlabelled.
      if (pixels >= 40)
        context.fillText(
          ringLabel,
          centerX -
            pixels * Math.SQRT1_2 -
            context.measureText(ringLabel).width -
            2,
          centerY + pixels * Math.SQRT1_2 + 10,
        );
    }
    context.strokeStyle = "rgba(181, 237, 117, 0.15)";
    context.beginPath();
    context.moveTo(centerX, 0);
    context.lineTo(centerX, height);
    context.moveTo(0, centerY);
    context.lineTo(width, centerY);
    context.stroke();
    let nextAlert: ProximityAlert | undefined;
    if (fresh && frame) {
      const sectorWidth = (Math.PI * 2) / SECTOR_COUNT;
      const nearestBySector = new Float32Array(SECTOR_COUNT);
      nearestBySector.fill(Infinity);
      const view = new DataView(
        frame.scan.pointsXyCm.buffer,
        frame.scan.pointsXyCm.byteOffset,
        frame.scan.pointsXyCm.byteLength,
      );
      context.fillStyle = "#b5ed75";
      for (let offset = 0; offset + 3 < view.byteLength; offset += 4) {
        const x = view.getInt16(offset, true) / 100;
        const y = view.getInt16(offset + 2, true) / 100;
        const distance = Math.hypot(x, y);
        if (distance >= MIN_POINT_DISTANCE_M) {
          const angle = Math.atan2(y, x);
          const sector =
            Math.floor((angle + sectorWidth / 2 + Math.PI * 2) / sectorWidth) %
            SECTOR_COUNT;
          nearestBySector[sector] = Math.min(nearestBySector[sector], distance);
        }
        const screenX = centerX - y * pixelsPerMetre;
        const screenY = centerY - x * pixelsPerMetre;
        if (
          screenX >= 0 &&
          screenX <= width &&
          screenY >= 0 &&
          screenY <= height
        )
          context.fillRect(screenX - 1, screenY - 1, 2, 2);
      }

      context.save();
      context.lineCap = "butt";
      context.lineWidth = 6;
      const proximityRadius = 24;
      const arcGap = 0.055;
      let closestSector = -1;
      let closestDistance = Infinity;
      for (let sector = 0; sector < SECTOR_COUNT; sector += 1) {
        const distance = nearestBySector[sector];
        const alert = distance <= WARNING_DISTANCE_M;
        context.strokeStyle = alert ? "#ff5d57" : "#55d982";
        const centerAngle = -Math.PI / 2 - sector * sectorWidth;
        context.beginPath();
        context.arc(
          centerX,
          centerY,
          proximityRadius,
          centerAngle - sectorWidth / 2 + arcGap,
          centerAngle + sectorWidth / 2 - arcGap,
        );
        context.stroke();
        if (alert && distance < closestDistance) {
          closestDistance = distance;
          closestSector = sector;
        }
      }

      context.strokeStyle = "rgba(255, 197, 90, 0.72)";
      context.lineWidth = 1;
      context.setLineDash([4, 4]);
      context.beginPath();
      context.arc(
        centerX,
        centerY,
        WARNING_DISTANCE_M * pixelsPerMetre,
        0,
        Math.PI * 2,
      );
      context.stroke();
      context.setLineDash([]);

      if (closestSector >= 0) {
        const labelAngle = -Math.PI / 2 - closestSector * sectorWidth;
        const labelX = centerX + Math.cos(labelAngle) * 43;
        const labelY = centerY + Math.sin(labelAngle) * 43;
        const label = `${closestDistance.toFixed(1)} m`;
        context.font = "600 10px var(--font-mono), monospace";
        context.textAlign = "center";
        context.textBaseline = "middle";
        const labelWidth = context.measureText(label).width + 8;
        context.fillStyle = "rgba(7, 16, 13, 0.88)";
        context.fillRect(labelX - labelWidth / 2, labelY - 8, labelWidth, 16);
        context.fillStyle = "#ff8a84";
        context.fillText(label, labelX, labelY);
        nextAlert = {
          closestDistanceM: closestDistance,
          frontDistanceM:
            nearestBySector[0] <= WARNING_DISTANCE_M
              ? nearestBySector[0]
              : undefined,
        };
      }
      context.restore();
    }

    setProximityAlert((current) => {
      if (
        current?.closestDistanceM === nextAlert?.closestDistanceM &&
        current?.frontDistanceM === nextAlert?.frontDistanceM
      )
        return current;
      return nextAlert;
    });

    context.strokeStyle = fresh ? "#f1f5ef" : "rgba(218, 230, 220, 0.38)";
    context.fillStyle = context.strokeStyle;
    context.lineWidth = 2;
    context.lineCap = "round";
    context.beginPath();
    context.arc(centerX, centerY, 4, 0, Math.PI * 2);
    context.fill();
    context.beginPath();
    context.moveTo(centerX, centerY - 4);
    context.lineTo(centerX, centerY - 17);
    context.moveTo(centerX, centerY - 17);
    context.lineTo(centerX - 5, centerY - 11);
    context.moveTo(centerX, centerY - 17);
    context.lineTo(centerX + 5, centerY - 11);
    context.stroke();
  }, [frame, fresh, sizeRevision, visibleRange]);

  return (
    <section className="camera-panel lidar-panel" aria-label={tr("LiDAR scan")}>
      <div
        {...dragHandleProps}
        className={`panel-title ${dragHandleProps?.className ?? ""}`}
      >
        <h3>
          <Radar size={14} />
          {tr("LiDAR feed")}
        </h3>
        <span className="overlay-title-actions">
          {dragHandleProps && (
            <GripVertical className="overlay-grip" size={14} />
          )}
          <Badge tone={fresh ? "green" : "muted"}>
            {tr(fresh ? "LIVE" : "No data")}
          </Badge>
        </span>
      </div>
      <div className="lidar-toolbar">
        <span className="lidar-stats">
          <span>
            {fresh
              ? `${pointCount} ${tr("pts")} · ${(ageMs / 1000).toFixed(1)} s`
              : tr("No LiDAR data")}
          </span>
          <span className="lidar-heading">
            {tr("HDG")} {headingLabel}
          </span>
        </span>
        <div>
          <button
            type="button"
            aria-label={tr("LiDAR zoom in")}
            disabled={rangeIndex === 0}
            onClick={() => setRangeIndex((value) => Math.max(0, value - 1))}
          >
            +
          </button>
          <button
            type="button"
            aria-label={tr("LiDAR zoom out")}
            disabled={rangeIndex === ranges.length - 1}
            onClick={() =>
              setRangeIndex((value) => Math.min(ranges.length - 1, value + 1))
            }
          >
            −
          </button>
        </div>
      </div>
      <div
        className="lidar-proximity-legend"
        title={tr(
          "Web-side LiDAR proximity view; not the robot avoidance system",
        )}
      >
        <span>
          <i className="clear" /> {tr("Clear")}
        </span>
        <span>
          <i className="alert" /> &lt; {WARNING_DISTANCE_M.toFixed(1)} m
        </span>
      </div>
      <div className="empty-stage">
        <canvas
          ref={canvas}
          className="lidar-canvas"
          role="img"
          aria-label={
            fresh && proximityAlert
              ? `${tr("LiDAR proximity alert")}: ${proximityAlert.closestDistanceM.toFixed(1)} m`
              : tr(fresh ? "LiDAR proximity clear" : "No LiDAR proximity data")
          }
          data-proximity-state={
            !fresh ? "stale" : proximityAlert ? "alert" : "clear"
          }
          data-nearest-front={
            fresh && proximityAlert?.frontDistanceM !== undefined
              ? proximityAlert.frontDistanceM.toFixed(1)
              : undefined
          }
        />
        {!fresh && (
          <div className="empty-overlay" role="status">
            {offline
              ? tr("Robot offline")
              : frame
                ? `${tr("No LiDAR data")}: ${tr("last scan")} ${Math.round(ageMs / 1000)} s`
                : tr("Waiting for the first scan")}
          </div>
        )}
      </div>
    </section>
  );
}
