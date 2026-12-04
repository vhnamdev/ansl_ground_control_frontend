// Basemap styles and sources (vector, OSM raster, satellite).
import type { StyleSpecification, Map as LibreMap } from "maplibre-gl";
import type { Robot } from "./fleet";
export const GEOGRAPHIC_SOURCE = "gcs-geographic";
export const GEOGRAPHIC_LAYER = "gcs-geographic-raster";
export const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const OSM_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
export const SATELLITE_SOURCE = "gcs-satellite";
export const SATELLITE_LAYER = "gcs-satellite-raster";
/** Default imagery (Esri World Imagery). Its terms of use apply; production should set a licensed or self-hosted source. */
export const SATELLITE_TILES =
  process.env.NEXT_PUBLIC_MAP_SATELLITE_URL ||
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const SATELLITE_ATTRIBUTION =
  process.env.NEXT_PUBLIC_MAP_SATELLITE_ATTRIBUTION ||
  "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community";
export type Basemap = "street" | "satellite";
/** Visible viewport only. Native HTTP caching is preserved; no prefetch/offline download. */
export function geographicStyle(
  tiles = OSM_TILES,
  attribution = OSM_ATTRIBUTION,
  satellite: { tiles: string; attribution: string } = {
    tiles: SATELLITE_TILES,
    attribution: SATELLITE_ATTRIBUTION,
  },
): StyleSpecification {
  return {
    version: 8,
    sources: {
      [SATELLITE_SOURCE]: {
        type: "raster",
        tiles: [satellite.tiles],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 19,
        attribution: satellite.attribution,
      },
      [GEOGRAPHIC_SOURCE]: {
        type: "raster",
        tiles: [tiles],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 19,
        attribution,
      },
    },
    layers: [
      {
        id: "background",
        type: "background",
        paint: { "background-color": "#19211e" },
      },
      {
        id: GEOGRAPHIC_LAYER,
        type: "raster",
        source: GEOGRAPHIC_SOURCE,
        layout: { visibility: "none" },
        paint: { "raster-fade-duration": 0 },
      },
      {
        id: SATELLITE_LAYER,
        type: "raster",
        source: SATELLITE_SOURCE,
        layout: { visibility: "none" },
        paint: { "raster-fade-duration": 0 },
      },
    ],
  };
}
/**
 * Shows one basemap. The street layer stays hidden until a robot position is
 * known (no world tiles at 0,0); imagery follows the same rule, so when
 * satellite is chosen the street layer is hidden behind it only once shown.
 */
const shownMaps = new WeakSet<LibreMap>();
/** A robot position is known: basemap tiles may load from now on. */
export function showBasemap(map: LibreMap, basemap: Basemap) {
  shownMaps.add(map);
  setBasemap(map, basemap);
}
export function basemapOf(layer: string): Basemap {
  return layer === "satellite" ? "satellite" : "street";
}
export function setBasemap(map: LibreMap, basemap: Basemap) {
  if (!map.getLayer(SATELLITE_LAYER) || !map.getLayer(GEOGRAPHIC_LAYER)) return;
  const shown = shownMaps.has(map);
  const sat = shown && basemap === "satellite";
  map.setLayoutProperty(
    SATELLITE_LAYER,
    "visibility",
    sat ? "visible" : "none",
  );
  map.setLayoutProperty(
    GEOGRAPHIC_LAYER,
    "visibility",
    shown && !sat ? "visible" : "none",
  );
}
export function hasMapPosition(
  robot: Robot | undefined,
  backend: boolean,
): robot is Robot {
  return (
    !!robot &&
    (!backend || robot.positionValid === true) &&
    Number.isFinite(robot.position[0]) &&
    Number.isFinite(robot.position[1]) &&
    Math.abs(robot.position[0]) <= 180 &&
    Math.abs(robot.position[1]) <= 90
  );
}
export function coordinateLabel([lng, lat]: [number, number]) {
  return `${Math.abs(lat).toFixed(6)}° ${lat < 0 ? "S" : "N"} · ${Math.abs(lng).toFixed(6)}° ${lng < 0 ? "W" : "E"}`;
}
