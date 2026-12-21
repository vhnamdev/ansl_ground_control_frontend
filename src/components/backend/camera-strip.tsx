"use client";
// GUI review S: one live thumbnail per robot with a camera, beside the map. Thumbnails use the
// lowest video layer; click one to enlarge it in an overlay while the map stays visible.
import { useState } from "react";
import { ChevronDown, ChevronUp, Video, X } from "lucide-react";
import { useBackend, useFleet } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useViewerPref } from "@/lib/viewer-pref";
import { BackendCamera } from "./camera";

const MAX_TILES = 6;

export function CameraStrip() {
  const tr = useI18n();
  const robots = useFleet();
  const registry = useBackend((s) => s.registry);
  const [collapsed, setCollapsed] = useViewerPref(
    "camera-strip-collapsed",
    false,
  );
  const [big, setBig] = useState<string | null>(null);
  const withCamera = robots.filter(
    (r) => !!registry[r.id]?.capabilities?.cameras.length,
  );
  const enlarged = withCamera.find((r) => r.id === big);
  return (
    <>
      <div
        className="camera-strip"
        role="region"
        aria-label={tr("Camera views")}
      >
        <button
          type="button"
          className="camera-strip-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <Video size={13} aria-hidden="true" />
          {tr("Cameras")} · {withCamera.length}
          {collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>
        {!collapsed && (
          <div className="camera-strip-tiles">
            {withCamera.length === 0 && (
              <p className="muted small">
                {tr("No camera fitted on any robot")}
              </p>
            )}
            {withCamera.slice(0, MAX_TILES).map((r) => (
              <button
                key={r.id}
                type="button"
                className="camera-tile"
                style={{ "--marker": r.color } as React.CSSProperties}
                aria-label={`${tr("Enlarge camera")} ${r.name}`}
                onClick={() => setBig(r.id)}
              >
                {big === r.id ? (
                  <span className="camera-tile-open">{tr("Enlarged")}</span>
                ) : (
                  <BackendCamera robotId={r.id} thumb />
                )}
                <b className="camera-tile-name">{r.name}</b>
              </button>
            ))}
          </div>
        )}
      </div>
      {enlarged && (
        <div
          className="camera-enlarged"
          role="dialog"
          aria-label={`${tr("Camera")} ${enlarged.name}`}
          style={{ "--marker": enlarged.color } as React.CSSProperties}
        >
          <div className="camera-enlarged-head">
            <b>{enlarged.name}</b>
            <button
              type="button"
              className="icon-button"
              aria-label={tr("Close camera")}
              onClick={() => setBig(null)}
            >
              <X size={15} />
            </button>
          </div>
          <BackendCamera robotId={enlarged.id} />
        </div>
      )}
    </>
  );
}
