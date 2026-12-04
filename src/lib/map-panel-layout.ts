/** Stable geometry for floating map panels; independent of effect/render order. */
export type PanelKind =
  | "camera"
  | "lidar"
  | "slam"
  | "merged"
  | "cards"
  | "control"
  | "health"
  | "fleet"
  | "events";
export type OverlayPosition = { x: number; y: number };
export type PanelGeometry = {
  kind: PanelKind;
  width: number;
  height: number;
  saved?: OverlayPosition;
};
// The entire footer is reserved so defaults and user drags cannot cover STOP.
export const MAP_PANEL_BOTTOM_INSET = 104;
export function clampMapPanelPosition(
  bounds: { width: number; height: number },
  panel: { width: number; height: number },
  pos: OverlayPosition,
): OverlayPosition {
  return {
    x: Math.max(0, Math.min(pos.x, bounds.width - 56 - panel.width)),
    y: Math.max(
      0,
      Math.min(pos.y, bounds.height - MAP_PANEL_BOTTOM_INSET - panel.height),
    ),
  };
}
const order: PanelKind[] = [
  "control",
  "cards",
  "lidar",
  "camera",
  "slam",
  "merged",
  "health",
  "events",
  "fleet",
];

export function mapPanelPositions(
  bounds: { width: number; height: number },
  panels: PanelGeometry[],
  toolbarBottom = 52,
): Partial<Record<PanelKind, OverlayPosition>> {
  const gap = 12;
  const top = Math.max(64, toolbarBottom + gap);
  const result: Partial<Record<PanelKind, OverlayPosition>> = {};
  const placed: (OverlayPosition & { width: number; height: number })[] = [];
  const clamp = (pos: OverlayPosition, panel: PanelGeometry) =>
    clampMapPanelPosition(bounds, panel, pos);
  const sensorsStacked = !panels.some((p) =>
    ["health", "events", "fleet"].includes(p.kind),
  );
  // User placements are obstacles for automatic placement, never silently moved.
  for (const panel of panels
    .filter((p) => p.saved)
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
    const pos = clamp(panel.saved!, panel);
    result[panel.kind] = pos;
    placed.push({ ...pos, width: panel.width, height: panel.height });
  }
  for (const kind of order) {
    const panel = panels.find((p) => p.kind === kind);
    if (!panel || panel.saved) continue;
    const right = Math.max(12, bounds.width - panel.width - 64);
    const center = Math.max(12, (bounds.width - panel.width) / 2);
    const bottom = Math.max(
      top,
      bounds.height - panel.height - MAP_PANEL_BOTTOM_INSET,
    );
    const below = (other: PanelKind) => {
      const position = result[other];
      const size = panels.find((entry) => entry.kind === other);
      return position && size ? position.y + size.height + gap : top;
    };
    const preferred = clamp(
      {
        x:
          kind === "control" || kind === "fleet"
            ? right
            : (kind === "camera" || kind === "lidar") && !sensorsStacked
              ? center
              : 12,
        y:
          kind === "fleet"
            ? below("control")
            : kind === "health"
              ? below("cards")
              : kind === "lidar" && sensorsStacked
                ? below("cards")
                : kind === "camera"
                  ? sensorsStacked
                    ? below("lidar")
                    : bottom
                  : kind === "events"
                    ? bottom
                    : top,
      },
      panel,
    );
    const xs = new Set([12, right, center, preferred.x]);
    const ys = new Set([top, bottom, preferred.y]);
    for (const rect of placed) {
      xs.add(rect.x + rect.width + gap);
      xs.add(rect.x - panel.width - gap);
      ys.add(rect.y + rect.height + gap);
      ys.add(rect.y - panel.height - gap);
    }
    const candidates = [...xs]
      .flatMap((x) => [...ys].map((y) => ({ x, y })))
      .filter(
        (pos) =>
          pos.x >= 12 &&
          pos.y >= top &&
          pos.x + panel.width <= bounds.width - 56 &&
          pos.y + panel.height <= bounds.height - MAP_PANEL_BOTTOM_INSET,
      )
      .sort(
        (a, b) =>
          Math.abs(a.x - preferred.x) +
          Math.abs(a.y - preferred.y) -
          Math.abs(b.x - preferred.x) -
          Math.abs(b.y - preferred.y),
      );
    const pos =
      candidates.find((pos) =>
        placed.every(
          (rect) =>
            pos.x + panel.width + gap <= rect.x ||
            pos.x >= rect.x + rect.width + gap ||
            pos.y + panel.height + gap <= rect.y ||
            pos.y >= rect.y + rect.height + gap,
        ),
      ) ?? preferred;
    result[kind] = pos;
    placed.push({ ...pos, width: panel.width, height: panel.height });
  }
  return result;
}
