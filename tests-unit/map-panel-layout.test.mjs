import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mapPanelPositions,
  clampMapPanelPosition,
  MAP_PANEL_BOTTOM_INSET,
} from "../src/lib/map-panel-layout.ts";

function assertApart(bounds, panels, positions) {
  for (const [i, a] of panels.entries()) {
    const pa = positions[a.kind];
    assert.ok(pa.x >= 0 && pa.y >= 64, `${a.kind} stays below the toolbar`);
    assert.ok(
      pa.x + a.width <= bounds.width - 56,
      `${a.kind} leaves map controls free`,
    );
    assert.ok(
      pa.y + a.height <= bounds.height - MAP_PANEL_BOTTOM_INSET,
      `${a.kind} leaves the STOP footer free`,
    );
    for (const b of panels.slice(i + 1)) {
      const pb = positions[b.kind];
      assert.ok(
        pa.x + a.width <= pb.x ||
          pb.x + b.width <= pa.x ||
          pa.y + a.height <= pb.y ||
          pb.y + b.height <= pa.y,
        `${a.kind} overlaps ${b.kind}`,
      );
    }
  }
}

test("default sensor windows stay apart through fullscreen resize and camera growth", () => {
  for (const bounds of [
    { width: 1174, height: 594 },
    { width: 1280, height: 676 },
    { width: 1334, height: 774 },
  ]) {
    for (const cameraFraction of [0.15, 0.3]) {
      const panels = [
        { kind: "control", width: 328, height: bounds.height - 180 },
        { kind: "cards", width: 270, height: (bounds.height - 192) * 0.26 },
        {
          kind: "camera",
          width: 270,
          height: (bounds.height - 192) * cameraFraction,
        },
        { kind: "lidar", width: 270, height: (bounds.height - 192) * 0.44 },
      ];
      const positions = mapPanelPositions(bounds, panels);
      assertApart(bounds, panels, positions);
      // A centred robot and its label have a clear view on first visit.
      for (const panel of panels) {
        const pos = positions[panel.kind];
        assert.ok(
          pos.x + panel.width < bounds.width / 2 - 40 ||
            pos.x > bounds.width / 2 + 40,
          `${panel.kind} covers the map centre`,
        );
      }
      assert.deepEqual(
        mapPanelPositions(bounds, [...panels].reverse()),
        positions,
        "mount order does not affect placement",
      );
    }
  }
});

test("automatic panels avoid saved positions while old out-of-bounds positions clamp", () => {
  const bounds = { width: 1280, height: 676 };
  const panels = [
    { kind: "camera", width: 270, height: 180, saved: { x: 493, y: 64 } },
    { kind: "lidar", width: 270, height: 248 },
  ];
  const positions = mapPanelPositions(bounds, panels);
  assert.deepEqual(positions.camera, panels[0].saved);
  assertApart(bounds, panels, positions);
  assert.deepEqual(
    mapPanelPositions(bounds, [
      { kind: "control", width: 300, height: 400, saved: { x: 9999, y: -10 } },
    ]).control,
    { x: 924, y: 0 },
  );
});

test("all seven windows fit the desktop and tablet defaults", () => {
  for (const bounds of [
    { width: 1334, height: 774 },
    { width: 1174, height: 594 },
    { width: 920, height: 642 },
  ]) {
    const width = Math.min(300, Math.max(240, bounds.width * 0.23));
    const panels = [
      {
        kind: "control",
        width: Math.min(350, Math.max(300, bounds.width * 0.28)),
        height: bounds.height * 0.48,
      },
      ...["cards", "health", "camera", "lidar", "events", "fleet"].map(
        (kind) => ({
          kind,
          width,
          height:
            kind === "lidar"
              ? Math.min(330, bounds.height * 0.42)
              : kind === "fleet"
                ? 128
                : Math.min(260, bounds.height * 0.22),
        }),
      ),
    ];
    assertApart(bounds, panels, mapPanelPositions(bounds, panels));
  }
});

test("dragged and restored windows cannot enter the STOP footer or control gutter", () => {
  const bounds = { width: 920, height: 642 };
  const panel = { width: 300, height: 240 };
  const requested = { x: 850, y: 610 };
  const pos = clampMapPanelPosition(bounds, panel, requested);
  assert.equal(pos.x + panel.width, bounds.width - 56);
  assert.equal(pos.y + panel.height, bounds.height - MAP_PANEL_BOTTOM_INSET);
  assert.deepEqual(
    mapPanelPositions(bounds, [{ kind: "control", ...panel, saved: requested }])
      .control,
    pos,
  );
});
