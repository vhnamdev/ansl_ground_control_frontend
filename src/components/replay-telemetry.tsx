"use client";

/**
 * Replay Telemetry Display — Historical telemetry at current playback position.
 * Reads from ReplaySample (HistorySample) fields only.
 * Does NOT read realtime telemetry or modify live store.
 *
 * Displays:
 * - Recorded timestamp
 * - Ground speed (m/s)
 * - Heading (degrees)
 * - Battery percentage
 * - Altitude (m)
 * - Latitude and longitude
 * - GPS validity
 * - Vehicle mode
 * - Armed/disarmed state
 *
 * Shows N/A for missing/invalid data.
 */
import { historyScalar } from "@/lib/telemetry-history";
import { useI18n } from "@/lib/i18n";
import { Badge } from "@/components/ui";
import { Battery, Globe, Compass, Gauge, Plane, Radio } from "lucide-react";
import { DataQuality } from "@/gen/orgcs/urp/v1/common_pb";
import type { ReplaySample } from "@/lib/backend/replay";

const MODE_LABELS: Record<string, string> = {
  MC: "MC",
  OFFBOARD: "OFFBOARD",
  MANUAL: "MANUAL",
  STABILIZE: "STABILIZE",
  AUTO: "AUTO",
  LOITER: "LOITER",
  RTL: "RTL",
  LAND: "LAND",
  TAKEOFF: "TAKEOFF",
};

function formatTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  return date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
}

function formatMode(mode: string): string {
  return MODE_LABELS[mode] ?? mode;
}

function isNumberValid(n: number): boolean {
  return Number.isFinite(n);
}

function isPositionValid(
  positionValid: boolean,
  lat: number,
  lon: number,
): boolean {
  return (
    positionValid === true &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

function formatNumber(n: number | undefined, decimals: number = 2): string {
  if (typeof n !== "number" || !isNumberValid(n)) return "N/A";
  return n.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatPercent(n: number | undefined): string {
  if (typeof n !== "number" || !isNumberValid(n) || n < 0 || n > 100)
    return "N/A";
  return `${n.toFixed(1)}%`;
}

export function ReplayTelemetry({
  currentSample,
}: {
  currentSample: ReplaySample | null;
}) {
  const tr = useI18n();
  const timestamp =
    currentSample && isNumberValid(currentSample.timestamp)
      ? formatTimestamp(currentSample.timestamp)
      : "N/A";

  if (!currentSample) {
    return (
      <div className="panel replay-telemetry-panel">
        <div className="panel-title">
          <h3>{tr("Historical Telemetry — Replay")}</h3>
          <span className="mono muted">{tr("No telemetry data")}</span>
        </div>
        <div className="field-group">
          <div className="telemetry-empty">
            <Radio size={20} className="icon-muted" />
            <span className="mono muted">
              {tr("Select a sample or start playback to view telemetry")}
            </span>
          </div>
        </div>
      </div>
    );
  }

  const { latitudeDeg, longitudeDeg, altitudeM, mode, armed, positionValid } =
    currentSample;

  const simulated =
    currentSample.simulated || currentSample.quality === DataQuality.SIMULATED;
  const quality =
    currentSample.quality === DataQuality.UNSPECIFIED
      ? "Unknown"
      : (DataQuality[currentSample.quality] ?? "Unknown");
  const hasValidPosition = isPositionValid(
    positionValid,
    latitudeDeg,
    longitudeDeg,
  );

  return (
    <div className="panel replay-telemetry-panel">
      <div className="panel-title">
        <h3>{tr("Historical Telemetry — Replay")}</h3>
        <span className="mono muted">{tr("Read-only")}</span>
        {simulated && <Badge tone="amber">{tr("SIM")}</Badge>}
        <Badge tone="muted">{tr(quality)}</Badge>
      </div>

      <div className="field-group">
        <div className="telemetry-grid">
          <div className="telemetry-item">
            <span className="mono muted">{tr("Timestamp")}</span>
            <span className="mono">{timestamp}</span>
          </div>

          {hasValidPosition && (
            <>
              <div className="telemetry-item">
                <Globe size={14} className="icon-muted" />
                <span className="mono muted">{tr("Latitude")}</span>
                <span className="mono">{formatNumber(latitudeDeg, 6)}°</span>
              </div>
              <div className="telemetry-item">
                <Globe size={14} className="icon-muted" />
                <span className="mono muted">{tr("Longitude")}</span>
                <span className="mono">{formatNumber(longitudeDeg, 6)}°</span>
              </div>
            </>
          )}

          {!hasValidPosition && (
            <div className="telemetry-item">
              <Globe size={14} className="icon-muted" />
              <span className="mono muted">{tr("Position")}</span>
              <span className="mono muted">{tr("N/A")}</span>
            </div>
          )}

          <div className="telemetry-item">
            <Gauge size={14} className="icon-muted" />
            <span className="mono muted">{tr("Altitude")}</span>
            <span className="mono">
              {formatNumber(
                hasValidPosition &&
                  currentSample.quality !== DataQuality.UNSPECIFIED &&
                  currentSample.quality !== DataQuality.UNAVAILABLE
                  ? altitudeM
                  : undefined,
              )}{" "}
              m
            </span>
          </div>

          <div className="telemetry-item">
            <Compass size={14} className="icon-muted" />
            <span className="mono muted">{tr("Heading")}</span>
            <span className="mono">
              {formatNumber(historyScalar(currentSample, "headingDeg"))}°
            </span>
          </div>

          <div className="telemetry-item">
            <Gauge size={14} className="icon-muted" />
            <span className="mono muted">{tr("Ground Speed")}</span>
            <span className="mono">
              {formatNumber(historyScalar(currentSample, "groundSpeedMps"))} m/s
            </span>
          </div>

          <div className="telemetry-item">
            <Battery size={14} className="icon-muted" />
            <span className="mono muted">{tr("Battery")}</span>
            <span className="mono">
              {formatPercent(historyScalar(currentSample, "batteryPercent"))}
            </span>
          </div>

          <div className="telemetry-item">
            <Radio size={14} className="icon-muted" />
            <span className="mono muted">{tr("Mode")}</span>
            <span className="mono">{formatMode(mode)}</span>
          </div>

          <div className="telemetry-item">
            <Plane size={14} className="icon-muted" />
            <span className="mono muted">{tr("Armed")}</span>
            <Badge tone={armed ? "green" : "amber"}>
              {tr(armed ? "Yes" : "No")}
            </Badge>
          </div>

          <div className="telemetry-item">
            <Globe size={14} className="icon-muted" />
            <span className="mono muted">{tr("GPS Valid")}</span>
            <Badge tone={hasValidPosition ? "green" : "amber"}>
              {tr(hasValidPosition ? "Valid" : "Invalid")}
            </Badge>
          </div>
        </div>
      </div>
    </div>
  );
}
