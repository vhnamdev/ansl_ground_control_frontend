"use client";
// Mission planner of the offline demo mode.
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { useRef } from "react";
import {
  Check,
  Download,
  Upload,
  Route,
  Trash2,
  Undo2,
  Play,
  Pause,
  Square,
  ShieldCheck,
  Plus,
  RotateCcw,
} from "lucide-react";
import { useGcs } from "@/lib/store";
import {
  routeDistance,
  validateMission,
  initialWaypoints,
  type Waypoint,
} from "@/lib/fleet";
import { Badge, downloadJson } from "./ui";
export function MissionPlanner({ notify }: { notify: (s: string) => void }) {
  const tr = useI18n();
  const waypoints = useGcs((s) => s.waypoints);
  const setWaypoints = useGcs((s) => s.setWaypoints);
  const name = useGcs((s) => s.missionName);
  const setName = useGcs((s) => s.setMissionName);
  const state = useGcs((s) => s.missionState);
  const setState = useGcs((s) => s.setMissionState);
  const addEvent = useGcs((s) => s.addEvent);
  const history = useGcs((s) => s.waypointHistory);
  const undoWaypoints = useGcs((s) => s.undoWaypoints);
  const file = useRef<HTMLInputElement>(null);
  const edit = (points: Waypoint[]) => {
    setWaypoints(points);
  };
  const error = validateMission(waypoints);
  const distance = routeDistance(waypoints);
  const locked = state === "running" || state === "paused";
  async function importFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      if (f.size > 1_000_000)
        throw new Error("File is too large. Maximum size: 1 MB.");
      const data = JSON.parse(await f.text());
      if (data.format !== "ansl-mission-v1" || !Array.isArray(data.waypoints))
        throw new Error("Use an ANSL mission JSON export.");
      const p = data.waypoints as Waypoint[];
      if (p.some((v) => !v || typeof v !== "object"))
        throw new Error("Invalid waypoint data.");
      const err = validateMission(p);
      if (err) throw new Error(err);
      edit(p.map((v, i) => ({ ...v, id: `import-${i}` })));
      if (typeof data.name === "string") setName(data.name.slice(0, 80));
      toast.info("Mission imported. Validate before simulation.");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Unable to import mission.",
      );
    }
    e.target.value = "";
  }
  return (
    <aside className="mission-planner">
      <div className="panel-title">
        <h3>
          <Route size={15} />
          {tr("Mission planner")}
        </h3>
        <Badge tone={state === "validated" ? "green" : "muted"}>
          {tr(state.toUpperCase())}
        </Badge>
      </div>
      <label className="field-label">
        {tr("MISSION NAME")}
        <input
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={locked}
          aria-label={tr("Mission name")}
        />
      </label>
      <div className="mission-description">
        {tr(
          "Create a route within the simulator geofence. Click the map to place waypoints, then drag a numbered marker to move it.",
        )}
      </div>
      <div className="mission-stats">
        <div>
          <span>{tr("DISTANCE")}</span>
          <strong>
            {Math.round(distance)}
            <small>{tr("m")}</small>
          </strong>
        </div>
        <div>
          <span>{tr("EST. DURATION")}</span>
          <strong>
            {Math.ceil(distance / 1.2 / 60)}
            <small>{tr("min")}</small>
          </strong>
        </div>
        <div>
          <span>{tr("WAYPOINTS")}</span>
          <strong>{waypoints.length.toString().padStart(2, "0")}</strong>
        </div>
      </div>
      <div className="waypoint-heading">
        <b>{tr("WAYPOINTS")}</b>
        <div>
          <button
            className="icon-button"
            aria-label={tr("Undo waypoint change")}
            disabled={locked || !history.length}
            onClick={() => {
              undoWaypoints();
            }}
          >
            <Undo2 size={14} />
          </button>
          <button
            className="icon-button"
            title={tr("Reset default route")}
            aria-label={tr("Reset default route")}
            disabled={locked}
            onClick={() => edit(initialWaypoints)}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </div>
      <div className="waypoint-list">
        {waypoints.map((p, i) => (
          <div className="waypoint-row" key={p.id}>
            <span className="waypoint-number">{i + 1}</span>
            <div>
              <strong>
                {i === 0
                  ? tr("Start point")
                  : tr(`Waypoint ${String(i + 1).padStart(2, "0")}`)}
              </strong>
              <span className="mono">
                {p.lat.toFixed(5)}, {p.lng.toFixed(5)}
              </span>
            </div>
            <label className="speed-input">
              <input
                aria-label={tr(`Waypoint ${i + 1} speed`)}
                type="number"
                min="0.1"
                max="3"
                step="0.1"
                value={p.speed}
                disabled={locked}
                onChange={(e) =>
                  edit(
                    waypoints.map((w) =>
                      w.id === p.id
                        ? { ...w, speed: Number(e.target.value) }
                        : w,
                    ),
                  )
                }
              />
              <span>{tr("m/s")}</span>
            </label>
            <button
              className="icon-button"
              disabled={locked}
              aria-label={tr(`Remove waypoint ${i + 1}`)}
              onClick={() => edit(waypoints.filter((w) => w.id !== p.id))}
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
      <button
        className="button full dashed"
        disabled={locked || waypoints.length >= 100}
        onClick={() => {
          const p = waypoints.at(-1) ?? { lng: 127.3645, lat: 36.3695 };
          edit([
            ...waypoints,
            {
              id: crypto.randomUUID(),
              lng: p.lng + 0.0003,
              lat: p.lat + 0.0003,
              speed: 1.2,
            },
          ]);
        }}
      >
        <Plus size={13} />
        {tr("Add next waypoint")}
      </button>
      <div className="mission-validation">
        <ShieldCheck size={17} />
        <div>
          <strong>
            {state === "validated"
              ? tr("Route validated")
              : locked
                ? tr("Simulation in progress")
                : tr("Pre-flight validation")}
          </strong>
          <span>{error ?? "WGS84 · geofence · speed limits"}</span>
        </div>
      </div>
      {locked ? (
        <div className="mission-actions">
          <button
            className="button primary"
            onClick={() => {
              setState(state === "running" ? "paused" : "running");
              addEvent(
                `Mission simulation ${state === "running" ? "paused" : "resumed"}`,
                "ATLAS",
              );
            }}
          >
            {state === "running" ? <Pause size={14} /> : <Play size={14} />}{" "}
            {state === "running" ? tr("Pause") : tr("Resume")}
          </button>
          <button
            className="button"
            onClick={() => {
              setState("draft");
              addEvent("Mission simulation stopped", "ATLAS");
              toast.info("Simulation stopped. Mission returned to draft.");
            }}
          >
            <Square size={13} />
            {tr("Stop")}
          </button>
        </div>
      ) : (
        <button
          className="button primary full"
          disabled={!name.trim()}
          onClick={() => {
            if (error) {
              toast.error(error);
              return;
            }
            if (state === "validated") {
              setState("running");
              addEvent(
                `Mission simulation started · ${name}`,
                "ATLAS",
                "success",
              );
              toast.info("Mission running in simulator only.");
            } else {
              setState("validated");
              notify("Route validated. Ready to simulate.");
            }
          }}
        >
          {state === "validated" ? <Play size={14} /> : <Check size={14} />}{" "}
          {state === "validated"
            ? tr("Run in simulator")
            : tr("Validate mission")}
        </button>
      )}
      <div className="mission-actions">
        <button
          className="button"
          onClick={() =>
            downloadJson("ansl-mission.json", {
              format: "ansl-mission-v1",
              name,
              frame: "WGS84",
              simulation: true,
              waypoints,
            })
          }
        >
          <Download size={13} />
          {tr("Export JSON")}
        </button>
        <button
          className="button"
          disabled={locked}
          onClick={() => file.current?.click()}
        >
          <Upload size={13} />
          {tr("Import")}
        </button>
        <input
          ref={file}
          hidden
          type="file"
          accept="application/json,.json"
          onChange={importFile}
        />
      </div>
      <div className="inline-notice">
        {tr("Drafts save automatically in this browser.")}
      </div>
    </aside>
  );
}
