"use client";
// Operations map (MapLibre): robot markers, planned routes, driven paths,
// waypoint pins, layers, full-screen mode with cards and camera.
import {
  useFleet,
  useBackend,
  usePermission,
  runKey,
} from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as LibreMap } from "maplibre-gl";
import {
  Crosshair,
  Layers,
  Minus,
  Plus,
  Navigation,
  Map as MapIcon,
  MousePointer2,
  LocateFixed,
} from "lucide-react";
import { appendConfiguredWaypoint } from "@/lib/backend/planning-preferences";
import { MapWorkspacePanels } from "./map-workspace-panels";
import { MapRobotCards } from "./backend/map-robot-cards";
import { CameraStrip } from "./backend/camera-strip";
import { useViewerPref } from "@/lib/viewer-pref";
import {
  DEFAULT_LAYERS,
  LAYER_IDS,
  LAYER_KEYS,
  LAYER_LABELS,
  type LayerKey,
} from "@/lib/map-layers";
import { IndoorTiles } from "./indoor-tiles";
import { SwarmIndoorMap } from "./swarm-indoor-map";
import {
  geographicStyle,
  hasMapPosition,
  coordinateLabel,
  GEOGRAPHIC_LAYER,
  GEOGRAPHIC_SOURCE,
  SATELLITE_SOURCE,
  SATELLITE_LAYER as SATELLITE_LAYER_ID,
  setBasemap,
  showBasemap,
  basemapOf,
} from "@/lib/geographic-map";
import { useMapTracking } from "./use-map-tracking";
import { mapStyle, places } from "@/lib/map-data";
import { CENTER } from "@/lib/fleet";
import { useGcs } from "@/lib/store";
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import { MissionItemKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { renderToStaticMarkup } from "react-dom/server";
import { VehicleIcon } from "./ui";
import type { VehicleType } from "@/lib/fleet";
import { chooseGoal, glyphRotation } from "@/lib/vehicle-heading";
import {
  useSwarm,
  setSwarmGoal,
  meetWaypoints,
  moveSwarmWaypoint,
} from "@/lib/swarm-store";
import { geofenceFeatures } from "@/lib/plan-geofence";
import { scoutPoint } from "@/lib/swarm-scout";
import { planSwarm } from "@/lib/backend/swarm/plan";
import { useTeam } from "@/lib/team-store";
import { addPin } from "@/lib/backend/team-actions";
import { pointTarget } from "@/lib/team-explain";
import { geoOf, stepNumbers } from "@/lib/team-plan-geo";
import { TeamExplain } from "./backend/team-explain";

type Pin = {
  pos: [number, number];
  color: string;
  robot: string;
  text: string;
  state: "done" | "current" | "next";
};

/** The fleet table's vehicle icon as SVG markup, for MapLibre DOM markers. */
const vehicleSvg: Partial<Record<VehicleType, string>> = {};
function vehicleIconMarkup(type: VehicleType) {
  return (vehicleSvg[type] ??= renderToStaticMarkup(
    <VehicleIcon type={type} size={40} />,
  ));
}

/** Rotate the glyph and heading ray; unknown heading = unrotated glyph, "?" and no ray. */
function applyHeading(
  element: HTMLElement,
  robot: { heading: number; headingKnown?: boolean },
  bearing: number,
) {
  const known = robot.headingKnown !== false;
  const deg = glyphRotation(robot.heading, bearing, known);
  element.classList.toggle("marker-nohead", !known);
  element.dataset.heading = known ? String(Math.round(robot.heading)) : "";
  const ray = element.querySelector<HTMLElement>(".marker-heading");
  if (ray) ray.style.transform = `rotate(${deg}deg)`;
  element
    .querySelector<HTMLElement>(".marker-core")
    ?.style.setProperty("--rot", `${deg}deg`);
}

export default function OperationsMap({
  planning = false,
  fullscreen = false,
  workspace = false,
  team = false,
  swarm = false,
}: {
  team?: boolean;
  swarm?: boolean;
  planning?: boolean;
  workspace?: boolean;
  /** Hiding the chrome changes the canvas size, so resize MapLibre. */
  fullscreen?: boolean;
}) {
  const tr = useI18n();
  const mapContainer = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<LibreMap | null>(null);
  const markers = useRef<Record<string, maplibregl.Marker>>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [layers, setLayers] = useState(false);
  const [layerPref, setLayerPref] = useViewerPref("map-layers", DEFAULT_LAYERS);
  const shown = { ...DEFAULT_LAYERS, ...layerPref };
  const robots = useFleet();
  const backendMode = useBackend((s) => s.mode) === "backend";
  const validationIssues = useBackend((s) => s.validationIssues);
  const editable = usePermission("mission.edit");
  const [basemapError, setBasemapError] = useState(false);
  const theme = useGcs((s) => s.theme);
  const [dragNotice, setDragNotice] = useState("");
  const selectedId = useGcs((s) => s.selectedId);
  const tick = useGcs((s) => s.tick);
  const waypoints = useGcs((s) => s.waypoints);
  const missionDrafts = useGcs((s) => s.missionDrafts);
  const layer = useGcs((s) => s.mapLayer);
  const setMapLayer = useGcs((s) => s.setMapLayer);
  const [adding, setAdding] = useState(false);
  const trails = useBackend((s) => s.trail);
  const snapshots = useBackend((s) => s.snapshots);
  const homes = useBackend((s) => s.home);
  const missionPlans = useBackend((s) => s.missionPlans);
  const dismissedRuns = useBackend((s) => s.dismissedRuns);
  const api = useBackend((s) => s.api);
  const swarmRunning = useSwarm((s) => s.running);
  const swarmRoutes = useSwarm((s) => s.routes);
  const homeMarkers = useRef<Record<string, maplibregl.Marker>>({});
  const goalMarkers = useRef<Record<string, maplibregl.Marker>>({});
  const pinMarkers = useRef<Record<string, maplibregl.Marker>>({});
  const fetchingPlans = useRef(new Set<string>());
  const fitted = useRef(false);
  const tracking = useMapTracking({
    map,
    ready,
    robots,
    selectedId,
    backend: backendMode,
    planning,
  });
  useEffect(() => {
    if (!container.current) return;
    maplibregl.setWorkerUrl("/vendor/maplibre/maplibre-gl-worker.mjs");
    let instance: LibreMap;
    try {
      instance = new maplibregl.Map({
        container: container.current,
        style: backendMode
          ? process.env.NEXT_PUBLIC_MAP_STYLE_URL ||
            geographicStyle(
              process.env.NEXT_PUBLIC_MAP_TILE_URL,
              process.env.NEXT_PUBLIC_MAP_ATTRIBUTION,
            )
          : mapStyle,
        center: backendMode ? [0, 0] : CENTER,
        zoom: backendMode ? 2 : 15.1,
        pitch: 0,
        bearing: backendMode ? 0 : -12,
        attributionControl: false,
        maxZoom: 21,
        minZoom: 0,
      });
    } catch {
      const timer = setTimeout(() => setError(true), 0);
      return () => clearTimeout(timer);
    }
    map.current = instance;
    // MapLibre tracks mouse moves on the document, but its mouse-pan handler
    // ends on the canvas container's mouseup. A release over a sibling panel
    // otherwise leaves the drag active (and never emits moveend). Capture only
    // gestures starting on the canvas; panel controls and waypoint markers keep
    // their own pointer/focus handling. The browser releases capture on pointerup.
    const canvas = instance.getCanvas();
    const captureMouseDrag = (event: PointerEvent) => {
      if (event.pointerType === "mouse")
        canvas.setPointerCapture(event.pointerId);
    };
    canvas.addEventListener("pointerdown", captureMouseDrag);
    if (backendMode)
      instance.addControl(
        new maplibregl.AttributionControl({ compact: true }),
        "bottom-right",
      );
    const collapseAttribution = () =>
      container.current
        ?.querySelector(".maplibregl-ctrl-attrib")
        ?.classList.remove("maplibregl-compact-show");
    collapseAttribution();
    instance.on("error", () => {
      if (backendMode) setBasemapError(true);
    });
    instance.on("sourcedata", (event) => {
      if (
        (event.sourceId === GEOGRAPHIC_SOURCE ||
          event.sourceId === SATELLITE_SOURCE) &&
        event.sourceDataType === "content"
      )
        setBasemapError(false);
    });
    instance.addControl(
      new maplibregl.ScaleControl({ maxWidth: 80, unit: "metric" }),
      "bottom-right",
    );
    instance.on("load", () => {
      collapseAttribution();
      instance.addSource("route", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      instance.addLayer({
        id: "route-shadow",
        type: "line",
        source: "route",
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#b5ed75"],
          "line-width": 9,
          "line-opacity": 0.08,
        },
      });
      instance.addLayer({
        id: "route",
        type: "line",
        source: "route",
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#b5ed75"],
          "line-width": 2.5,
          "line-dasharray": [3, 2],
        },
      });
      // Per robot, in the robot's color: breadcrumb trail, planned route of
      // the running mission, dashed line to the current goal and the goal's
      // acceptance radius.
      const empty = { type: "FeatureCollection" as const, features: [] };
      for (const id of [
        "trail",
        "plans",
        "plan-geofence",
        "goal-lines",
        "goal-radius",
      ])
        instance.addSource(id, { type: "geojson", data: empty });
      // GUI review C: one colour per robot. The planned route is a thin line and
      // the path actually driven a thicker line on top, both in the robot's colour,
      // so any deviation from the plan shows at a glance. Dark casings keep both
      // readable on satellite imagery and on the light map.
      const round = { "line-join": "round", "line-cap": "round" } as const;
      instance.addLayer({
        id: "geofence-exclude",
        type: "fill",
        source: "plan-geofence",
        filter: ["==", ["get", "kind"], "exclude"],
        paint: { "fill-color": "#ef4444", "fill-opacity": 0.18 },
      });
      instance.addLayer({
        id: "geofence-exclude-line",
        type: "line",
        source: "plan-geofence",
        filter: ["==", ["get", "kind"], "exclude"],
        paint: { "line-color": "#ef4444", "line-width": 2 },
      });
      instance.addLayer({
        id: "geofence-include",
        type: "line",
        source: "plan-geofence",
        filter: ["==", ["get", "kind"], "include"],
        paint: {
          "line-color": ["get", "color"],
          "line-width": 2,
          "line-dasharray": [4, 3],
        },
      });
      instance.addLayer({
        id: "plans-casing",
        type: "line",
        source: "plans",
        layout: round,
        paint: { "line-color": "#000", "line-width": 4, "line-opacity": 0.35 },
      });
      instance.addLayer({
        id: "plans",
        type: "line",
        source: "plans",
        layout: round,
        paint: {
          "line-color": ["get", "color"],
          "line-width": 2,
          "line-opacity": 0.9,
        },
      });
      instance.addLayer({
        id: "trail-casing",
        type: "line",
        source: "trail",
        layout: round,
        paint: { "line-color": "#000", "line-width": 6.5, "line-opacity": 0.5 },
      });
      instance.addLayer({
        id: "trail",
        type: "line",
        source: "trail",
        layout: round,
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#fff"],
          "line-width": 4,
        },
      });
      instance.addLayer({
        id: "goal-radius",
        type: "line",
        source: "goal-radius",
        paint: {
          "line-color": ["get", "color"],
          "line-width": 1.5,
          "line-opacity": 0.9,
        },
      });
      instance.addLayer({
        id: "goal-lines",
        type: "line",
        source: "goal-lines",
        paint: {
          "line-color": ["get", "color"],
          "line-width": 2,
          "line-dasharray": [1.5, 1.5],
        },
      });
      for (const place of backendMode ? [] : places) {
        const el = document.createElement("span");
        el.className = "map-place";
        el.textContent = place.name;
        new maplibregl.Marker({ element: el })
          .setLngLat(place.pos as [number, number])
          .addTo(instance);
      }
      setReady(true);
    });
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      canvas.removeEventListener("pointerdown", captureMouseDrag);
      instance.remove();
      map.current = null;
      markers.current = {};
    };
    // Data source is immutable for this mounted map; parent remounts on mode switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const frame = requestAnimationFrame(() => map.current?.resize());
    return () => cancelAnimationFrame(frame);
  }, [fullscreen]);
  // Mission versions robots report running: fetched once per version.
  useEffect(() => {
    if (!backendMode || !api) return;
    for (const snap of Object.values(snapshots)) {
      const m = snap.state?.mission;
      if (!m?.missionId || !m.version) continue;
      const key = `${m.missionId}@${m.version}`;
      if (missionPlans[key] || fetchingPlans.current.has(key)) continue;
      fetchingPlans.current.add(key);
      void api.mission
        .getMissionVersion({ missionId: m.missionId, version: m.version })
        .then((r) => {
          if (r.version)
            useBackend.setState((s) => ({
              missionPlans: { ...s.missionPlans, [key]: r.version! },
            }));
        })
        .catch(() => {}); // not visible to this user: no overlay
    }
  }, [backendMode, api, snapshots, missionPlans]);
  // Trails, planned routes, goals (lines, circles, markers), homes.
  useEffect(() => {
    if (!ready || !map.current || !backendMode) return;
    const instance = map.current;
    type F = GeoJSON.Feature;
    const trailF: F[] = [];
    const planF: F[] = [];
    const fenceF: F[] = [];
    const lineF: F[] = [];
    const radiusF: F[] = [];
    const goals: Record<string, { pos: [number, number]; color: string }> = {};
    const swarmSlot = (id: string): [number, number] | undefined => {
      // path[0] is the robot's start; the last point is its final slot, never already passed.
      const p = swarmRoutes.find((x) => x.id === id)?.path.at(-1);
      return swarmRunning && p ? [p[1], p[0]] : undefined;
    };
    // Numbered waypoint pins of each robot's stored mission (key robot:index).
    const pins: Record<string, Pin> = {};
    for (const r of robots) {
      const color = r.color;
      const t = trails[r.id];
      if (t && t.length >= 2)
        trailF.push({
          type: "Feature",
          properties: { color },
          geometry: { type: "LineString", coordinates: t },
        });
      const m = snapshots[r.id]?.state?.mission;
      const plan = m?.missionId
        ? missionPlans[`${m.missionId}@${m.version}`]?.mission
        : undefined;
      // One rule: a finished (COMPLETED/ABORTED) or operator-stopped run leaves the map.
      const over =
        !!m &&
        (m.state === MissionRunState.COMPLETED ||
          m.state === MissionRunState.ABORTED ||
          dismissedRuns[r.id] === runKey(m));
      if (m && plan && !over)
        fenceF.push(...geofenceFeatures(plan.geofence, color));
      if (!m || !plan || over) {
        const draft =
          r.id === selectedId
            ? waypoints
            : (missionDrafts[r.id]?.waypoints ?? []);
        if (!planning && draft.length) {
          if (draft.length >= 2)
            planF.push({
              type: "Feature",
              properties: { color, robotId: r.id, draft: true },
              geometry: {
                type: "LineString",
                coordinates: draft.map((point) => [point.lng, point.lat]),
              },
            });
          draft.forEach((point, index) => {
            pins[`${r.id}:draft:${point.id}`] = {
              pos: [point.lng, point.lat],
              color,
              robot: r.id,
              text: String(index + 1),
              state: "next",
            };
          });
        }
        continue;
      }
      if (
        !planning &&
        m.state === MissionRunState.FAILED &&
        snapshots[r.id]?.state?.mode?.armed === false
      )
        continue;
      const home = homes[r.id];
      const positions = plan.items.map((it) =>
        it.kind === MissionItemKind.RETURN_HOME
          ? home
          : it.position
            ? ([it.position.longitudeDeg, it.position.latitudeDeg] as [
                number,
                number,
              ])
            : undefined,
      );
      // Like QGC: the planned route starts at home (the launch point).
      const pts = [home, ...positions].filter(
        (p): p is [number, number] => !!p,
      );
      const active =
        m.state === MissionRunState.ACTIVE ||
        m.state === MissionRunState.PAUSED;
      let n = 0;
      plan.items.forEach((it, i) => {
        const pos = positions[i];
        if (!pos || it.kind === MissionItemKind.RETURN_HOME) return;
        n++;
        pins[`${r.id}:${i}`] = {
          pos,
          color,
          robot: r.id,
          text: String(n),
          state:
            active && i < m.currentIndex
              ? "done"
              : active && i === m.currentIndex
                ? "current"
                : "next",
        };
      });
      if (pts.length >= 2)
        planF.push({
          type: "Feature",
          properties: { color },
          geometry: { type: "LineString", coordinates: pts },
        });
      const item = plan.items[m.currentIndex];
      const chosen = chooseGoal({
        run: active
          ? "active"
          : m.state === MissionRunState.UPLOADED
            ? "uploaded"
            : m.state === MissionRunState.IDLE
              ? "idle"
              : "other",
        planning,
        item: {
          returnHome: item?.kind === MissionItemKind.RETURN_HOME,
          pos: item?.position
            ? [item.position.longitudeDeg, item.position.latitudeDeg]
            : undefined,
        },
        home,
        swarmSlot: swarmSlot(r.id),
      });
      if (!chosen) continue;
      const goal = chosen.pos;
      goals[r.id] = { pos: goal, color };
      if (hasMapPosition(r, true))
        lineF.push({
          type: "Feature",
          properties: { color },
          geometry: { type: "LineString", coordinates: [r.position, goal] },
        });
      if (chosen.source === "swarm") continue;
      const radius =
        item?.acceptanceRadiusM || plan.defaults?.acceptanceRadiusM || 2;
      radiusF.push({
        type: "Feature",
        properties: { color },
        geometry: { type: "LineString", coordinates: circle(goal, radius) },
      });
    }
    // Swarm slot for robots without a mission overlay of their own.
    for (const r of robots) {
      const chosen = !goals[r.id]
        ? chooseGoal({ swarmSlot: swarmSlot(r.id) })
        : undefined;
      if (!chosen) continue;
      goals[r.id] = { pos: chosen.pos, color: r.color };
      if (hasMapPosition(r, true))
        lineF.push({
          type: "Feature",
          properties: { color: r.color },
          geometry: {
            type: "LineString",
            coordinates: [r.position, chosen.pos],
          },
        });
    }
    const set = (id: string, features: F[]) =>
      (instance.getSource(id) as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features,
      });
    set("trail", trailF);
    set("plans", planF);
    set("plan-geofence", fenceF);
    if (mapContainer.current)
      mapContainer.current.dataset.geofenceShapes = String(fenceF.length);
    set("goal-lines", lineF);
    set("goal-radius", radiusF);
    const sync = (
      refs: Record<string, maplibregl.Marker>,
      wanted: Record<string, { pos: [number, number]; color: string }>,
      cls: string,
      text: string,
    ) => {
      for (const [id, w] of Object.entries(wanted)) {
        let mk = refs[id];
        if (!mk) {
          const el = document.createElement("span");
          el.className = cls;
          el.dataset.robot = id;
          el.textContent = text;
          mk = refs[id] = new maplibregl.Marker({ element: el })
            .setLngLat(w.pos)
            .addTo(instance);
        }
        mk.setLngLat(w.pos);
        mk.getElement().style.setProperty("--marker", w.color);
      }
      for (const [id, mk] of Object.entries(refs))
        if (!wanted[id]) {
          mk.remove();
          delete refs[id];
        }
    };
    const homesWanted: Record<
      string,
      { pos: [number, number]; color: string }
    > = {};
    for (const r of robots)
      if (homes[r.id]) homesWanted[r.id] = { pos: homes[r.id], color: r.color };
    sync(homeMarkers.current, homesWanted, "map-home", "H");
    // The current waypoint's pin is the goal; there is no separate G marker
    // unless the goal is home (return-home leg).
    const goalsAtHome: typeof goals = {};
    for (const [id, g] of Object.entries(goals))
      if (
        !Object.values(pins).some(
          (p) => p.robot === id && p.state === "current",
        )
      )
        goalsAtHome[id] = g;
    sync(goalMarkers.current, goalsAtHome, "map-goal", "G");
    for (const [key, w] of Object.entries(pins)) {
      let mk = pinMarkers.current[key];
      if (!mk) {
        const el = document.createElement("span");
        el.dataset.robot = w.robot;
        el.appendChild(document.createElement("b"));
        mk = pinMarkers.current[key] = new maplibregl.Marker({
          element: el,
          anchor: "bottom",
        })
          .setLngLat(w.pos)
          .addTo(instance);
      }
      mk.setLngLat(w.pos);
      const el = mk.getElement();
      el.className = `map-wp ${w.state}${w.state === "current" ? " map-goal" : ""}`;
      el.style.setProperty("--marker", w.color);
      el.querySelector("b")!.textContent = w.state === "done" ? "✓" : w.text;
      el.title = tr(`Waypoint ${w.text}`);
    }
    for (const [key, mk] of Object.entries(pinMarkers.current))
      if (!pins[key]) {
        mk.remove();
        delete pinMarkers.current[key];
      }
  }, [
    ready,
    backendMode,
    robots,
    trails,
    homes,
    snapshots,
    missionPlans,
    dismissedRuns,
    missionDrafts,
    selectedId,
    waypoints,
    planning,
    swarmRunning,
    swarmRoutes,
    tr,
  ]);
  // Selected robot has no GPS fix (e.g. indoors): show every robot that has
  // one instead of an empty world map at 0,0. Once per mounted map.
  useEffect(() => {
    if (!ready || !map.current || !backendMode || fitted.current) return;
    if (tracking.valid) {
      fitted.current = true;
      return;
    }
    const located = robots.filter((r) => hasMapPosition(r, true));
    if (!located.length) return;
    fitted.current = true;
    const instance = map.current;
    const bounds = new maplibregl.LngLatBounds(
      located[0].position,
      located[0].position,
    );
    for (const r of located) bounds.extend(r.position);
    instance.fitBounds(bounds, { padding: 80, maxZoom: 17, duration: 0 });
    showBasemap(instance, basemapOf(useGcs.getState().mapLayer));
  }, [ready, backendMode, robots, tracking.valid]);
  useEffect(() => {
    if (!ready || !map.current) return;
    const instance = map.current;
    const visible = new Set<string>();
    for (const robot of robots) {
      if (!hasMapPosition(robot, backendMode)) continue;
      visible.add(robot.id);
      let marker = markers.current[robot.id];
      if (!marker) {
        const element = document.createElement("button");
        element.className = "robot-map-marker";
        element.dataset.robot = robot.id;
        for (const name of [
          "marker-halo",
          "marker-heading",
          "marker-core",
          "marker-name",
          "marker-speed",
        ]) {
          const child = document.createElement("span");
          child.className = name;
          element.appendChild(child);
        }
        element.addEventListener("click", (event) => {
          event.stopPropagation();
          useGcs.getState().selectRobot(robot.id);
        });
        marker = new maplibregl.Marker({ element })
          .setLngLat(robot.position)
          .addTo(instance);
        markers.current[robot.id] = marker;
      }
      marker.setLngLat(robot.position);
      const element = marker.getElement();
      element.style.setProperty("--marker", robot.color);
      element.classList.toggle(
        "marker-stale",
        backendMode && robot.freshness !== "FRESH",
      );
      element.classList.toggle(
        "selected",
        robot.id === useGcs.getState().selectedId,
      );
      element.setAttribute("aria-label", tr(`Select ${robot.name} on map`));
      // Same icon as the fleet table; the wedge around it shows the heading.
      const core = element.querySelector<HTMLElement>(".marker-core")!;
      if (core.dataset.type !== robot.type) {
        core.dataset.type = robot.type;
        core.innerHTML = vehicleIconMarkup(robot.type);
      }
      applyHeading(element, robot, instance.getBearing());
      const label = element.querySelector<HTMLElement>(".marker-name")!;
      label.textContent = robot.name + (robot.simulated ? " · SIM" : "");
      label.appendChild(document.createElement("i"));
      const speed = element.querySelector<HTMLElement>(".marker-speed")!;
      const alt = snapshotAlt(robot.id);
      speed.textContent =
        (robot.speed === undefined ? "—" : `${robot.speed.toFixed(1)} m/s`) +
        (robot.type === "UAV" && alt !== undefined
          ? ` · ${alt.toFixed(0)} m`
          : "");
    }
    for (const [id, marker] of Object.entries(markers.current)) {
      if (!visible.has(id)) {
        marker.remove();
        delete markers.current[id];
      }
    }
  }, [ready, robots, tr, backendMode]);
  useEffect(() => {
    if (!ready || !map.current) return;
    const instance = map.current;
    const source = instance.getSource("route") as GeoJSONSource;
    const selectedColor =
      robots.find((robot) => robot.id === selectedId)?.color ?? "#b5ed75";
    const updateRoute = (points: typeof waypoints) =>
      source.setData({
        type: "FeatureCollection",
        features:
          points.length >= 2
            ? [
                {
                  type: "Feature",
                  properties: { color: selectedColor, robotId: selectedId },
                  geometry: {
                    type: "LineString",
                    coordinates: points.map((p) => [p.lng, p.lat]),
                  },
                },
              ]
            : [],
      });
    updateRoute(backendMode && !planning ? [] : waypoints);
    const waypointMarkers = (backendMode && !planning ? [] : waypoints).map(
      (p, i) => {
        const el = document.createElement("span");
        el.className = "waypoint-marker";
        el.dataset.robot = selectedId;
        el.style.setProperty("--marker", selectedColor);
        el.textContent = String(i + 1);
        el.classList.toggle("draggable", planning && editable);
        el.classList.toggle(
          "invalid-waypoint",
          validationIssues.some(
            (issue) => issue.itemIndex === i && issue.severity === 2,
          ),
        );
        el.setAttribute("aria-label", tr(`Move waypoint ${i + 1}`));
        el.title = tr("Drag to move · arrow keys to adjust");
        if (planning && editable) {
          el.setAttribute("role", "button");
          el.tabIndex = 0;
        }
        el.addEventListener("click", (e) => e.stopPropagation());
        const marker = new maplibregl.Marker({
          element: el,
          draggable: planning && editable,
        })
          .setLngLat([p.lng, p.lat])
          .addTo(instance);
        const commit = (lng: number, lat: number) => {
          const state = useGcs.getState();
          if (!editable || ["running", "paused"].includes(state.missionState))
            return;
          if (
            !backendMode &&
            (Math.abs(lng - CENTER[0]) > 0.008 ||
              Math.abs(lat - CENTER[1]) > 0.006)
          ) {
            marker.setLngLat([p.lng, p.lat]);
            updateRoute(state.waypoints);
            setDragNotice("Waypoint is outside the simulator geofence.");
            return;
          }
          setDragNotice("");
          state.setWaypoints(
            state.waypoints.map((w) =>
              w.id === p.id ? { ...w, lng, lat } : w,
            ),
          );
        };
        marker.on("drag", () => {
          const point = marker.getLngLat();
          updateRoute(
            useGcs
              .getState()
              .waypoints.map((w) =>
                w.id === p.id ? { ...w, lng: point.lng, lat: point.lat } : w,
              ),
          );
        });
        marker.on("dragend", () => {
          const point = marker.getLngLat();
          commit(point.lng, point.lat);
        });
        el.addEventListener("keydown", (event) => {
          if (
            !planning ||
            !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
              event.key,
            )
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const amount = event.shiftKey ? 0.0001 : 0.00002;
          commit(
            p.lng +
              (event.key === "ArrowRight"
                ? amount
                : event.key === "ArrowLeft"
                  ? -amount
                  : 0),
            p.lat +
              (event.key === "ArrowUp"
                ? amount
                : event.key === "ArrowDown"
                  ? -amount
                  : 0),
          );
        });
        return marker;
      },
    );
    return () => waypointMarkers.forEach((m) => m.remove());
  }, [
    waypoints,
    ready,
    planning,
    tr,
    backendMode,
    editable,
    validationIssues,
    robots,
    selectedId,
  ]);
  const basemap = basemapOf(layer);
  useEffect(() => {
    if (!ready || !map.current || !backendMode) return;
    setBasemap(map.current, basemap);
  }, [ready, backendMode, basemap]);
  useEffect(() => {
    if (!ready) return;
    Object.entries(markers.current).forEach(([id, marker]) =>
      marker.getElement().classList.toggle("selected", id === selectedId),
    );
  }, [selectedId, ready]);
  useEffect(() => {
    if (!ready || !map.current) return;
    const instance = map.current;
    const rotate = () => {
      for (const robot of robots) {
        const el = markers.current[robot.id]?.getElement();
        if (el) applyHeading(el, robot, instance.getBearing());
      }
    };
    instance.on("rotate", rotate);
    return () => {
      instance.off("rotate", rotate);
    };
  }, [ready, robots]);
  useEffect(() => {
    if (!ready || backendMode) return;
    robots
      .filter(
        (r) => r.status === "online" && r.speed !== undefined && r.speed > 0,
      )
      .forEach((r, i) => {
        const t = tick * 0.025;
        markers.current[r.id]?.setLngLat([
          r.position[0] + Math.sin(t) * 0.00035,
          r.position[1] + Math.sin(t * 0.7 + i) * 0.00025,
        ]);
      });
  }, [tick, ready, robots, backendMode]);
  useEffect(() => {
    if (!ready || !map.current) return;
    const instance = map.current;
    instance.getCanvas().style.cursor = planning && adding ? "crosshair" : "";
    const handler = (e: maplibregl.MapMouseEvent) => {
      if (!planning || !adding || !editable) return;
      const state = useGcs.getState();
      if (state.waypoints.length >= 100) return;
      if (backendMode) {
        appendConfiguredWaypoint(state.selectedId, e.lngLat.lng, e.lngLat.lat);
        return;
      }
      state.setWaypoints([
        ...state.waypoints,
        {
          id: crypto.randomUUID(),
          lng: e.lngLat.lng,
          lat: e.lngLat.lat,
          speed: 1.2,
        },
      ]);
    };
    instance.on("click", handler);
    return () => {
      instance.off("click", handler);
    };
  }, [planning, adding, ready, editable, backendMode]);
  const swarmState = useSwarm();
  const swarmBackend = useBackend();
  const swarmPreview = useMemo(() => {
    if (!swarm) return [];
    if (swarmState.running) return swarmState.routes;
    try {
      return planSwarm(swarmState, swarmBackend).routes;
    } catch {
      return [];
    }
  }, [swarm, swarmState, swarmBackend]);
  useEffect(() => {
    if (!ready || !map.current || !swarm) return;
    const instance = map.current;
    instance.getCanvas().style.cursor = swarmState.running ? "" : "crosshair";
    const click = (e: maplibregl.MapMouseEvent) => {
      const t = useSwarm.getState();
      if (t.running) return;
      const p: [number, number] = [e.lngLat.lat, e.lngLat.lng];
      if (t.behaviour === "coverage" && t.drawing)
        t.patch({ area: [...t.area, p] });
      else if (t.behaviour === "formation" || t.behaviour === "rendezvous")
        setSwarmGoal(p);
    };
    instance.on("click", click);
    return () => {
      instance.off("click", click);
      instance.getCanvas().style.cursor = "";
    };
  }, [ready, swarm, swarmState.running]);
  useEffect(() => {
    if (!ready || !map.current || !swarm) return;
    const instance = map.current;
    const features: GeoJSON.Feature[] = [];
    const colors = [
      "#a855f7",
      "#22c55e",
      "#38bdf8",
      "#f97316",
      "#e879f9",
      "#facc15",
      "#fb7185",
      "#2dd4bf",
    ];
    const pointFeature = (
      at: [number, number],
      label: string,
      color: string,
      drag?: { kind: "area" | "target"; index: number },
    ) =>
      features.push({
        type: "Feature",
        properties: { label, color, drag },
        geometry: { type: "Point", coordinates: [at[1], at[0]] },
      });
    if (swarmState.behaviour === "coverage" && swarmState.area.length) {
      const ring = swarmState.area.map(([lat, lon]) => [lon, lat]);
      if (ring.length >= 2)
        features.push({
          type: "Feature",
          properties: { color: "#f5a524" },
          geometry:
            ring.length >= 3
              ? { type: "Polygon", coordinates: [[...ring, ring[0]]] }
              : { type: "LineString", coordinates: ring },
        });
      swarmState.area.forEach((p, i) =>
        pointFeature(p, String(i + 1), "#f5a524", { kind: "area", index: i }),
      );
    }
    if (
      swarmState.target &&
      (swarmState.behaviour === "formation" ||
        swarmState.behaviour === "rendezvous")
    )
      goalPoints(swarmState).forEach((g, i) =>
        pointFeature(g.at, tr(g.label), "#f5a524", {
          kind: "target",
          index: i,
        }),
      );
    swarmPreview.forEach((r, i) => {
      const color =
        robots.find((x) => x.id === r.id)?.color ?? colors[i % colors.length];
      features.push({
        type: "Feature",
        properties: { color },
        geometry: {
          type: "LineString",
          coordinates: r.path.map(([lat, lon]) => [lon, lat]),
        },
      });
      r.path
        .slice(1)
        .forEach((p, j) =>
          pointFeature(
            p,
            j === 0 || j === r.path.length - 2
              ? `${swarmBackend.registry[r.id]?.displayName || r.id} ${j + 1}`
              : "",
            color,
          ),
        );
    });
    // Slot rings (GUI review I): where each robot will stand, with a thin line from its start.
    const rings: {
      at: [number, number];
      text: string;
      color: string;
      dx?: number;
    }[] = [];
    if (!swarmState.running) {
      swarmPreview.forEach((r, i) => {
        const color =
          robots.find((x) => x.id === r.id)?.color ?? colors[i % colors.length];
        const slot =
          swarmState.behaviour === "coverage" ? r.path[1] : r.path.at(-1);
        if (!slot || !r.path[0]) return;
        features.push({
          type: "Feature",
          properties: { color, thin: true },
          geometry: {
            type: "LineString",
            coordinates: [r.path[0], slot].map(([lat, lon]) => [lon, lat]),
          },
        });
        rings.push({
          at: slot,
          text: String(swarmState.ids.indexOf(r.id) + 1),
          color,
        });
      });
      const at = swarmState.scoutIds.length
        ? scoutPoint(swarmState, (id) => {
            const q = swarmBackend.snapshots[id]?.state?.position;
            return q ? [q.latitudeDeg, q.longitudeDeg] : undefined;
          })
        : undefined;
      if (at)
        swarmState.scoutIds.forEach((scout, i) => {
          const from = swarmBackend.snapshots[scout]?.state?.position;
          const color = robots.find((x) => x.id === scout)?.color ?? "#38bdf8";
          if (from)
            features.push({
              type: "Feature",
              properties: { color, thin: true },
              geometry: {
                type: "LineString",
                coordinates: [
                  [from.longitudeDeg, from.latitudeDeg],
                  [at[1], at[0]],
                ],
              },
            });
          rings.push({ at, text: `S${i + 1}`, color, dx: i * 30 });
        });
    }
    if (swarmState.behaviour === "follow") {
      const p = swarmBackend.snapshots[swarmState.leaderId]?.state?.position;
      if (p)
        pointFeature([p.latitudeDeg, p.longitudeDeg], tr("Leader"), "#f5a524");
    }
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features,
    };
    const source = instance.getSource("swarm-plan") as
      GeoJSONSource | undefined;
    if (source) source.setData(data);
    else if (instance.isStyleLoaded()) {
      instance.addSource("swarm-plan", { type: "geojson", data });
      instance.addLayer({
        id: "swarm-area",
        type: "fill",
        source: "swarm-plan",
        filter: ["==", "$type", "Polygon"],
        paint: { "fill-color": "#f5a524", "fill-opacity": 0.16 },
      });
      instance.addLayer({
        id: "swarm-path",
        type: "line",
        source: "swarm-plan",
        filter: ["!=", "$type", "Point"],
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["case", ["==", ["get", "thin"], true], 1.2, 3],
          "line-dasharray": [2, 2],
        },
      });
      instance.addLayer({
        id: "swarm-slot",
        type: "circle",
        source: "swarm-plan",
        filter: ["==", "$type", "Point"],
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": 5,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#fff",
        },
      });
    }
    // Raster styles have no glyph source; use the Team map's DOM marker approach.
    const labels = features.flatMap((feature) => {
      if (feature.geometry.type !== "Point" || !feature.properties?.label)
        return [];
      // Operator points live in their own effect so telemetry never rebuilds them mid-drag.
      if (feature.properties.drag) return [];
      const el = document.createElement("span");
      el.className = "swarm-map-label";
      el.textContent = String(feature.properties.label);
      return [
        new maplibregl.Marker({ element: el, offset: [0, 16] })
          .setLngLat(feature.geometry.coordinates as [number, number])
          .addTo(instance),
      ];
    });
    const ringMarks = rings.map(({ at, text, color, dx = 0 }) => {
      const el = document.createElement("span");
      el.className = "swarm-slot-ring";
      el.style.borderColor = color;
      el.style.color = color;
      el.textContent = text;
      return new maplibregl.Marker({ element: el, offset: [dx, 0] })
        .setLngLat([at[1], at[0]])
        .addTo(instance);
    });
    return () => {
      labels.forEach((label) => label.remove());
      ringMarks.forEach((m) => m.remove());
    };
  }, [ready, swarm, swarmState, swarmBackend, swarmPreview, robots, tr]);
  // Swarm area vertices and goal: draggable until the swarm runs.
  const swarmArea = useSwarm((x) => x.area);
  const swarmTarget = useSwarm((x) => x.target);
  const swarmBehaviour = useSwarm((x) => x.behaviour);
  const swarmWaypoints = useSwarm((x) => x.waypoints);
  const swarmMeetMode = useSwarm((x) => x.meetMode);
  const swarmIsRunning = useSwarm((x) => x.running);
  useEffect(() => {
    if (!ready || !map.current || !swarm) return;
    const instance = map.current;
    const points: { at: [number, number]; label: string; area: number }[] = [];
    if (swarmBehaviour === "coverage")
      swarmArea.forEach((at, i) =>
        points.push({ at, label: String(i + 1), area: i }),
      );
    else
      goalPoints({
        behaviour: swarmBehaviour,
        meetMode: swarmMeetMode,
        target: swarmTarget,
        waypoints: swarmWaypoints,
      }).forEach((g, i) =>
        points.push({ at: g.at, label: tr(g.label), area: -1 - i }),
      );
    const marks = points.map((pt) => {
      const el = document.createElement("span");
      el.className = "swarm-map-label";
      el.textContent = pt.label;
      el.setAttribute(
        "aria-label",
        pt.area < 0
          ? tr("Swarm target")
          : `${tr("Swarm area point")} ${pt.area + 1}`,
      );
      if (!swarmIsRunning) {
        el.classList.add("map-point-draggable");
        el.title = tr("Drag to move");
        el.addEventListener("click", (e) => e.stopPropagation());
      }
      const marker = new maplibregl.Marker({
        element: el,
        draggable: !swarmIsRunning,
      })
        .setLngLat([pt.at[1], pt.at[0]])
        .addTo(instance);
      marker.on("dragend", () => {
        const t = useSwarm.getState();
        if (t.running) return;
        const { lat, lng } = marker.getLngLat();
        if (pt.area < 0) moveSwarmWaypoint(-1 - pt.area, [lat, lng]);
        else
          t.patch({
            area: t.area.map((a, i) => (i === pt.area ? [lat, lng] : a)),
          });
      });
      return marker;
    });
    return () => marks.forEach((m) => m.remove());
  }, [
    ready,
    swarm,
    swarmArea,
    swarmTarget,
    swarmBehaviour,
    swarmWaypoints,
    swarmMeetMode,
    swarmIsRunning,
    tr,
  ]);
  // Team page: search-area polygon, vertex clicks and detection markers.
  const teamArea = useTeam((s) => s.area);
  const teamDrawing = useTeam((s) => s.drawing);
  const teamDetections = useTeam((s) => s.detections);
  const detectionMarkers = useRef<Record<string, maplibregl.Marker>>({});
  useEffect(() => {
    if (!ready || !map.current || !team) return;
    const instance = map.current;
    instance.getCanvas().style.cursor = teamDrawing ? "crosshair" : "";
    const handler = (e: maplibregl.MapMouseEvent) => {
      const t = useTeam.getState();
      if (t.drawing && !t.started)
        t.patch({ area: [...t.area, [e.lngLat.lat, e.lngLat.lng]] });
      else if (!t.drawing && t.mode === "known")
        addPin(e.lngLat.lat, e.lngLat.lng).catch(() => undefined);
    };
    instance.on("click", handler);
    return () => {
      instance.off("click", handler);
    };
  }, [ready, team, teamDrawing]);
  useEffect(() => {
    if (!ready || !map.current || !team) return;
    const instance = map.current;
    const ring = teamArea.map(([lat, lon]) => [lon, lat]);
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: ring.length
        ? [
            {
              type: "Feature",
              properties: {},
              geometry:
                ring.length > 2
                  ? { type: "Polygon", coordinates: [[...ring, ring[0]]] }
                  : { type: "LineString", coordinates: ring },
            },
          ]
        : [],
    };
    const source = instance.getSource("team-area") as GeoJSONSource | undefined;
    if (source) source.setData(data);
    else if (instance.isStyleLoaded()) {
      instance.addSource("team-area", { type: "geojson", data });
      instance.addLayer({
        id: "team-area-fill",
        type: "fill",
        source: "team-area",
        filter: ["==", "$type", "Polygon"],
        paint: { "fill-color": "#f5a524", "fill-opacity": 0.2 },
      });
      instance.addLayer({
        id: "team-area-line",
        type: "line",
        source: "team-area",
        paint: { "line-color": "#f5a524", "line-width": 2 },
      });
    }
  }, [ready, team, teamArea]);
  const teamStarted = useTeam((s) => s.started);
  // Search-area vertices: draggable until the team starts (order is kept).
  useEffect(() => {
    if (!ready || !map.current || !team) return;
    const marks = teamArea.map(([lat, lon], i) => {
      const el = document.createElement("span");
      el.className = "map-vertex";
      el.textContent = String(i + 1);
      el.setAttribute("aria-label", `${tr("Search area point")} ${i + 1}`);
      el.addEventListener("click", (e) => e.stopPropagation());
      const marker = new maplibregl.Marker({
        element: el,
        draggable: !teamStarted,
      })
        .setLngLat([lon, lat])
        .addTo(map.current!);
      if (!teamStarted) {
        el.classList.add("map-point-draggable");
        el.title = tr("Drag to move");
        marker.on("dragend", () => {
          const t = useTeam.getState();
          if (t.started) return;
          const { lat: la, lng } = marker.getLngLat();
          t.patch({
            area: t.area.map((a, j) => (j === i ? [la, lng] : a)),
          });
        });
      }
      return marker;
    });
    return () => marks.forEach((m) => m.remove());
  }, [ready, team, teamArea, teamStarted, tr]);
  const targetProposals = useTeam((s) => s.proposals);
  useEffect(() => {
    if (!ready || !map.current || !team) return;
    const refs = detectionMarkers.current;
    // Detections and pins, plus the "point:lat,lon" targets of go_to cards.
    const marks = [
      ...teamDetections.map((d) => ({ ...d, target: false })),
      ...targetProposals.flatMap((p) => {
        const at = pointTarget(p.args.target);
        return at
          ? [
              {
                id: `target:${at}`,
                lat: at[0],
                lon: at[1],
                label: "target",
                target: true,
              },
            ]
          : [];
      }),
    ];
    for (const d of marks) {
      const pin = d.id.startsWith("pin-");
      const old = refs[d.id];
      if (old) {
        // Pins move only while the team is not running.
        old.setDraggable(pin && !teamStarted);
        old
          .getElement()
          .classList.toggle("map-point-draggable", pin && !teamStarted);
        old.setLngLat([d.lon, d.lat]);
        continue;
      }
      const el = document.createElement("span");
      el.className = d.target ? "team-detection team-target" : "team-detection";
      el.title = d.label;
      el.textContent = d.target ? "◎" : d.id.startsWith("pin-") ? "P" : "!";
      el.addEventListener("click", (e) => e.stopPropagation());
      const mk = new maplibregl.Marker({
        element: el,
        draggable: pin && !teamStarted,
      })
        .setLngLat([d.lon, d.lat])
        .addTo(map.current);
      el.classList.toggle("map-point-draggable", pin && !teamStarted);
      if (pin)
        mk.on("dragend", () => {
          const t = useTeam.getState();
          const { lat, lng } = mk.getLngLat();
          if (t.started) return;
          t.patch({
            detections: t.detections.map((x) =>
              x.id === d.id ? { ...x, lat, lon: lng } : x,
            ),
          });
        });
      refs[d.id] = mk;
    }
    for (const [id, mk] of Object.entries(refs))
      if (!marks.some((d) => d.id === id)) {
        mk.remove();
        delete refs[id];
      }
  }, [ready, team, teamDetections, targetProposals, teamStarted]);
  // GUI review O: a clicked detection card flies the map there; its red marker is highlighted.
  const detectionFocus = useTeam((s) => s.focus);
  useEffect(() => {
    if (!ready || !map.current || !detectionFocus) return;
    const d = useTeam
      .getState()
      .detections.find((x) => x.id === detectionFocus.id);
    if (!d) return;
    map.current.flyTo({
      center: [d.lon, d.lat],
      zoom: Math.max(map.current.getZoom(), 17),
    });
    for (const [id, mk] of Object.entries(detectionMarkers.current))
      mk.getElement().classList.toggle("selected", id === d.id);
  }, [ready, detectionFocus]);
  // Team page: the map agent's grid (UAV-seen ground, obstacles) and A* routes of go_to cards.
  const teamMap = useTeam((s) => s.map);
  // Explore: the operator starts from a blank map; only what the team's sensors
  // report (UAV-seen ground, obstacles, detections) gets drawn on it.
  const teamBlank = useTeam(
    (s) => team && backendMode && s.started && s.mode === "explore",
  );
  useEffect(() => {
    if (!ready || !map.current) return;
    const instance = map.current;
    container.current?.classList.toggle("team-blank", teamBlank);
    if (
      !instance.getLayer(GEOGRAPHIC_LAYER) ||
      !instance.getLayer(SATELLITE_LAYER_ID)
    )
      return;
    if (teamBlank) {
      instance.setLayoutProperty(GEOGRAPHIC_LAYER, "visibility", "none");
      instance.setLayoutProperty(SATELLITE_LAYER_ID, "visibility", "none");
    } else setBasemap(instance, basemapOf(useGcs.getState().mapLayer));
  }, [ready, teamBlank]);
  const teamProposals = useTeam((s) => s.proposals);
  useEffect(() => {
    if (!ready || !map.current || !team || !teamMap?.rows) return;
    const instance = map.current;
    if (!instance.isStyleLoaded()) return;
    const { rows, cols, cells } = teamMap;
    const canvas = document.createElement("canvas");
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext("2d");
    if (!ctx || cells.length !== rows * cols) return;
    const img = ctx.createImageData(cols, rows);
    // 0 unknown (clear), 1 seen free, 2 blocked; row 0 is the south edge.
    const rgba = [
      [0, 0, 0, 0],
      [56, 189, 248, 110],
      [239, 68, 68, 150],
    ];
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) {
        const c = rgba[cells[i * cols + j]] ?? rgba[0];
        img.data.set(c, ((rows - 1 - i) * cols + j) * 4);
      }
    ctx.putImageData(img, 0, 0);
    const { north: n, south: s, east: e, west: w } = teamMap;
    const coordinates: [
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ] = [
      [w, n],
      [e, n],
      [e, s],
      [w, s],
    ];
    const url = canvas.toDataURL();
    const grid = instance.getSource("team-grid") as
      maplibregl.ImageSource | undefined;
    if (grid) grid.updateImage({ url, coordinates });
    else {
      instance.addSource("team-grid", { type: "image", url, coordinates });
      instance.addLayer({
        id: "team-grid",
        type: "raster",
        source: "team-grid",
        paint: { "raster-resampling": "nearest", "raster-fade-duration": 0 },
      });
    }
    const obstacles: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: teamMap.obstacles.map((o) => {
        const ring = o.points.map((p) => [p.lon, p.lat]);
        return {
          type: "Feature",
          properties: { id: o.id },
          geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] },
        };
      }),
    };
    const src = instance.getSource("team-obstacles") as
      GeoJSONSource | undefined;
    if (src) src.setData(obstacles);
    else {
      instance.addSource("team-obstacles", {
        type: "geojson",
        data: obstacles,
      });
      instance.addLayer({
        id: "team-obstacles-line",
        type: "line",
        source: "team-obstacles",
        paint: { "line-color": "#ef4444", "line-width": 2 },
      });
    }
  }, [ready, team, teamMap]);
  // GUI review M: the plan card under the pointer is previewed as dashed routes in robot colours.
  const planOptions = useTeam((s) => s.options);
  const previewId = useTeam((s) => s.previewOption);
  const selectedPlan = useTeam((s) => s.selectedOption);
  const previewProposals = useMemo(
    () =>
      previewId && previewId !== selectedPlan
        ? (planOptions.find((o) => o.id === previewId)?.proposals ?? [])
        : [],
    [planOptions, previewId, selectedPlan],
  );
  useEffect(() => {
    if (!ready || !map.current || !team) return;
    const instance = map.current;
    const colorOf = (id: string) =>
      robots.find((r) => r.id === id)?.color ?? "#a855f7";
    const posOf = (id: string): [number, number] | undefined => {
      const q = useBackend.getState().snapshots[id]?.state?.position;
      return q ? [q.latitudeDeg, q.longitudeDeg] : undefined;
    };
    const items = [
      ...teamProposals
        .filter((p) => p.state !== "error")
        .map((p) => ({
          tool: p.tool,
          robotId: p.robotId,
          args: p.args,
          route: p.route,
          sent: p.state !== "pending",
        })),
      ...previewProposals.map((k) => ({
        tool: k.tool,
        robotId: k.robotId,
        args: (k.args ?? {}) as Record<string, unknown>,
        route: undefined,
        sent: false,
      })),
    ];
    const routes: GeoJSON.Feature[] = [];
    const shapes: GeoJSON.Feature[] = [];
    for (const it of items) {
      const color = colorOf(it.robotId);
      const geo = geoOf(it, posOf(it.robotId), teamDetections);
      const route = it.route ?? geo.route;
      if (route.length > 1)
        routes.push({
          type: "Feature",
          properties: { sent: it.sent, color },
          geometry: {
            type: "LineString",
            coordinates: route.map(([lat, lon]) => [lon, lat]),
          },
        });
      if (geo.area.length >= 3) {
        const ring = geo.area.map(([lat, lon]) => [lon, lat]);
        shapes.push({
          type: "Feature",
          properties: { color },
          geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] },
        });
      }
      if (geo.goal)
        shapes.push({
          type: "Feature",
          properties: { color },
          geometry: { type: "Point", coordinates: [geo.goal[1], geo.goal[0]] },
        });
    }
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: routes,
    };
    const shapeData: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: shapes,
    };
    const source = instance.getSource("team-routes") as
      GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
      (instance.getSource("team-plan-shapes") as GeoJSONSource).setData(
        shapeData,
      );
    } else if (instance.isStyleLoaded()) {
      instance.addSource("team-routes", { type: "geojson", data });
      instance.addSource("team-plan-shapes", {
        type: "geojson",
        data: shapeData,
      });
      instance.addLayer({
        id: "team-plan-area",
        type: "fill",
        source: "team-plan-shapes",
        filter: ["==", "$type", "Polygon"],
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.14 },
      });
      instance.addLayer({
        id: "team-plan-area-line",
        type: "line",
        source: "team-plan-shapes",
        filter: ["==", "$type", "Polygon"],
        paint: { "line-color": ["get", "color"], "line-width": 2 },
      });
      instance.addLayer({
        id: "team-plan-goal",
        type: "circle",
        source: "team-plan-shapes",
        filter: ["==", "$type", "Point"],
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": 7,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#fff",
        },
      });
      instance.addLayer({
        id: "team-routes-pending",
        type: "line",
        source: "team-routes",
        filter: ["==", ["get", "sent"], false],
        paint: {
          "line-color": ["get", "color"],
          "line-width": 3,
          "line-dasharray": [2, 1.5],
        },
      });
      instance.addLayer({
        id: "team-routes-sent",
        type: "line",
        source: "team-routes",
        filter: ["==", ["get", "sent"], true],
        paint: { "line-color": ["get", "color"], "line-width": 3 },
      });
    }
  }, [ready, team, teamProposals, previewProposals, teamDetections, robots]);
  // GUI review H: step numbers (1, 2, ... following `after`) at the start of each pending or running task.
  const stepMarkers = useRef<maplibregl.Marker[]>([]);
  useEffect(() => {
    stepMarkers.current.forEach((m) => m.remove());
    stepMarkers.current = [];
    if (!ready || !map.current || !team) return;
    const live = teamProposals.filter(
      (p) => p.sendable && (p.state === "pending" || p.state === "sending"),
    );
    if (live.length < 2) return;
    const steps = stepNumbers(live);
    for (const p of live) {
      const q = useBackend.getState().snapshots[p.robotId]?.state?.position;
      const at =
        p.route?.[0] ?? (q ? [q.latitudeDeg, q.longitudeDeg] : undefined);
      if (!at) continue;
      const el = document.createElement("span");
      el.className = "team-step-number";
      el.style.background =
        robots.find((r) => r.id === p.robotId)?.color ?? "#a855f7";
      el.textContent = String(steps.get(p) ?? 1);
      stepMarkers.current.push(
        new maplibregl.Marker({ element: el, offset: [14, -14] })
          .setLngLat([at[1], at[0]])
          .addTo(map.current),
      );
    }
    return () => {
      stepMarkers.current.forEach((m) => m.remove());
      stepMarkers.current = [];
    };
  }, [ready, team, teamProposals, robots]);
  useEffect(() => {
    if (!ready || !map.current) return;
    const light = theme === "light";
    const paints: [
      string,
      Parameters<LibreMap["setPaintProperty"]>[1],
      string,
    ][] = [
      [
        "background",
        "background-color",
        light ? "#e2eadc" : layer === "blueprint" ? "#18232c" : "#19211e",
      ],
      [
        "buildings",
        "fill-color",
        light
          ? layer === "blueprint"
            ? "#b6cbd5"
            : "#c1ceb9"
          : layer === "blueprint"
            ? "#304450"
            : "#323d35",
      ],
      ["buildings", "fill-outline-color", light ? "#98ad8e" : "#465146"],
      ["water", "fill-color", light ? "#b7d8e1" : "#14282c"],
      ["parks", "fill-color", light ? "#b7d0a7" : "#243b2b"],
      ["roads", "line-color", light ? "#f5f4e9" : "#242d28"],
      ["road-case", "line-color", light ? "#bdc7b4" : "#39423b"],
      ["route", "line-color", light ? "#4d7e25" : "#b5ed75"],
    ];
    (backendMode ? paints.filter(([id]) => id === "route") : paints).forEach(
      ([id, property, value]) =>
        map.current?.getLayer(id) &&
        map.current.setPaintProperty(id, property, value),
    );
    if (backendMode && map.current.getLayer(SATELLITE_LAYER_ID)) {
      map.current.setPaintProperty(
        SATELLITE_LAYER_ID,
        "raster-brightness-max",
        light ? 1 : 0.92,
      );
    }
    if (backendMode && map.current.getLayer(GEOGRAPHIC_LAYER)) {
      map.current.setPaintProperty(
        GEOGRAPHIC_LAYER,
        "raster-saturation",
        light ? 0 : -0.25,
      );
      map.current.setPaintProperty(
        GEOGRAPHIC_LAYER,
        "raster-brightness-max",
        light ? 1 : 0.86,
      );
    }
  }, [layer, ready, theme, backendMode]);
  // The indoor tile grid covers the map; MapLibre stays mounted so switching back is instant.
  const mapType = useGcs((s) => s.mapType);
  // SLAM = live per-robot maps (Multi-robot Team only); Indoor map = the merged map.
  const slam = mapType === "slam" && backendMode && team;
  const merged = mapType === "indoor" && backendMode && (workspace || team);
  const indoor = slam || merged;
  // Draw map: satellite map on the left, the robots' live SLAM maps on the right.
  const draw = mapType === "draw" && backendMode && workspace;
  const focusRobot = (id: string) => {
    useGcs.getState().selectRobot(id);
    const robot = robots.find((r) => r.id === id);
    if (robot && hasMapPosition(robot, backendMode))
      map.current?.jumpTo({ center: robot.position });
  };
  // GUI review P: show or hide whole groups of maplibre layers. Layers are added lazily, so re-apply
  // when the style changes; the value check keeps this from looping.
  const hiddenKey = LAYER_KEYS.filter((k) => !shown[k]).join(",");
  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance) return;
    const hidden = new Set(hiddenKey.split(","));
    const apply = () => {
      for (const key of LAYER_KEYS)
        for (const id of LAYER_IDS[key] ?? []) {
          if (!instance.getLayer(id)) continue;
          const want = hidden.has(key) ? "none" : "visible";
          if (instance.getLayoutProperty(id, "visibility") !== want)
            instance.setLayoutProperty(id, "visibility", want);
        }
      // What maplibre really hides now (tests and support read this).
      if (mapContainer.current)
        mapContainer.current.dataset.hiddenMapLayers = LAYER_KEYS.flatMap((k) =>
          (LAYER_IDS[k] ?? []).filter(
            (id) =>
              instance.getLayer(id) &&
              instance.getLayoutProperty(id, "visibility") === "none",
          ),
        ).join(",");
    };
    apply();
    instance.on("styledata", apply);
    return () => {
      instance.off("styledata", apply);
    };
  }, [ready, hiddenKey]);
  return (
    <div
      ref={mapContainer}
      className={`map-shell ${backendMode ? "geographic-map" : ""} ${indoor ? "indoor-active" : ""} ${draw ? "draw-active" : ""} ${shown.robots ? "" : "hide-robots"} ${shown.detections ? "" : "hide-detections"}`}
    >
      <div
        ref={container}
        className="map-canvas"
        data-map-moving={tracking.moving}
        aria-label={tr(
          backendMode
            ? "Geographic robot map"
            : "Interactive simulated campus map",
        )}
      />
      {(slam || draw) && <IndoorTiles narrow={!!draw} />}
      {merged && (
        <div className="indoor-tiles">
          <SwarmIndoorMap mode="view" />
        </div>
      )}
      {error && !indoor && (
        <div className="map-error">
          <MapIcon />
          <strong>{tr("Map needs WebGL")}</strong>
          <span>
            {tr(
              "Enable hardware acceleration to view the campus map. Fleet and mission tools remain available.",
            )}
          </span>
        </div>
      )}
      {backendMode && (!tracking.valid || basemapError) && (
        <div className="map-gps-notice" role="status">
          {tr(
            basemapError
              ? "Basemap unavailable · check map server or internet connection"
              : "GPS unavailable · map follow paused",
          )}
        </div>
      )}
      {dragNotice && (
        <div className="map-drag-notice" role="status">
          {tr(dragNotice)}
          <button
            onClick={() => setDragNotice("")}
            aria-label={tr("Dismiss notification")}
          >
            ×
          </button>
        </div>
      )}
      <div className="map-top">
        <span className="map-location">
          <span className="dot green" />
          {backendMode
            ? (tracking.target?.name ?? tr("Backend map"))
            : tr("ANSL Research Campus")}{" "}
          <span className="map-separator">/</span>
          {backendMode ? "WGS84" : tr("Daejeon, KR")}
        </span>
        {!backendMode && <span className="map-tag">{tr("SIMULATED MAP")}</span>}
      </div>
      {planning && editable && (
        <div className="map-plan-tools">
          <button
            className={adding ? "button primary" : "button"}
            onClick={() => setAdding(!adding)}
          >
            <MousePointer2 size={14} />
            {adding ? tr("Click map to add waypoint") : tr("Add waypoints")}
          </button>
          <span>
            {adding
              ? tr("Inside dashed geofence · max 100 points")
              : tr("Drag numbered waypoints to move · scroll to zoom")}
          </span>
        </div>
      )}
      {backendMode && (workspace || team) && <CameraStrip />}
      {workspace && (
        <MapWorkspacePanels mapContainer={mapContainer} onFocus={focusRobot} />
      )}
      {!workspace && backendMode && (
        <div className="map-cards-dock">
          <MapRobotCards robots={robots} onFocus={focusRobot} />
        </div>
      )}
      <div className="map-controls">
        <button
          title={tr("Zoom in")}
          aria-label={tr("Zoom in")}
          onClick={() => map.current?.zoomIn()}
        >
          <Plus size={17} />
        </button>
        <button
          title={tr("Zoom out")}
          aria-label={tr("Zoom out")}
          onClick={() => map.current?.zoomOut()}
        >
          <Minus size={17} />
        </button>
        <span />
        <button
          title={tr("Center selected robot")}
          aria-label={tr("Center selected robot")}
          disabled={!tracking.valid}
          onClick={tracking.recenter}
        >
          <Crosshair size={17} />
        </button>
        <button
          title={tr("Follow selected robot")}
          aria-label={tr("Follow selected robot")}
          aria-pressed={tracking.following}
          disabled={!tracking.valid || planning}
          className={tracking.following ? "active" : ""}
          onClick={tracking.toggleFollow}
        >
          <LocateFixed size={17} />
        </button>
        <button
          title={tr("Reset north")}
          aria-label={tr("Reset north")}
          onClick={() => map.current?.resetNorth()}
        >
          <Navigation size={16} />
        </button>
        <span />
        <button
          title={tr("Map layers")}
          aria-label={tr("Map layers")}
          onClick={() => setLayers(!layers)}
          className={layers ? "active" : ""}
        >
          <Layers size={17} />
        </button>
      </div>
      {layers && (
        <div className="layer-menu">
          <b>{tr("MAP STYLE")}</b>
          {backendMode ? (
            <>
              {process.env.NEXT_PUBLIC_MAP_STYLE_URL ? (
                <p className="small">{tr("Self-hosted map")}</p>
              ) : (
                (["street", "satellite"] as const).map((v) => (
                  <button
                    key={v}
                    className={basemap === v ? "selected" : ""}
                    aria-pressed={basemap === v}
                    onClick={() => {
                      setMapLayer(v);
                      setLayers(false);
                    }}
                  >
                    <span className={`layer-swatch ${v}`} />
                    {v === "street" ? tr("Street map") : tr("Satellite")}
                    {basemap === v && <span className="dot green" />}
                  </button>
                ))
              )}
              <p className="small muted">
                {tr("Map area follows the selected robot GPS.")}
              </p>
            </>
          ) : (
            (["terrain", "blueprint"] as const).map((v) => (
              <button
                key={v}
                className={layer === v ? "selected" : ""}
                onClick={() => {
                  setMapLayer(v);
                  setLayers(false);
                }}
              >
                <span className={`layer-swatch ${v}`} />
                {v === "terrain" ? tr("Campus terrain") : tr("Blueprint")}
                {layer === v && <span className="dot green" />}
              </button>
            ))
          )}
          <b className="layer-menu-sep">{tr("MAP LAYERS")}</b>
          {LAYER_KEYS.map((k: LayerKey) => (
            <label key={k} className="layer-check">
              <input
                type="checkbox"
                checked={shown[k]}
                onChange={(e) =>
                  setLayerPref({ ...shown, [k]: e.target.checked })
                }
              />
              {tr(LAYER_LABELS[k])}
            </label>
          ))}
          <small>
            {tr(
              backendMode
                ? "WGS84 · geographic basemap"
                : "Local GeoJSON · no external tiles",
            )}
          </small>
        </div>
      )}
      <div className="map-legend">
        <span>
          <i className="legend-route" />
          {tr("Planned route")}
        </span>
        {backendMode && (
          <span>
            <i className="legend-trail" />
            {tr("Driven path")}
          </span>
        )}
        {!backendMode && (
          <span>
            <i className="legend-fence" />
            {tr("Geofence")}
          </span>
        )}
        <span className="north-indicator">
          {tr("N")}
          <Navigation size={12} />
        </span>
      </div>
      {team && backendMode && <TeamExplain />}
      <div className="map-bottom">
        <span className="mono" data-testid="map-center">
          {tracking.center
            ? coordinateLabel(tracking.center)
            : tr("Waiting for GPS")}
        </span>
        <span>
          {tr(
            backendMode
              ? process.env.NEXT_PUBLIC_MAP_STYLE_URL
                ? "Self-hosted map"
                : basemap === "satellite"
                  ? "Satellite imagery"
                  : process.env.NEXT_PUBLIC_MAP_TILE_URL
                    ? "Configured tile server"
                    : "OpenStreetMap street map"
              : "Schematic campus · WGS84",
          )}
        </span>
      </div>
    </div>
  );
}

/** Closed ring of a circle (radius m) around [lng, lat], for a line layer. */
function circle(
  [lng, lat]: [number, number],
  radiusM: number,
  n = 48,
): [number, number][] {
  const dLat = radiusM / 111_320;
  const dLng = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return [lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)];
  });
}

/** UAV altitude above home from the latest state, if reported. */
function snapshotAlt(id: string) {
  const v = useBackend.getState().snapshots[id]?.state?.vehicle;
  return v?.case === "uav" ? v.value.altitudeRelHomeM : undefined;
}

/** Swarm goal marks: Meet numbers its waypoints (the last is the goal); other modes show one goal. */
function goalPoints(
  t: Pick<
    ReturnType<typeof useSwarm.getState>,
    "behaviour" | "meetMode" | "target" | "waypoints"
  >,
): { at: [number, number]; label: string }[] {
  if (
    !t.target ||
    (t.behaviour !== "formation" && t.behaviour !== "rendezvous")
  )
    return [];
  if (t.behaviour !== "rendezvous" || t.meetMode !== "meet")
    return [{ at: t.target, label: "Goal" }];
  const w = meetWaypoints(t);
  return w.map((at, i) => ({
    at,
    label: i === w.length - 1 ? "Goal" : String(i + 1),
  }));
}
