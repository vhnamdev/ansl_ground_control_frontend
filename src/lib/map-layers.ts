// GUI review P: which map layers the operator sees. Link range is not offered: no robot reports a
// radio range or coverage, so there is nothing honest to draw.
export const LAYER_KEYS = [
  "robots",
  "routes",
  "driven",
  "coverage",
  "nogo",
  "detections",
  "geofence",
] as const;
export type LayerKey = (typeof LAYER_KEYS)[number];
export type LayerState = Record<LayerKey, boolean>;
export const DEFAULT_LAYERS: LayerState = {
  robots: true,
  routes: true,
  driven: true,
  coverage: true,
  nogo: true,
  detections: true,
  geofence: true,
};
export const LAYER_LABELS: Record<LayerKey, string> = {
  robots: "Robots",
  routes: "Planned routes",
  driven: "Driven paths",
  coverage: "Covered area and lanes",
  nogo: "No-go zones and obstacles",
  detections: "Detections",
  geofence: "Geofence",
};
/** maplibre layer ids per switch. Layers are added lazily, so callers must check they exist. */
export const LAYER_IDS: Partial<Record<LayerKey, string[]>> = {
  routes: [
    "route",
    "route-shadow",
    "plans",
    "plans-casing",
    "goal-lines",
    "goal-radius",
    "team-routes-pending",
    "team-routes-sent",
    "swarm-path",
  ],
  driven: ["trail", "trail-casing"],
  coverage: ["team-grid", "swarm-area", "team-area-fill", "team-area-line"],
  nogo: ["team-obstacles", "team-obstacles-line"],
  geofence: ["geofence-exclude", "geofence-exclude-line", "geofence-include"],
};
