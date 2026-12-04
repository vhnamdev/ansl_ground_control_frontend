"use client";
// Event list of the offline demo mode.
import { useFleet } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpRight,
  Activity,
  Terminal,
  Radio,
} from "lucide-react";
import { useGcs } from "@/lib/store";

import { EventIcon, Sparkline, downloadJson } from "./ui";
export function EventsPanel() {
  const tr = useI18n();
  const robots = useFleet();
  const [tab, setTab] = useState("Activity");
  const events = useGcs((s) => s.events);
  const tick = useGcs((s) => s.tick);
  const selectedId = useGcs((s) => s.selectedId);
  const setSection = useGcs((s) => s.setSection);
  const robot = robots.find((r) => r.id === selectedId)!;
  return (
    <section className="events-panel">
      <div className="events-toolbar">
        <div className="events-tabs">
          {[
            { name: "Activity", icon: Radio },
            { name: "Telemetry charts", icon: Activity },
            { name: "System log", icon: Terminal },
          ].map(({ name, icon: Icon }) => (
            <button
              key={name}
              className={tab === name ? "selected" : ""}
              onClick={() => setTab(name)}
            >
              <Icon size={13} />
              {tr(name)}
              {name === "Activity" && <span>{events.length}</span>}
            </button>
          ))}
        </div>
        <div>
          <button
            className="icon-button"
            aria-label={tr("Export activity log")}
            title={tr("Export activity log")}
            onClick={() => downloadJson("ansl-activity.json", events)}
          >
            <ArrowDownToLine size={14} />
          </button>
          <button
            className="icon-button"
            aria-label={tr("View all events")}
            onClick={() => setSection("alerts")}
          >
            <ArrowUpRight size={15} />
          </button>
        </div>
      </div>
      {tab === "Activity" ? (
        <div className="event-list">
          {events.slice(0, 3).map((e) => (
            <div className="event-row" key={e.id}>
              <span className="mono event-time">{e.time}</span>
              <EventIcon severity={e.severity} />
              <strong>{e.robot}</strong>
              <span>{tr(e.message)}</span>
              <span className={`event-level ${e.severity}`}>
                {e.severity === "warning"
                  ? tr("WARNING")
                  : e.severity === "success"
                    ? tr("SUCCESS")
                    : tr("INFO")}
              </span>
            </div>
          ))}
        </div>
      ) : tab === "Telemetry charts" ? (
        <div className="chart-grid">
          {[
            ["Ground speed", "m/s", "#b5ed75"],
            ["Heading", "deg", "#71b9fb"],
            ["Battery", "%", "#c7a1fc"],
          ].map(([name, unit, color], i) => (
            <div key={name}>
              <span>
                {robot.name} · {tr(name)}
                <small>{tr(unit)}</small>
              </span>
              {robot.status === "online" ? (
                <Sparkline large seed={tick * 0.02 + i} color={color} />
              ) : (
                <span className="muted small">
                  {tr("No fresh telemetry available")}
                </span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="system-log mono">
          {events.slice(0, 4).map((e) => (
            <div key={e.id}>
              <span>{e.time}</span>
              <b className={e.severity}>[{e.severity.toUpperCase()}]</b>{" "}
              {tr("simulator/")}
              {e.robot.toLowerCase()} — {tr(e.message)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
