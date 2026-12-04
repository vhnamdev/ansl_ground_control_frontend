"use client";

import { useBackend } from "@/lib/backend/store";
import { capabilityProblems } from "@/lib/robot-contract";
import { useI18n } from "@/lib/i18n";
import {
  CommandKind,
  TelemetryKind,
  SensorKind,
  MissionItemKind,
} from "@/gen/orgcs/urp/v1/identity_pb";
import { Frame, VehicleType } from "@/gen/orgcs/urp/v1/common_pb";
import { Badge } from "../ui";

export function RobotCapabilities({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const robot = useBackend((s) => s.registry[robotId]);
  const c = robot?.capabilities;
  const identity = robot?.identity;
  const issues = capabilityProblems(c);
  const state = !c
    ? "Capabilities not announced"
    : issues.length
      ? "Invalid capability contract"
      : !c.controls.length && !c.missions?.supported
        ? "Observation only"
        : "Capabilities announced";
  const enumName = (values: Record<number, string>, value: number) =>
    values[value] ?? `${tr("Unknown")} (${value})`;
  const row = (label: string, value: string) => (
    <div className="detail-row" key={label}>
      <span>{tr(label)}</span>
      <b>{value || "—"}</b>
    </div>
  );
  return (
    <section
      className="robot-capabilities"
      aria-label={tr("Robot capabilities")}
    >
      <h3>{tr("Robot capabilities")}</h3>
      <Badge tone={issues.length ? "amber" : "muted"}>{tr(state)}</Badge>
      {identity?.simulated && <Badge tone="amber">SIM</Badge>}
      <p className="small muted">
        {tr(
          "Capabilities describe support. Permissions and live safety checks still apply.",
        )}
      </p>
      {row("Vehicle type", enumName(VehicleType, robot?.vehicleType ?? 0))}
      {row("Model", identity?.model || robot?.model || "")}
      {row("Adapter", identity?.adapterName ?? "")}
      {row("Adapter version", identity?.adapterVersion ?? "")}
      {row("Firmware", identity?.firmwareVersion ?? "")}
      {row("Agent version", identity?.agentVersion ?? "")}
      {row(
        "Protocol range",
        identity?.minProtocol && identity.maxProtocol
          ? `${identity.minProtocol} – ${identity.maxProtocol}`
          : "",
      )}
      {row(
        "Announced at",
        robot?.lastAnnounceAt
          ? new Date(Number(robot.lastAnnounceAt.seconds) * 1000).toISOString()
          : "",
      )}
      {issues.map((issue) => (
        <p className="form-error" key={issue}>
          {tr(issue)}
        </p>
      ))}
      {c && (
        <>
          <h4>{tr("Commands")}</h4>
          {!c.controls.length && (
            <p className="small muted">{tr("No commands declared")}</p>
          )}
          {c.controls.map((control, index) => (
            <div className="capability-entry" key={`${control.kind}-${index}`}>
              <strong className="mono">
                {enumName(CommandKind, control.kind)}
              </strong>
              <div className="small muted">
                {tr("Allowed modes")}:{" "}
                {control.allowedModes.join(", ") || tr("Any mode")}
              </div>
              {control.kind === CommandKind.VELOCITY_SETPOINT && (
                <>
                  <div className="small">
                    {tr("Frame")}: {enumName(Frame, control.frame)} ·{" "}
                    {tr("Watchdog")}: {control.setpointTimeoutMs} ms
                  </div>
                  <div className="small mono">
                    X {control.limits?.maxLinearXMps ?? "—"} / Y{" "}
                    {control.limits?.maxLinearYMps ?? "—"} / Z{" "}
                    {control.limits?.maxLinearZMps ?? "—"} m/s · {tr("Yaw")}{" "}
                    {control.limits?.maxAngularZRadps ?? "—"} rad/s
                  </div>
                  {control.limits?.forwardOnly && (
                    <p className="small">{tr("Forward only")}</p>
                  )}
                  {!!control.limits?.minTurnRadiusM && (
                    <p className="small">
                      {tr("Minimum turn radius")}:{" "}
                      {control.limits.minTurnRadiusM} m
                    </p>
                  )}
                </>
              )}
            </div>
          ))}
          <h4>{tr("Missions")}</h4>
          <p className="small">
            {tr(c.missions?.supported ? "Supported" : "Not declared")}
            {c.missions?.supported &&
              ` · ${tr("Maximum items")}: ${c.missions.maxItems || tr("Server default")} · ${tr("Geofence")}: ${tr(c.missions.geofence ? "Supported" : "Not declared")}`}
          </p>
          <p className="small mono">
            {c.missions?.itemKinds
              .map((k) => enumName(MissionItemKind, k))
              .join(", ")}
          </p>
          <h4>{tr("Telemetry")}</h4>
          {!c.telemetry.length && (
            <p className="small muted">{tr("Not declared")}</p>
          )}
          {c.telemetry.map((t, i) => (
            <p className="small mono" key={`${t.kind}-${i}`}>
              {enumName(TelemetryKind, t.kind)} ·{" "}
              {t.nominalRateHz > 0
                ? `${t.nominalRateHz} Hz`
                : tr("Rate not declared")}
            </p>
          ))}
          <h4>{tr("Sensors")}</h4>
          {!c.sensors.length && (
            <p className="small muted">{tr("Not declared")}</p>
          )}
          {c.sensors.map((s, i) => (
            <p className="small mono" key={`${s.sensorId}-${i}`}>
              {s.sensorId} · {enumName(SensorKind, s.kind)} · {s.frameId || "—"}{" "}
              ·{" "}
              {s.nominalRateHz > 0
                ? `${s.nominalRateHz} Hz`
                : tr("Rate not declared")}
            </p>
          ))}
          <h4>{tr("Cameras")}</h4>
          {!c.cameras.length && (
            <p className="small muted">{tr("Not declared")}</p>
          )}
          {c.cameras.map((camera, i) => (
            <p className="small mono" key={`${camera.cameraId}-${i}`}>
              {camera.name || camera.cameraId} · {camera.width || "—"}×
              {camera.height || "—"} · {camera.fps || "—"} fps ·{" "}
              {camera.codec || "—"}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
