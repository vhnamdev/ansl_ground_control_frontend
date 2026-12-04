"use client";
// Telemetry panel of the offline demo mode.
import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import {
  Activity,
  Battery,
  ArrowUpRight,
  ChevronDown,
  ShieldCheck,
  LockKeyhole,
  Satellite,
  Signal,
  Navigation,
  MoveUpRight,
  Cpu,
  Gauge,
  Compass,
  CheckCircle2,
  Plug,
} from "lucide-react";
import type { Robot } from "@/lib/fleet";
import { useGcs } from "@/lib/store";
import { VehicleIcon, Badge, Sparkline, Modal } from "./ui";
import { CameraPanel } from "./camera-panel";
export function TelemetryPanel({
  robot,
  notify,
}: {
  robot: Robot;
  notify: (s: string) => void;
}) {
  const tr = useI18n();
  const [tab, setTab] = useState("Telemetry");
  const [control, setControl] = useState(false);
  const [holding, setHolding] = useState(false);
  const tick = useGcs((s) => s.tick);
  const simulation = useGcs((s) => s.simulation);
  const addEvent = useGcs((s) => s.addEvent);
  const live = robot.status === "online";
  const fresh = live && simulation;
  const speed =
    live && robot.speed !== undefined
      ? holding
        ? 0
        : robot.speed + (robot.speed > 0 ? Math.sin(tick * 0.4) * 0.08 : 0)
      : null;
  const heading = robot.heading + (live ? Math.sin(tick * 0.12) * 2 : 0);
  return (
    <aside className="telemetry-panel">
      <div className="selected-robot">
        <span className="vehicle-icon large" style={{ color: robot.color }}>
          <VehicleIcon type={robot.type} size={24} />
        </span>
        <div>
          <h2>
            {robot.name}
            <Badge>{robot.type}</Badge>
          </h2>
          <span className="mono">
            {robot.id} <span className="muted">/ {robot.adapter}</span>
          </span>
        </div>
        <ChevronDown size={14} />
      </div>
      <button
        className="button connection-shortcut"
        onClick={() => useGcs.getState().openRobotDialog(robot.id)}
      >
        <Plug size={13} />
        {tr("Connection settings")}
      </button>
      <div className="robot-state-line">
        <Badge tone={live ? "green" : "amber"}>
          <span className={`dot ${live ? "green" : "amber"}`} />
          {live ? tr("CONNECTED") : tr(robot.status.toUpperCase())}
        </Badge>
        <Badge>{holding ? tr("HOLD") : robot.mode}</Badge>
        <span className="state-freshness">
          {fresh
            ? tr("Updated just now")
            : live
              ? tr("Simulation paused")
              : robot.lastSeen}
        </span>
      </div>
      <div className="panel-tabs">
        {["Telemetry", "Diagnostics"].map((t) => (
          <button
            key={t}
            className={tab === t ? "selected" : ""}
            onClick={() => setTab(t)}
          >
            {tr(t)}
          </button>
        ))}
        <Activity size={13} />
      </div>
      {tab === "Telemetry" ? (
        <>
          <div className="telemetry-grid">
            <div>
              <span>
                <Gauge size={12} />
                {tr("Ground speed")}
              </span>
              <strong>
                {speed === null ? "—" : speed.toFixed(2)}
                <small>{tr("m/s")}</small>
              </strong>
              <Sparkline seed={tick * 0.1} />
            </div>
            <div>
              <span>
                <Compass size={12} />
                {tr("Heading")}
              </span>
              <strong>
                {live ? heading.toFixed(1) : "—"}
                <small>{tr("deg")}</small>
              </strong>
              <div className="heading-track">
                <span>{tr("N")}</span>
                <i style={{ left: `${(heading / 360) * 100}%` }} />
                <span>{tr("E")}</span>
                <span>{tr("S")}</span>
                <span>{tr("W")}</span>
              </div>
            </div>
            <div>
              <span>
                <Battery size={12} />
                {tr("Battery")}
              </span>
              <strong>
                {live || robot.status === "stale" ? robot.battery : "—"}
                <small>%</small>
              </strong>
              <div className={`battery-bar ${robot.battery < 30 ? "low" : ""}`}>
                <i style={{ width: `${robot.battery}%` }} />
              </div>
            </div>
            <div>
              <span>
                <Signal size={12} />
                {tr("Signal quality")}
              </span>
              <strong>
                {live ? "98" : robot.status === "stale" ? "32" : "—"}
                <small>%</small>
              </strong>
              <div className="signal-bars">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => (
                  <i
                    key={n}
                    style={{
                      height: 5 + n * 1.2,
                      opacity: !live && n > 4 ? 0.15 : 1,
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
          <div className="position-card">
            <div>
              <span>
                <Satellite size={13} />
                {tr("GNSS position")}
              </span>
              <Badge tone={fresh ? "green" : "muted"}>
                {fresh
                  ? tr("RTK FIX")
                  : live
                    ? tr("PAUSED")
                    : tr("UNAVAILABLE")}
              </Badge>
            </div>
            <p className="mono">
              {live ? tr(`${robot.position[1].toFixed(6)}° N`) : "—"}
              <span>
                {live ? tr(`${robot.position[0].toFixed(6)}° E`) : "—"}
              </span>
            </p>
            <footer>
              <span>{live ? tr("18 satellites") : tr("No current fix")}</span>
              <span>
                {tr("HDOP")}
                {live ? "0.7" : "—"}
              </span>
            </footer>
          </div>
          {robot.type === "UAV" && (
            <div className="inline-notice">
              <Navigation size={14} />
              {tr("Altitude:")}
              {live ? tr("24.6 m") : tr("unavailable · stale telemetry")}
            </div>
          )}
          {robot.type === "USV" && (
            <div className="inline-notice">
              <MoveUpRight size={14} />
              {tr("Surge")}
              {live ? "0.86" : "—"}
              {tr("m/s · Sway")}
              {live ? "0.02" : "—"}
              {tr("m/s")}
            </div>
          )}
        </>
      ) : (
        <div className="diagnostics">
          <div className="diagnostic-health">
            <ShieldCheck size={24} />
            <div>
              <strong>
                {live
                  ? tr("Adapters healthy")
                  : tr("Connection needs attention")}
              </strong>
              <span>{robot.adapter}</span>
            </div>
          </div>
          {[
            ["CPU usage", live ? "24%" : "—"],
            ["Memory", live ? "1.8 / 8 GB" : "—"],
            ["Round-trip time", live ? "24 ms" : "—"],
            ["Telemetry rate", fresh ? "10 Hz" : "0 Hz"],
            ["Packet loss", live ? "0.2%" : "—"],
            ["Heartbeat", fresh ? "< 1s" : robot.lastSeen],
            ["Firmware", "Simulator v0.1"],
            ["Safety supervisor", live ? "Active" : "Unknown"],
          ].map(([k, v]) => (
            <div className="detail-row" key={k}>
              <span>{tr(k)}</span>
              <b className="mono">{tr(v)}</b>
            </div>
          ))}
          <div className="inline-notice">
            <Cpu size={14} />
            {tr("Simulated diagnostic measurements")}
          </div>
        </div>
      )}
      <CameraPanel key={robot.id} robot={robot} />
      <div className="control-panel">
        <div className="panel-title">
          <h3>
            <ShieldCheck size={14} />
            {tr("Control authority")}
          </h3>
          <LockKeyhole size={12} />
        </div>
        <div className="control-info">
          <span className="avatar tiny">{tr("HN")}</span>
          <div>
            <strong>{tr("Observer mode")}</strong>
            <span>{tr("Hardware controls are not connected")}</span>
          </div>
          <Badge>{tr("MOCK")}</Badge>
        </div>
        <button
          className="button control-button"
          disabled={!fresh}
          onClick={() => setControl(true)}
        >
          {tr("Open simulator controls")}
          <ArrowUpRight size={14} />
        </button>
        <p>
          <ShieldCheck size={11} />
          {tr("Local safety supervisor retains authority")}
        </p>
      </div>
      {control && (
        <Modal
          title={tr("Simulator controls")}
          onClose={() => setControl(false)}
        >
          <div className="modal-notice">
            <ShieldCheck />
            <div>
              <strong>
                {robot.name}
                {tr("· mock environment")}
              </strong>
              <p>
                {tr(
                  "These actions update the preview and local event log. No commands are sent to a robot.",
                )}
              </p>
            </div>
          </div>
          <div className="detail-row">
            <span>{tr("Connection")}</span>
            <Badge tone="green">{tr("Simulator only")}</Badge>
          </div>
          <div className="detail-row">
            <span>{tr("Operator lease")}</span>
            <span>{tr("Not connected")}</span>
          </div>
          <button
            className="button primary full"
            disabled={!fresh}
            onClick={() => {
              setHolding(!holding);
              addEvent(
                `Simulated ${holding ? "resume" : "HOLD"} acknowledged`,
                robot.name,
                "success",
              );
              notify(
                `${robot.name}: simulated ${holding ? "resume" : "HOLD"} acknowledged`,
              );
              setControl(false);
            }}
          >
            <CheckCircle2 size={15} />
            {tr(
              holding ? "Confirm simulated resume" : "Confirm simulated HOLD",
            )}
          </button>
          <p className="small muted">
            {tr(
              "Real teleoperation requires backend authorization, an active lease, dead-man input, and edge safety checks.",
            )}
          </p>
        </Modal>
      )}
    </aside>
  );
}
