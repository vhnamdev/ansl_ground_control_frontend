"use client";
// Overview, robot registry, alerts and settings pages.
import { useFleet, usePermission, useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import { PreferenceFields } from "./preferences";
import {
  ArrowUpRight,
  Search,
  Download,
  ShieldCheck,
  Server,
  Radio,
  Activity,
  CheckCheck,
  AlertTriangle,
  Check,
  Save,
  SlidersHorizontal,
  Box,
  Wifi,
  Globe,
  Database,
  Plus,
  Plug,
} from "lucide-react";

import { useGcs } from "@/lib/store";
import {
  Badge,
  VehicleIcon,
  RobotStatus,
  BatteryIndicator,
  Sparkline,
  EventIcon,
  downloadJson,
} from "./ui";
export function Overview() {
  const tr = useI18n();
  const robots = useFleet();
  const selectRobot = useGcs((s) => s.selectRobot);
  const setSection = useGcs((s) => s.setSection);
  const events = useGcs((s) => s.events);
  return (
    <div className="workspace-view overview-view">
      <div className="overview-banner">
        <div>
          <Badge tone="green">
            <span className="dot green" />
            {tr("YOUR OPERATIONS, CONNECTED")}
          </Badge>
          <h2>
            {tr("A clear view.")}
            <br />
            {tr("From ground to sky.")}
          </h2>
          <p>
            {tr("Your fleet, missions, and live intelligence.")}
            <br />
            {tr("Together in one control center.")}
          </p>
          <button
            className="button primary"
            onClick={() => setSection("operations")}
          >
            {tr("Open live operations")}
            <ArrowUpRight size={15} />
          </button>
        </div>
        <div className="radar-art">
          <div />
          <div />
          <div />
          <span className="radar-cross" />
          <i className="radar-dot one" />
          <i className="radar-dot two" />
          <i className="radar-dot three" />
          <span className="radar-center">
            <Radio size={28} />
          </span>
        </div>
      </div>
      <div className="section-heading">
        <h2>
          {tr("Fleet at a glance")}
          <span>
            {robots.length}
            {tr("ROBOTS")}
          </span>
        </h2>
        <button className="text-button" onClick={() => setSection("robots")}>
          {tr("View registry")}
          <ArrowUpRight size={14} />
        </button>
      </div>
      <div className="overview-robots">
        {robots.map((r) => (
          <button
            key={r.id}
            onClick={() => {
              selectRobot(r.id);
              setSection("operations");
            }}
          >
            <div>
              <span className="vehicle-icon" style={{ color: r.color }}>
                <VehicleIcon type={r.type} size={23} />
              </span>
              <Badge>{r.type}</Badge>
            </div>
            <h3>
              {r.name}
              <ArrowUpRight size={14} />
            </h3>
            <span className="mono small muted">{r.id}</span>
            <Sparkline seed={r.battery} color={r.color} />
            <footer>
              <RobotStatus robot={r} />
              <BatteryIndicator value={r.battery} known={r.batteryAvailable} />
            </footer>
          </button>
        ))}
      </div>
      <div className="overview-bottom">
        <section className="surface">
          <div className="section-heading">
            <h3>{tr("Recent activity")}</h3>
            <Radio size={15} />
          </div>
          {events.slice(0, 4).map((e) => (
            <div className="overview-event" key={e.id}>
              <EventIcon severity={e.severity} />
              <div>
                <strong>{e.robot}</strong>
                <span>{tr(e.message)}</span>
              </div>
              <time className="mono">{e.time}</time>
            </div>
          ))}
        </section>
        <section className="surface system-health">
          <div className="section-heading">
            <h3>{tr("Workspace health")}</h3>
            <ShieldCheck size={16} />
          </div>
          {[
            ["Fleet simulator", "Running", Box],
            ["Mock telemetry", "Available", Activity],
            ["Local persistence", "Available", Database],
            ["External services", "Not connected", Globe],
          ].map(([label, status, Icon]) => {
            const I = Icon as typeof Box;
            return (
              <div className="detail-row" key={label as string}>
                <span>
                  <I size={14} />
                  {tr(label as string)}
                </span>
                <Badge tone={status === "Not connected" ? "muted" : "green"}>
                  {tr(status as string)}
                </Badge>
              </div>
            );
          })}
          <p>{tr("Development workspace · all values are simulated")}</p>
        </section>
      </div>
    </div>
  );
}
export function RobotRegistry() {
  const tr = useI18n();
  const robots = useFleet();
  const backendMode = useBackend((s) => s.mode) === "backend";
  const canManage = usePermission("robot.create");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All types");
  const select = useGcs((s) => s.selectRobot);
  const setSection = useGcs((s) => s.setSection);
  const filtered = robots.filter(
    (r) =>
      (filter === "All types" || r.type === filter) &&
      `${r.id} ${r.name} ${r.model}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <div className="workspace-view">
      <div className="view-intro">
        <div>
          <h2>{tr("Your robot registry")}</h2>
          <p>
            {tr("A shared home for every platform, adapter, and capability.")}
          </p>
        </div>
        <button
          className="button"
          onClick={() => downloadJson("ansl-fleet.json", robots)}
        >
          <Download size={14} />
          {tr("Export fleet")}
        </button>
        <button
          className="button primary"
          disabled={!canManage}
          onClick={() => useGcs.getState().openRobotDialog()}
        >
          <Plus size={14} />
          {tr("Add robot")}
        </button>
      </div>
      <section className="surface registry">
        <div className="table-toolbar">
          <label className="search">
            <Search size={15} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr("Search name, ID, or model")}
              aria-label={tr("Search registry")}
            />
          </label>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label={tr("Filter robot type")}
          >
            {["All types", "UGV", "USV", "UAV"].map((t) => (
              <option key={t} value={t}>
                {tr(t)}
              </option>
            ))}
          </select>
          <span className="muted small">
            {filtered.length}
            {tr("robots")}
          </span>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{tr("ROBOT")}</th>
                <th>{tr("PLATFORM")}</th>
                <th>{tr("STATUS")}</th>
                <th>{tr("BATTERY")}</th>
                <th>{tr("ADAPTER")}</th>
                <th>{tr("CAPABILITIES")}</th>
                <th>{tr("CONNECTION")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="table-robot">
                      <span className="vehicle-icon" style={{ color: r.color }}>
                        <VehicleIcon type={r.type} />
                      </span>
                      <div>
                        <b>{r.name}</b>
                        <span className="mono">{r.id}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <b>{r.type}</b>
                    <span className="table-sub">{r.model}</span>
                  </td>
                  <td>
                    <RobotStatus robot={r} />
                    {r.enabled === false && (
                      <Badge tone="amber">{tr("QUARANTINED")}</Badge>
                    )}
                    <span className="table-sub">{tr(r.lastSeen)}</span>
                  </td>
                  <td>
                    <BatteryIndicator
                      value={r.battery}
                      known={r.batteryAvailable}
                    />
                  </td>
                  <td>{r.adapter}</td>
                  <td>
                    <div className="capabilities">
                      {(!backendMode || r.positionValid) && (
                        <Badge>{tr("GPS")}</Badge>
                      )}
                      {r.camera && <Badge>{tr("Camera")}</Badge>}
                      {r.mission && <Badge>{tr("Waypoints")}</Badge>}
                    </div>
                  </td>
                  <td>
                    <button
                      className="button connection-entry"
                      aria-label={tr(`Connection ${r.name}`)}
                      onClick={() => useGcs.getState().openRobotDialog(r.id)}
                    >
                      <Plug size={13} />
                      {tr("Connection")}
                    </button>
                  </td>
                  <td>
                    <button
                      className="icon-button"
                      aria-label={tr(`Monitor ${r.name}`)}
                      onClick={() => {
                        select(r.id);
                        setSection("operations");
                      }}
                    >
                      <ArrowUpRight size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length && (
            <div className="empty-state">
              <Search />
              <p>{tr("No matching robots")}</p>
            </div>
          )}
        </div>
        <footer className="table-footer">
          <ShieldCheck size={14} />
          {tr(
            backendMode
              ? "Backend registry · robots are enrolled with scripts/enroll-robot.sh (NATS credential on the robot)."
              : "Mock registry · device enrollment will be connected to your backend.",
          )}
        </footer>
      </section>
    </div>
  );
}
export function AlertsView() {
  const tr = useI18n();
  const [filter, setFilter] = useState("All events");
  const [query, setQuery] = useState("");
  const events = useGcs((s) => s.events);
  const ack = useGcs((s) => s.acknowledged);
  const acknowledge = useGcs((s) => s.acknowledge);
  const warnings = events.filter(
    (e) => e.severity === "warning" && !ack.includes(e.id),
  );
  const visible = events.filter(
    (e) =>
      (filter === "All events" ||
        (filter === "Warnings" && e.severity === "warning") ||
        (filter === "Unacknowledged" &&
          e.severity === "warning" &&
          !ack.includes(e.id))) &&
      `${e.robot} ${e.message}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <div className="workspace-view">
      <div className="view-intro">
        <div>
          <h2>{tr("Stay ahead of every event.")}</h2>
          <p>
            {tr(
              "Fleet alerts, simulator acknowledgements, and your local activity trail.",
            )}
          </p>
        </div>
        <button
          className="button"
          onClick={() => downloadJson("ansl-audit-log.json", events)}
        >
          <Download size={14} />
          {tr("Export log")}
        </button>
      </div>
      <div className="alert-summary">
        <div>
          <AlertTriangle size={20} />
          <strong>{warnings.length}</strong>
          <span>{tr("Needs attention")}</span>
        </div>
        <div>
          <CheckCheck size={20} />
          <strong>{ack.length}</strong>
          <span>{tr("Acknowledged")}</span>
        </div>
        <div>
          <Activity size={20} />
          <strong>{events.length}</strong>
          <span>{tr("Total events")}</span>
        </div>
      </div>
      <section className="surface">
        <div className="table-toolbar">
          <div className="filter-tabs">
            {["All events", "Warnings", "Unacknowledged"].map((f) => (
              <button
                className={filter === f ? "selected" : ""}
                key={f}
                onClick={() => setFilter(f)}
              >
                {tr(f)}
              </button>
            ))}
          </div>
          <label className="search">
            <Search size={14} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={tr("Search events")}
              placeholder={tr("Search events...")}
            />
          </label>
        </div>
        <div className="audit-events">
          {visible.map((e) => (
            <div className="audit-event" key={e.id}>
              <EventIcon severity={e.severity} />
              <div>
                <strong>{tr(e.message)}</strong>
                <span>
                  <b>{e.robot}</b>
                  {tr("· Simulator ·")} <time className="mono">{e.time}</time>
                </span>
              </div>
              <Badge
                tone={
                  e.severity === "warning"
                    ? "amber"
                    : e.severity === "success"
                      ? "green"
                      : "muted"
                }
              >
                {e.severity}
              </Badge>
              {e.severity === "warning" &&
                (ack.includes(e.id) ? (
                  <span className="acknowledged">
                    <Check size={13} />
                    {tr("Acknowledged")}
                  </span>
                ) : (
                  <button className="button" onClick={() => acknowledge(e.id)}>
                    <Check size={13} />
                    {tr("Acknowledge")}
                  </button>
                ))}
            </div>
          ))}
          {!visible.length && (
            <div className="empty-state">
              <ShieldCheck />
              <h3>{tr("All clear")}</h3>
              <p>{tr("No events match the current filter.")}</p>
            </div>
          )}
        </div>
        <footer className="table-footer">
          {tr(
            "Local preview activity · production audit retention is managed by the backend.",
          )}
        </footer>
      </section>
    </div>
  );
}
export function SettingsView({ notify }: { notify: (s: string) => void }) {
  const tr = useI18n();
  const backendMode = useBackend((s) => s.mode) === "backend";
  const backendUrl = useBackend((s) => s.apiUrl);
  const settings = useGcs((s) => s.settings);
  const save = useGcs((s) => s.saveSettings);
  const simulation = useGcs((s) => s.simulation);
  const setSimulation = useGcs((s) => s.setSimulation);
  const [workspace, setWorkspace] = useState(settings.workspace);
  const [refresh, setRefresh] = useState(settings.refresh);
  return (
    <div className="workspace-view settings-view">
      <div className="view-intro">
        <div>
          <h2>{tr("Make this workspace yours.")}</h2>
          <p>
            {tr("Local preferences for your ANSL Ground Control environment.")}
          </p>
        </div>
      </div>
      <form
        className="surface settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          save({ ...settings, workspace: workspace.trim(), refresh });
          notify("Workspace preferences saved.");
        }}
      >
        <PreferenceFields />
        <div className="settings-group">
          <h3>
            <SlidersHorizontal size={17} />
            {tr("Workspace preferences")}
          </h3>
          <p>{tr("Saved in your browser for your next session.")}</p>
          <label className="field-label">
            {tr("WORKSPACE NAME")}
            <input
              required
              maxLength={48}
              minLength={2}
              value={workspace}
              onChange={(e) => setWorkspace(e.target.value)}
            />
          </label>
          <label className="field-label">
            {tr("TELEMETRY REFRESH")}
            <select
              value={refresh}
              onChange={(e) => setRefresh(Number(e.target.value))}
            >
              <option value={1}>{tr("Every 1 second")}</option>
              <option value={2}>{tr("Every 2 seconds")}</option>
              <option value={5}>{tr("Every 5 seconds")}</option>
            </select>
          </label>
          <div className="detail-row">
            <span>{tr("Coordinate reference")}</span>
            <Badge>{tr("WGS84 / EPSG:4326")}</Badge>
          </div>
          <div className="detail-row">
            <span>{tr("Measurement units")}</span>
            <Badge>{tr("Metric · m/s · degrees")}</Badge>
          </div>
        </div>
        <div className="settings-group">
          <h3>
            <Server size={17} />
            {tr("Development environment")}
          </h3>
          <div className="setting-toggle">
            <div>
              <strong>{tr("Fleet simulator")}</strong>
              <p>{tr("Animate mock telemetry and map positions.")}</p>
            </div>
            <button
              type="button"
              role="switch"
              disabled={backendMode}
              aria-label={tr("Enable fleet simulator")}
              aria-checked={simulation}
              className={`toggle ${simulation ? "on" : ""}`}
              onClick={() => setSimulation(!simulation)}
            >
              <span />
            </button>
          </div>
          <div className="environment-details">
            <div>
              <span>{tr("Data source")}</span>
              <b>
                {tr(backendMode ? "ConnectRPC streams" : "Local mock fixtures")}
              </b>
            </div>
            <div>
              <span>{tr("Backend API")}</span>
              <b>{backendMode ? backendUrl : tr("Not connected")}</b>
            </div>
            <div>
              <span>{tr("Media service")}</span>
              <b>
                {tr(
                  backendMode
                    ? "LiveKit · scoped session"
                    : "Synthetic preview",
                )}
              </b>
            </div>
            <div>
              <span>{tr("Hardware control")}</span>
              <b>{tr("Disconnected")}</b>
            </div>
          </div>
          <div className="inline-notice">
            <Wifi size={14} />
            {tr(
              backendMode
                ? "Backend API is authenticated; permissions are enforced by the server."
                : "No external connection is required for this preview.",
            )}
          </div>
        </div>
        <footer>
          <button className="button primary" type="submit">
            <Save size={14} />
            {tr("Save preferences")}
          </button>
        </footer>
      </form>
    </div>
  );
}
