"use client";
// Camera panel of the offline demo mode (simulated feed).
import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import { Camera, Maximize2, VideoOff, Expand, Radio } from "lucide-react";
import type { Robot } from "@/lib/fleet";
import { useGcs } from "@/lib/store";
import { Badge, Modal } from "./ui";
function CameraScene({ rear = false }: { rear?: boolean }) {
  const tr = useI18n();
  return (
    <div className={`camera-scene ${rear ? "rear" : ""}`}>
      <svg
        viewBox="0 0 560 300"
        preserveAspectRatio="xMidYMid slice"
        aria-label={tr("Animated synthetic camera test scene")}
        role="img"
      >
        <defs>
          <linearGradient id="sky" x2="0" y2="1">
            <stop stopColor="#778783" />
            <stop offset="1" stopColor="#c2c6af" />
          </linearGradient>
          <linearGradient id="ground" x2="0" y2="1">
            <stop stopColor="#656b56" />
            <stop offset="1" stopColor="#303c31" />
          </linearGradient>
        </defs>
        <path fill="url(#sky)" d="M0 0h560v300H0z" />
        <path
          fill="#405540"
          d="m0 100 38-25 36 19 37-35 30 24 53-26 47 41 48-20 55 23 60-42 42 21 39-27 75 32v100H0z"
        />
        <path fill="#75836a" d="M0 125h560v175H0z" />
        <path fill="url(#ground)" d="m200 125 126 0 224 175H-20z" />
        <path
          stroke="#a2a692"
          strokeWidth="2"
          fill="none"
          d="M229 126 125 300M300 126l126 174"
        />
        <path fill="#b0b09a" d="M349 72h107v65H349z" />
        <path fill="#767f70" d="m456 72 39 16v50h-39z" />
        <path
          fill="#5b6b61"
          d="M360 84h20v20h-20zm31 0h20v20h-20zm31 0h20v20h-20z"
        />
        <path fill="#4e5d47" d="M50 94h8v81h-8zm54 15h6v41h-6z" />
        <path fill="#3d553b" d="m54 30 35 104H18zm53 43 22 62H85z" />
        <g stroke="#8ebf91" strokeWidth="1" opacity=".65">
          <path d="M0 230h560M0 260h560M180 300l62-150m-5 150 20-150m37 150-20-150m78 150-62-150" />
        </g>
        <path d="M270 176h20m-10-10v20" stroke="#d2e8bb" opacity=".8" />
      </svg>
      <div className="camera-scan" />
      <span className="camera-cross top-left" />
      <span className="camera-cross top-right" />
      <span className="camera-cross bottom-left" />
      <span className="camera-cross bottom-right" />
      <span className="camera-overlay-label">
        {tr("SYNTHETIC TEST PATTERN")}
      </span>
      <div className="camera-hud">
        <span>{tr("FOV 92°")}</span>
        <span>{tr("H.264 · 1280 × 720")}</span>
      </div>
    </div>
  );
}
export function CameraPanel({ robot }: { robot: Robot }) {
  const tr = useI18n();
  const [camera, setCamera] = useState("front");
  const [expanded, setExpanded] = useState(false);
  const simulation = useGcs((s) => s.simulation);
  const available = robot.status === "online" && robot.camera;
  return (
    <section className="camera-panel">
      <div className="panel-title">
        <h3>
          <Camera size={14} />
          {tr("Camera feed")}
        </h3>
        <button
          className="icon-button"
          aria-label={tr("Expand camera")}
          onClick={() => setExpanded(true)}
        >
          <Maximize2 size={13} />
        </button>
      </div>
      <div className="camera-select">
        <select
          aria-label={tr("Select camera")}
          value={camera}
          onChange={(e) => setCamera(e.target.value)}
        >
          <option value="front">{tr("Front camera")}</option>
          <option value="rear">{tr("Rear camera")}</option>
        </select>
        <Badge tone={available ? "green" : "amber"}>
          <span className={`dot ${available ? "green" : "amber"}`} />
          {available
            ? tr("SIMULATED")
            : robot.status === "stale"
              ? tr("STALE")
              : tr("OFFLINE")}
        </Badge>
      </div>
      {available ? (
        <div className={simulation ? "" : "camera-paused"}>
          <CameraScene rear={camera === "rear"} />
        </div>
      ) : (
        <div className="camera-unavailable">
          <VideoOff size={25} />
          <span>
            {robot.status === "stale"
              ? tr("Camera data is stale")
              : tr("Camera unavailable")}
          </span>
          <small>
            {tr(robot.lastSeen)}
            {tr("· no active stream")}
          </small>
        </div>
      )}
      <div className="camera-foot">
        <span>
          <Radio size={11} />
          {available
            ? simulation
              ? tr("Mock video source")
              : tr("Simulation paused")
            : tr("No frames received")}
        </span>
        <span>{available ? tr("TEST") : "—"}</span>
      </div>
      {expanded && (
        <Modal
          title={tr(`${robot.name} · ${camera} camera`)}
          onClose={() => setExpanded(false)}
        >
          <div className="camera-expanded">
            {available ? (
              <CameraScene rear={camera === "rear"} />
            ) : (
              <div className="empty-state">
                <VideoOff />
                <p>{tr("No current camera frames")}</p>
              </div>
            )}
          </div>
          <p className="muted small">
            {tr(
              "Synthetic preview only. Connect your self-hosted media service to display a real camera track.",
            )}
          </p>
          <button className="button" onClick={() => setExpanded(false)}>
            <Expand size={14} />
            {tr("Close preview")}
          </button>
        </Modal>
      )}
    </section>
  );
}
