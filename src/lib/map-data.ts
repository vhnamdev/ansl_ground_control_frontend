// Campus map style and places used by the offline demo mode.
import type { Feature, FeatureCollection, Geometry } from "geojson";
import type { StyleSpecification } from "maplibre-gl";
import { CENTER } from "./fleet";
const xy = (x: number, y: number) => [
  CENTER[0] + x * 0.001,
  CENTER[1] + y * 0.001,
];
const polygon = (coords: number[][], kind: string): Feature => ({
  type: "Feature",
  properties: { kind },
  geometry: {
    type: "Polygon",
    coordinates: [coords.map(([x, y]) => xy(x, y))],
  },
});
const line = (coords: number[][], kind: string): Feature => ({
  type: "Feature",
  properties: { kind },
  geometry: {
    type: "LineString",
    coordinates: coords.map(([x, y]) => xy(x, y)),
  },
});
const features: Feature<Geometry>[] = [];
features.push(
  polygon(
    [
      [-12, -10],
      [-4.8, -10],
      [-5.7, -5],
      [-5.1, -3],
      [-6, -1],
      [-4.9, 1],
      [-5.8, 3],
      [-5.4, 7],
      [-4, 10],
      [-12, 10],
      [-12, -10],
    ],
    "water",
  ),
);
features.push(
  polygon(
    [
      [-4, -2.3],
      [-2, -2.3],
      [-2, -0.7],
      [-4, -0.7],
      [-4, -2.3],
    ],
    "park",
  ),
);
features.push(
  polygon(
    [
      [0, 1],
      [2.5, 1],
      [2.5, 2.4],
      [0, 2.4],
      [0, 1],
    ],
    "park",
  ),
);
for (let x = -4; x <= 6; x += 2)
  features.push(
    line(
      [
        [x, -9],
        [x, 9],
      ],
      "road",
    ),
  );
for (let y = -6; y <= 6; y += 2)
  features.push(
    line(
      [
        [-4.8, y],
        [10, y],
      ],
      "road",
    ),
  );
features.push(
  line(
    [
      [-4.8, -7],
      [-4.8, -2],
      [-4, 1],
      [-4.8, 4],
      [-4, 8],
    ],
    "road",
  ),
);
features.push(
  line(
    [
      [-9, -3],
      [-4, -3],
      [-1, 0],
      [3, 4],
      [8, 7],
    ],
    "major",
  ),
);
for (let x = -3.8; x < 8; x += 2)
  for (let y = -5.8; y < 6; y += 2) {
    if ((x < -2 && y > -2 && y < 0) || (x > -1 && x < 2 && y > 0 && y < 3))
      continue;
    const n = Math.round((x + 4) * 8 + (y + 6) * 9);
    const w = n % 3 === 0 ? 1.1 : 0.65;
    const h = n % 2 === 0 ? 1.1 : 0.6;
    features.push(
      polygon(
        [
          [x + 0.25, y + 0.25],
          [x + w, y + 0.25],
          [x + w, y + h],
          [x + 0.25, y + h],
          [x + 0.25, y + 0.25],
        ],
        "building",
      ),
    );
    if (n % 3 !== 0)
      features.push(
        polygon(
          [
            [x + 1.15, y + 0.7],
            [x + 1.65, y + 0.7],
            [x + 1.65, y + 1.5],
            [x + 1.15, y + 1.5],
            [x + 1.15, y + 0.7],
          ],
          "building",
        ),
      );
  }
for (let i = 0; i < 18; i++) {
  const coords: number[][] = [];
  for (let j = 0; j < 65; j++) {
    const a = (j / 64) * Math.PI * 2;
    const r = 0.7 + i * 0.22;
    coords.push([-0.5 + Math.cos(a) * r * 2, 2.8 + Math.sin(a) * r]);
  }
  features.push(line(coords, "contour"));
}
features.push(
  polygon(
    [
      [-8, -6],
      [8, -6],
      [8, 6],
      [-8, 6],
      [-8, -6],
    ],
    "geofence",
  ),
);
export const campus: FeatureCollection = {
  type: "FeatureCollection",
  features,
};
export const mapStyle: StyleSpecification = {
  version: 8,
  sources: { campus: { type: "geojson", data: campus } },
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#19211e" },
    },
    {
      id: "contours",
      type: "line",
      source: "campus",
      filter: ["==", "kind", "contour"],
      paint: { "line-color": "#2c3b2e", "line-width": 1, "line-opacity": 0.48 },
    },
    {
      id: "water",
      type: "fill",
      source: "campus",
      filter: ["==", "kind", "water"],
      paint: { "fill-color": "#14282c" },
    },
    {
      id: "water-edge",
      type: "line",
      source: "campus",
      filter: ["==", "kind", "water"],
      paint: { "line-color": "#284342", "line-width": 2 },
    },
    {
      id: "parks",
      type: "fill",
      source: "campus",
      filter: ["==", "kind", "park"],
      paint: { "fill-color": "#243b2b", "fill-opacity": 0.85 },
    },
    {
      id: "road-case",
      type: "line",
      source: "campus",
      filter: ["in", "kind", "road", "major"],
      paint: { "line-color": "#39423b", "line-width": 15 },
    },
    {
      id: "roads",
      type: "line",
      source: "campus",
      filter: ["in", "kind", "road", "major"],
      paint: { "line-color": "#242d28", "line-width": 12 },
    },
    {
      id: "road-center",
      type: "line",
      source: "campus",
      filter: ["==", "kind", "major"],
      paint: {
        "line-color": "#7c8160",
        "line-width": 1,
        "line-dasharray": [4, 8],
        "line-opacity": 0.5,
      },
    },
    {
      id: "buildings",
      type: "fill",
      source: "campus",
      filter: ["==", "kind", "building"],
      paint: { "fill-color": "#323d35", "fill-outline-color": "#465146" },
    },
    {
      id: "geofence-fill",
      type: "fill",
      source: "campus",
      filter: ["==", "kind", "geofence"],
      paint: { "fill-color": "#b5ed75", "fill-opacity": 0.018 },
    },
    {
      id: "geofence",
      type: "line",
      source: "campus",
      filter: ["==", "kind", "geofence"],
      paint: {
        "line-color": "#91b86e",
        "line-width": 1.5,
        "line-dasharray": [5, 5],
        "line-opacity": 0.45,
      },
    },
  ],
};
export const places = [
  { name: "ANSL RESEARCH CAMPUS", pos: xy(0.5, 3.2) },
  { name: "RESEARCH BLOCK A", pos: xy(-2, -2.6) },
  { name: "TEST FIELD", pos: xy(1, 1.7) },
  { name: "GAPCHEON · SIMULATED", pos: xy(-6.5, 0.5) },
  { name: "ENGINEERING LAB", pos: xy(4, -0.7) },
];
