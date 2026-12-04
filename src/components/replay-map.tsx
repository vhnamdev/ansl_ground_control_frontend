"use client";

import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { ReplaySample } from "@/lib/backend/replay";
import { geographicStyle, showBasemap } from "@/lib/geographic-map";
import { useI18n } from "@/lib/i18n";
import type { MissionOverlay } from "./backend/replay-missions";

function validPosition(sample: ReplaySample) {
  return (
    sample.positionValid &&
    Number.isFinite(sample.latitudeDeg) &&
    Number.isFinite(sample.longitudeDeg) &&
    Math.abs(sample.latitudeDeg) <= 90 &&
    Math.abs(sample.longitudeDeg) <= 180
  );
}
const empty: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};
function line(samples: ReplaySample[]): GeoJSON.FeatureCollection {
  return samples.length < 2
    ? empty
    : {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {},
            geometry: {
              type: "LineString",
              coordinates: samples.map((s) => [s.longitudeDeg, s.latitudeDeg]),
            },
          },
        ],
      };
}

export function ReplayMap({
  samples,
  currentSample,
  isPaused,
  overlay = null,
}: {
  samples: ReplaySample[];
  currentSample: ReplaySample | null;
  isPaused: boolean;
  overlay?: MissionOverlay | null;
}) {
  const tr = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const fitted = useRef<string>("");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [basemapError, setBasemapError] = useState(false);
  useEffect(() => {
    if (!container.current) return;
    maplibregl.setWorkerUrl("/vendor/maplibre/maplibre-gl-worker.mjs");
    let instance: maplibregl.Map;
    try {
      instance = new maplibregl.Map({
        container: container.current,
        style:
          process.env.NEXT_PUBLIC_MAP_STYLE_URL ||
          geographicStyle(
            process.env.NEXT_PUBLIC_MAP_TILE_URL,
            process.env.NEXT_PUBLIC_MAP_ATTRIBUTION,
          ),
        center: [0, 0],
        zoom: 2,
        attributionControl: false,
      });
    } catch {
      const timer = setTimeout(() => setError(true), 0);
      return () => clearTimeout(timer);
    }
    mapRef.current = instance;
    instance.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      "bottom-right",
    );
    const collapseAttribution = () =>
      container.current
        ?.querySelector(".maplibregl-ctrl-attrib")
        ?.classList.remove("maplibregl-compact-show");
    collapseAttribution();
    instance.on("error", () => setBasemapError(true));
    instance.on("load", () => {
      collapseAttribution();
      for (const id of ["full", "played", "current", "endpoints", "mission"])
        instance.addSource(id, { type: "geojson", data: empty });
      for (const [id, color] of [
        ["full", "#888888"],
        ["played", "#22c55e"],
      ])
        instance.addLayer({
          id,
          type: "line",
          source: id,
          paint: { "line-color": color, "line-width": 3 },
        });
      instance.addLayer({
        id: "mission",
        type: "line",
        source: "mission",
        paint: {
          "line-color": "#a855f7",
          "line-width": 3,
          "line-dasharray": [2, 2],
        },
      });
      instance.addLayer({
        id: "endpoints",
        type: "circle",
        source: "endpoints",
        paint: { "circle-radius": 6, "circle-color": "#f59e0b" },
      });
      instance.addLayer({
        id: "current",
        type: "circle",
        source: "current",
        paint: {
          "circle-radius": 8,
          "circle-color": "#3b82f6",
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 2,
        },
      });
      setReady(true);
    });
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      instance.remove();
      mapRef.current = null;
    };
  }, []);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const valid = samples.filter(validPosition);
    const set = (id: string, data: GeoJSON.FeatureCollection) =>
      (map.getSource(id) as maplibregl.GeoJSONSource).setData(data);
    const points = (items: ReplaySample[]): GeoJSON.FeatureCollection => ({
      type: "FeatureCollection",
      features: items.map((s) => ({
        type: "Feature",
        properties: {},
        geometry: {
          type: "Point",
          coordinates: [s.longitudeDeg, s.latitudeDeg],
        },
      })),
    });
    set("full", line(valid));
    set(
      "played",
      line(
        valid.filter(
          (s) => currentSample && s.timestamp <= currentSample.timestamp,
        ),
      ),
    );
    set(
      "current",
      points(
        currentSample && validPosition(currentSample) ? [currentSample] : [],
      ),
    );
    set(
      "endpoints",
      points(valid.length ? [valid[0], valid[valid.length - 1]] : []),
    );
    const fitKey = `${valid.length}:${valid[0]?.timestamp}:${overlay?.key}`;
    if (fitted.current !== fitKey) {
      const bounds = new maplibregl.LngLatBounds();
      valid.forEach((s) => bounds.extend([s.longitudeDeg, s.latitudeDeg]));
      overlay?.points.forEach((p) => bounds.extend(p));
      if (!bounds.isEmpty()) {
        showBasemap(map, "street");
        map.fitBounds(bounds, { padding: 50, maxZoom: 16, duration: 0 });
        fitted.current = fitKey;
      }
    }
  }, [ready, samples, currentSample, overlay]);
  // Numbered waypoint markers + dashed route of the selected sent mission.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const pts = overlay?.points ?? [];
    const route = overlay?.returnHome && pts.length ? [...pts, pts[0]] : pts;
    (map.getSource("mission") as maplibregl.GeoJSONSource).setData(
      route.length < 2
        ? empty
        : {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: route },
              },
            ],
          },
    );
    const markers = pts.map((p, i) => {
      const el = document.createElement("div");
      el.className = "replay-mission-pin";
      el.dataset.testid = "replay-mission-pin";
      el.textContent = String(i + 1);
      return new maplibregl.Marker({ element: el }).setLngLat(p).addTo(map);
    });
    return () => markers.forEach((m) => m.remove());
  }, [ready, overlay]);
  return (
    <section className="replay-map-panel">
      <h3>
        {tr("Historical Map — Replay")} · {tr(isPaused ? "Paused" : "Playing")}
      </h3>
      <div
        ref={container}
        className="map-canvas"
        style={{ height: 320, position: "relative", inset: "auto" }}
        aria-label={tr("Historical replay trajectory map")}
      />
      {error && <p role="alert">{tr("Map needs WebGL")}</p>}
      {basemapError && <p role="status">{tr("Basemap unavailable")}</p>}
      {!samples.some(validPosition) && (
        <p role="status">
          {tr(
            overlay ? "No recorded track in this window" : "No valid GPS data",
          )}
        </p>
      )}
    </section>
  );
}
