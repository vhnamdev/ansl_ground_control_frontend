"use client";

// Live summary and the shared backend panel; STOP and diagnostics remain available offline.
import { useEffect, useState } from "react";
import {
  Rocket,
  Car,
  Ship,
  Bot,
  Activity,
  Battery,
  Satellite,
  Shield,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui";
import { BackendTelemetryPanel } from "@/components/backend/panels";
import type { Robot } from "@/lib/fleet";
import { useBackend } from "@/lib/backend/store";
import { LandedState } from "@/gen/orgcs/urp/v1/state_pb";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { DataQuality, Availability } from "@/gen/orgcs/urp/v1/common_pb";

import { hasKnownQuality } from "@/lib/telemetry-values";
import { useI18n } from "@/lib/i18n";
import {
  snapshotAgeMs,
  effectiveFreshness,
} from "@/lib/backend/telemetry-freshness";

const number = (value: number | undefined, digits: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(digits)
    : "—";

const healthValue = (
  value: number | undefined,
  digits: number,
  unit: string,
  fallback: string,
) =>
  typeof value === "number" && Number.isFinite(value)
    ? `${value.toFixed(digits)}${unit}`
    : fallback;

const formatUptime = (seconds: bigint, fallback: string) => {
  const totalMinutes = Number(seconds / 60n);
  if (!Number.isSafeInteger(totalMinutes) || totalMinutes < 0) return fallback;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
};

export function FlyDriveDashboard({
  robot,
  healthOnly = false,
}: {
  robot: Robot;
  healthOnly?: boolean;
}) {
  const tr = useI18n();
  const snapshot = useBackend((s) => s.snapshots[robot.id]);
  const health = useBackend((s) => s.health[robot.id]?.health);
  const linked = useBackend((s) => s.connected.telemetry);
  const arrivedAt = useBackend((s) => s.arrivals[robot.id]);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(timer);
  }, []);

  const state = snapshot?.state;
  const known = hasKnownQuality(state?.quality);
  const age = snapshotAgeMs(snapshot?.ageMs, arrivedAt, now);
  const freshness = effectiveFreshness(snapshot?.freshness, age, !!linked);
  const fresh = freshness === Freshness.FRESH;
  const validPosition =
    known &&
    !!state?.positionValid &&
    !!state.position &&
    Number.isFinite(state.position.latitudeDeg) &&
    Number.isFinite(state.position.longitudeDeg) &&
    Math.abs(state.position.latitudeDeg) <= 90 &&
    Math.abs(state.position.longitudeDeg) <= 180;
  const quality = state ? DataQuality[state.quality] : "UNAVAILABLE";

  // RobotState.vehicle là oneof: .case trả về string ("ugv"/"usv"/"uav"), .value là object cụ thể
  const vehicleTelemetry =
    known && state?.vehicle.case
      ? state.vehicle.case === "uav"
        ? [
            ["Altitude", state.vehicle.value.altitudeRelHomeM, "m"],
            ["Climb rate", state.vehicle.value.climbRateMps, "m/s"],
            ["Landed state", LandedState[state.vehicle.value.landedState], ""],
          ]
        : state.vehicle.case === "ugv"
          ? [
              ["Left wheel", state.vehicle.value.leftWheelMps, "m/s"],
              ["Right wheel", state.vehicle.value.rightWheelMps, "m/s"],
            ]
          : state.vehicle.case === "usv"
            ? [
                ["Surge", state.vehicle.value.surgeMps, "m/s"],
                ["Sway", state.vehicle.value.swayMps, "m/s"],
                ["Yaw rate", state.vehicle.value.yawRateRadps, "rad/s"],
                [
                  "Clearance",
                  state.vehicle.value.clearanceAvailability === 1
                    ? state.vehicle.value.clearanceM
                    : undefined,
                  "m",
                ],
              ]
            : []
      : [];

  const batteryAvailable =
    known && state?.battery?.availability === Availability.AVAILABLE;
  const heartbeat = health?.sensors.find(
    (sensor) => sensor.sensorId === "autopilot_heartbeat",
  );

  return (
    <div className={`fly-drive-dashboard ${fresh ? "" : "data-stale"}`}>
      {/* Header: Robot info, Connection, Mode, Armed */}
      <div className="dashboard-header">
        <div className="header-left">
          <div className="vehicle-info">
            <span className="vehicle-icon large" style={{ color: robot.color }}>
              {robot.type === "UAV" && <Rocket size={24} />}
              {robot.type === "UGV" && <Car size={24} />}
              {robot.type === "USV" && <Ship size={24} />}
              {robot.type === "QUADRUPED" && <Bot size={24} />}
            </span>
            <div>
              <strong>{robot.name}</strong>
              <span className="mono">
                {robot.id} · {robot.type}
              </span>
            </div>
          </div>
          {(robot.simulated || state?.quality === DataQuality.SIMULATED) && (
            <Badge tone="amber">{tr("SIMULATOR")}</Badge>
          )}
        </div>

        <div className="header-right">
          <div className="connection-status">
            <Badge tone={linked ? (fresh ? "green" : "amber") : "gray"}>
              {tr(Freshness[freshness])}
              {!linked ? ` · ${tr("DISCONNECTED")}` : ""}
            </Badge>
            <span className="mono">
              {age === undefined ? "—" : `${age} ms`}
            </span>
            <Badge tone={quality}>{tr(quality)}</Badge>
          </div>

          <div className="mode-status">
            <Shield size={16} />
            <span>{state?.mode?.mode || tr("Unknown")}</span>
            {state?.mode?.armed && <Badge tone="amber">{tr("ARMED")}</Badge>}
          </div>
        </div>
      </div>

      {/* Main Dashboard Grid */}
      <div className="dashboard-grid">
        {/* Left Column: Compass, Attitude, Speed */}
        <div className="dashboard-left">
          {/* Compass / Heading */}
          <div className="telemetry-card compass-card">
            <div className="card-header">
              <Activity size={16} />
              <span>{tr("Heading")}</span>
            </div>
            <div className="compass-display">
              {known && Number.isFinite(state?.headingDeg) ? (
                <div className="compass-value">
                  <span className="value">{number(state?.headingDeg, 1)}</span>
                  <span className="unit">°</span>
                </div>
              ) : (
                <span className="unavailable">{tr("N/A")}</span>
              )}
            </div>
            {fresh &&
              known &&
              state?.headingDeg !== undefined &&
              !Number.isNaN(state.headingDeg) && (
                <Badge tone="green">{tr("LIVE")}</Badge>
              )}
          </div>

          {/* Attitude Indicator */}
          <div className="telemetry-card attitude-card">
            <div className="card-header">
              <Zap size={16} />
              <span>{tr("Attitude (Euler)")}</span>
            </div>
            <div className="attitude-display">
              {known &&
              state?.attitudeEulerDeg &&
              [
                state.attitudeEulerDeg.x,
                state.attitudeEulerDeg.y,
                state.attitudeEulerDeg.z,
              ].every(Number.isFinite) ? (
                <div className="attitude-values">
                  <div className="attitude-item">
                    <span className="label">{tr("Roll")}</span>
                    <span className="value">
                      {number(state.attitudeEulerDeg.x, 1)}°
                    </span>
                  </div>
                  <div className="attitude-item">
                    <span className="label">{tr("Pitch")}</span>
                    <span className="value">
                      {number(state.attitudeEulerDeg.y, 1)}°
                    </span>
                  </div>
                  <div className="attitude-item">
                    <span className="label">{tr("Yaw")}</span>
                    <span className="value">
                      {number(state.attitudeEulerDeg.z, 1)}°
                    </span>
                  </div>
                </div>
              ) : (
                <span className="unavailable">{tr("N/A")}</span>
              )}
            </div>
          </div>

          {/* Ground Speed */}
          <div className="telemetry-card speed-card">
            <div className="card-header">
              <Activity size={16} />
              <span>{tr("Ground Speed")}</span>
            </div>
            <div className="speed-display">
              {known && Number.isFinite(state?.groundSpeedMps) ? (
                <div className="speed-value">
                  <span className="value">
                    {number(state?.groundSpeedMps, 2)}
                  </span>
                  <span className="unit">{tr("m/s")}</span>
                </div>
              ) : (
                <span className="unavailable">{tr("N/A")}</span>
              )}
            </div>
            {fresh &&
              known &&
              state?.groundSpeedMps !== undefined &&
              !Number.isNaN(state.groundSpeedMps) && (
                <Badge tone="green">{tr("LIVE")}</Badge>
              )}
          </div>
        </div>

        {/* Right Column: Battery, GPS, Health */}
        <div className="dashboard-right">
          {/* Battery Monitoring */}
          <div className="telemetry-card battery-card">
            <div className="card-header">
              <Battery size={16} />
              <span>{tr("Battery")}</span>
            </div>
            <div className="battery-display">
              {batteryAvailable &&
              state?.battery &&
              Number.isFinite(state.battery.percent) &&
              state.battery.percent >= 0 &&
              state.battery.percent <= 100 ? (
                <div className="battery-value">
                  <span className="value">
                    {number(state.battery.percent, 1)}
                  </span>
                  <span className="unit">%</span>
                </div>
              ) : (
                <span className="unavailable">{tr("N/A")}</span>
              )}
              {[
                ["Voltage", state?.battery?.voltageV, 2, " V"],
                ["Current", state?.battery?.currentA, 2, " A"],
                ["Time remaining", state?.battery?.remainingS, 0, " s"],
              ].map(([label, value, digits, unit]) => (
                <div className="battery-subvalue" key={String(label)}>
                  <span className="label">{tr(String(label))}</span>
                  <span className="value">
                    {batteryAvailable && typeof value === "number"
                      ? `${number(value, Number(digits))}${unit}`
                      : tr("N/A")}
                  </span>
                </div>
              ))}
              {!batteryAvailable && (
                <small className="battery-hint muted">
                  {tr("Autopilot reports no battery data")}
                </small>
              )}
            </div>
          </div>

          {/* GPS Status */}
          <div className="telemetry-card gps-card">
            <div className="card-header">
              <Satellite size={16} />
              <span>{tr("GNSS Position")}</span>
            </div>
            <div className="gps-display">
              <div className="gps-validity">
                <Badge tone={validPosition && fresh ? "green" : "amber"}>
                  {validPosition ? tr("Valid") : tr("Invalid position")}
                </Badge>
              </div>
              {validPosition ? (
                <div className="gps-coordinates">
                  <div className="coord-item">
                    <span className="label">{tr("Lat")}</span>
                    <span className="value">
                      {number(state.position?.latitudeDeg, 6)}
                    </span>
                  </div>
                  <div className="coord-item">
                    <span className="label">{tr("Lon")}</span>
                    <span className="value">
                      {number(state.position?.longitudeDeg, 6)}
                    </span>
                  </div>
                  {state.position?.horizontalAccuracyM !== undefined && (
                    <div className="coord-item">
                      <span className="label">{tr("Accuracy")}</span>
                      <span className="value">
                        {number(state.position.horizontalAccuracyM, 2)} m
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <span className="unavailable">{tr("No fix")}</span>
              )}
            </div>
          </div>

          {/* Vehicle Health */}
          <div className="telemetry-card health-card">
            <div className="card-header">
              <Shield size={16} />
              <span>{tr("Vehicle Health")}</span>
            </div>
            <div className="health-display">
              {health ? (
                <>
                  <div className="health-item">
                    <span className="label">{tr("CPU")}</span>
                    <span className="value">
                      {typeof health.cpuPercent === "number" &&
                      Number.isFinite(health.cpuPercent)
                        ? `${number(health.cpuPercent, 1)}%`
                        : tr("N/A")}
                    </span>
                  </div>
                  <div className="health-item">
                    <span className="label">{tr("Temperature")}</span>
                    <span className="value">
                      {healthValue(health.temperatureC, 1, " °C", tr("N/A"))}
                    </span>
                  </div>
                  <div className="health-item">
                    <span className="label">{tr("Uptime")}</span>
                    <span className="value">
                      {formatUptime(health.uptimeS, tr("N/A"))}
                    </span>
                  </div>
                  <div className="health-item">
                    <span className="label">{tr("Autopilot heartbeat")}</span>
                    <span className="value">
                      {heartbeat ? (
                        <>
                          <Badge
                            tone={
                              heartbeat.availability === Availability.AVAILABLE
                                ? "green"
                                : "amber"
                            }
                          >
                            {tr(
                              heartbeat.availability === Availability.AVAILABLE
                                ? "OK"
                                : "LOST",
                            )}
                          </Badge>{" "}
                          {heartbeat.lastUpdateAgeMs >= 0n
                            ? `${heartbeat.lastUpdateAgeMs} ms`
                            : tr("N/A")}{" "}
                          ·{" "}
                          {heartbeat.rateHz > 0
                            ? `${heartbeat.rateHz.toFixed(1)} Hz`
                            : tr("N/A")}
                        </>
                      ) : (
                        tr("N/A")
                      )}
                    </span>
                  </div>
                  <div className="health-item">
                    <span className="label">{tr("Memory")}</span>
                    <span className="value">
                      {typeof health.memoryPercent === "number" &&
                      Number.isFinite(health.memoryPercent)
                        ? `${number(health.memoryPercent, 1)}%`
                        : tr("N/A")}
                    </span>
                  </div>
                  {health.link ? (
                    <>
                      <div className="health-item">
                        <span className="label">{tr("RTT")}</span>
                        <span className="value">
                          {typeof health.link.rttMs === "number" &&
                          Number.isFinite(health.link.rttMs)
                            ? `${number(health.link.rttMs, 1)} ms`
                            : tr("N/A")}
                        </span>
                      </div>
                      <div className="health-item">
                        <span className="label">{tr("Packet Loss")}</span>
                        <span className="value">
                          {typeof health.link.packetLossPercent === "number" &&
                          Number.isFinite(health.link.packetLossPercent)
                            ? `${number(health.link.packetLossPercent, 2)}%`
                            : tr("N/A")}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="health-item">
                      <span className="label">{tr("Link")}</span>
                      <span className="value">{tr("N/A")}</span>
                    </div>
                  )}
                  {health.adapters && health.adapters.length > 0 && (
                    <div className="adapters-status">
                      <span className="label">{tr("Adapters")}</span>
                      {health.adapters.map((adapter) => (
                        <span key={adapter.name} className="mono">
                          <Badge tone={adapter.healthy ? "green" : "amber"}>
                            {adapter.name} ·{" "}
                            {tr(adapter.healthy ? "Healthy" : "Unhealthy")}
                          </Badge>{" "}
                          {adapter.message}
                        </span>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <span className="unavailable">{tr("No health data")}</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Section: Telemetry Freshness and Controls */}
      <div className="dashboard-footer">
        <div className="freshness-section">
          <h4>{tr("Telemetry Freshness")}</h4>
          <div className="freshness-indicator">
            <Badge tone={fresh ? "green" : "amber"}>
              {tr(Freshness[freshness])}
            </Badge>
            <span className="mono">
              {age === undefined ? "—" : `${age} ms old`}
            </span>
          </div>
        </div>

        {/* BackendTelemetryPanel - chứa đầy đủ backend integration */}
        <div className="backend-panel-container">
          <BackendTelemetryPanel robot={robot} detailsOnly={healthOnly} />
        </div>
      </div>

      {/* Vehicle-specific telemetry rows */}
      {vehicleTelemetry.length > 0 && linked && (
        <div className="vehicle-telemetry">
          <h4>{tr("Vehicle-Specific Telemetry")}</h4>
          <div className="vehicle-telemetry-grid">
            {vehicleTelemetry.map(([label, value, unit]) => (
              <div key={label} className="vehicle-telemetry-item">
                <span className="label">{tr(String(label))}</span>
                <span className="value">
                  {typeof value === "number"
                    ? number(value, 2)
                    : (value ?? tr("N/A"))}
                </span>
                {unit && value !== undefined && (
                  <span className="unit">{unit}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
