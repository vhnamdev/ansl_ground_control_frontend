"use client";
// Fleet column: robot list with status, battery and selection.
import { parseNavSource, navSourceLabel } from "@/lib/nav-source";
import { useBackend, useFleet, usePermission } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import {
  ChevronDown,
  Search,
  SlidersHorizontal,
  RadioTower,
  Plus,
} from "lucide-react";

import { useGcs } from "@/lib/store";
import { Badge, VehicleIcon, BatteryIndicator, RobotStatus } from "./ui";
export function FleetPanel() {
  const tr = useI18n();
  const robots = useFleet();
  const health = useBackend((s) => s.health);
  const canManage = usePermission("robot.create");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const selectedId = useGcs((s) => s.selectedId);
  const selectRobot = useGcs((s) => s.selectRobot);
  const setSection = useGcs((s) => s.setSection);
  const workspace = useGcs((s) => s.settings.workspace);
  const filtered = robots.filter(
    (r) =>
      (filter === "All" ||
        r.type === filter ||
        (filter === "Online" && r.status === "online")) &&
      `${r.name} ${r.id} ${r.type}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <aside className="fleet-panel" data-tour="fleet">
      <div className="workspace-title">
        <div className="workspace-symbol">
          <RadioTower size={18} />
        </div>
        <div>
          <strong>{tr(workspace)}</strong>
          <span>{tr("Local workspace")}</span>
        </div>
        <ChevronDown size={14} />
      </div>
      <div className="fleet-heading">
        <span>{tr("YOUR FLEET")}</span>
        <span className="count">{String(robots.length).padStart(2, "0")}</span>
        <button
          className="icon-button add-robot-shortcut"
          disabled={!canManage}
          aria-label={tr("Add robot")}
          title={tr("Add robot")}
          onClick={() => useGcs.getState().openRobotDialog()}
        >
          <Plus size={15} />
        </button>
        <button
          className="icon-button"
          aria-label={tr("Show robot registry")}
          onClick={() => setSection("robots")}
        >
          <SlidersHorizontal size={14} />
        </button>
      </div>
      <label className="search">
        <Search size={14} />
        <input
          placeholder={tr("Find a robot...")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={tr("Search fleet")}
        />
        <kbd>/</kbd>
      </label>
      <div className="fleet-filters">
        {["All", "UGV", "USV", "UAV"].map((f) => (
          <button
            key={f}
            className={filter === f ? "selected" : ""}
            onClick={() => setFilter(f)}
          >
            {tr(f)}
            {f === "All" && <span>{robots.length}</span>}
          </button>
        ))}
      </div>
      <div className="fleet-list">
        {filtered.map((r) => (
          <button
            key={r.id}
            className={`robot-card ${selectedId === r.id ? "selected" : ""} ${r.status === "offline" ? "offline" : ""}`}
            onClick={() => selectRobot(r.id)}
            aria-label={tr(`Select ${r.name}`)}
            aria-pressed={selectedId === r.id}
          >
            <div className="robot-card-top">
              <span className="vehicle-icon" style={{ color: r.color }}>
                <VehicleIcon type={r.type} />
              </span>
              <strong>{r.name}</strong>
              {parseNavSource(health[r.id]?.health) && (
                <Badge tone="muted">
                  {navSourceLabel(parseNavSource(health[r.id]?.health)!)}
                </Badge>
              )}
              {r.simulated && <span className="sim-label">SIM</span>}
              <span className="robot-type">{r.type}</span>
            </div>
            <div className="robot-card-id">
              {r.id}
              <span>
                {r.mode}
                {r.operatingMode &&
                  r.operatingMode !== "UNKNOWN" &&
                  r.operatingMode !== "IDLE" && (
                    <b
                      className={`mode-chip mode-${r.operatingMode.toLowerCase()}`}
                    >
                      {r.operatingMode === "MANUAL"
                        ? "RC MANUAL"
                        : r.operatingMode}
                    </b>
                  )}
              </span>
            </div>
            <div className="robot-card-bottom">
              <RobotStatus robot={r} />
              <BatteryIndicator value={r.battery} known={r.batteryAvailable} />
            </div>
          </button>
        ))}
        {!filtered.length && (
          <p className="empty-search">{tr("No robots found.")}</p>
        )}
      </div>
      <div className="fleet-summary">
        <div>
          <span className="dot green" />
          {robots.filter((r) => r.status === "online").length}
          {tr("online")}
        </div>
        <div>
          <span className="dot amber" />
          {robots.filter((r) => r.status === "stale").length}
          {tr("stale")}
        </div>
        <div>
          <span className="dot gray" />
          {robots.filter((r) => r.status === "offline").length}
          {tr("offline")}
        </div>
      </div>
      <div className="sidebar-version">
        <span className="dot green" />
        {tr("All systems operational")}
        <span>{tr("v0.1.0")}</span>
      </div>
    </aside>
  );
}
