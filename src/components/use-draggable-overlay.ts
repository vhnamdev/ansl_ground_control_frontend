"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  mapPanelPositions,
  clampMapPanelPosition,
  type OverlayPosition,
  type PanelGeometry,
  type PanelKind,
} from "@/lib/map-panel-layout";
export type { PanelKind } from "@/lib/map-panel-layout";
export function useDraggableOverlay(
  kind: PanelKind,
  viewer: string,
  mapContainer: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  revision: number = 0,
) {
  const overlay = useRef<HTMLDivElement>(null);
  const current = useRef<OverlayPosition | undefined>(undefined);
  const userPlaced = useRef(false);
  const drag = useRef<
    | {
        pointerId: number;
        startX: number;
        startY: number;
        origin: OverlayPosition;
      }
    | undefined
  >(undefined);
  const [position, setPosition] = useState<OverlayPosition>();
  const [dragging, setDragging] = useState(false);
  const storageKey = `ansl:map-overlay:${viewer}:${kind}`;
  const clamp = useCallback(
    (next: OverlayPosition) => {
      const bounds = mapContainer.current?.getBoundingClientRect();
      const panel = overlay.current?.getBoundingClientRect();
      if (!bounds || !panel) return next;
      return clampMapPanelPosition(bounds, panel, next);
    },
    [mapContainer],
  );
  const update = useCallback((next: OverlayPosition) => {
    current.current = next;
    setPosition(next);
  }, []);
  const save = useCallback(
    (next: OverlayPosition) => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {}
    },
    [storageKey],
  );

  useEffect(() => {
    if (!enabled || !overlay.current || !mapContainer.current) return;
    userPlaced.current = false;
    const root = mapContainer.current;
    const parent = overlay.current.parentElement;
    const readSaved = (panelKind: string): OverlayPosition | undefined => {
      try {
        const parsed = JSON.parse(
          localStorage.getItem(`ansl:map-overlay:${viewer}:${panelKind}`) ??
            "null",
        );
        if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y))
          return parsed;
      } catch {}
    };
    const place = () => {
      const bounds = root.getBoundingClientRect();
      const elements = [
        ...root.querySelectorAll<HTMLElement>(
          ".workspace-map-panel:not([hidden])",
        ),
      ];
      const panels: PanelGeometry[] = elements.map((node) => {
        const rect = node.getBoundingClientRect();
        const panelKind = node.dataset.panel as PanelKind;
        return {
          kind: panelKind,
          width: rect.width,
          height: rect.height,
          saved: readSaved(panelKind),
        };
      });
      const toolbar = root
        .querySelector(".map-overlay-toolbar")
        ?.getBoundingClientRect();
      const saved = panels.find((panel) => panel.kind === kind)?.saved;
      userPlaced.current = !!saved;
      const next = mapPanelPositions(
        bounds,
        panels,
        toolbar ? toolbar.bottom - bounds.top : undefined,
      )[kind];
      if (next) update(next);
    };
    // All panels calculate the same layout from sizes, never each other's live
    // positions. Coalesce observer events so fullscreen and media resize finish
    // before measuring, and reflow when another panel is added or changes size.
    let frame = requestAnimationFrame(place);
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (userPlaced.current && current.current)
          update(
            clamp(
              drag.current
                ? current.current
                : (readSaved(kind) ?? current.current),
            ),
          );
        else place();
      });
    };
    window.addEventListener("resize", resize);
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    const observePanels = () => {
      observer.disconnect();
      observer.observe(root);
      for (const node of root.querySelectorAll(
        ".workspace-map-panel:not([hidden]), .map-overlay-toolbar",
      ))
        observer.observe(node);
      resize();
    };
    observePanels();
    const mutation = new MutationObserver(observePanels);
    if (parent) mutation.observe(parent, { childList: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      observer.disconnect();
      mutation.disconnect();
    };
  }, [
    clamp,
    enabled,
    kind,
    mapContainer,
    storageKey,
    update,
    revision,
    viewer,
  ]);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      (event.target as HTMLElement).closest("button, select, input, canvas, a")
    )
      return;
    const bounds = mapContainer.current?.getBoundingClientRect();
    const panel = overlay.current?.getBoundingClientRect();
    if (!bounds || !panel) return;
    const origin = current.current ?? {
      x: panel.left - bounds.left,
      y: panel.top - bounds.top,
    };
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
    };
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    event.preventDefault();
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    update(
      clamp({
        x: active.origin.x + event.clientX - active.startX,
        y: active.origin.y + event.clientY - active.startY,
      }),
    );
  };
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = undefined;
    setDragging(false);
    userPlaced.current = true;
    if (current.current) {
      // GUI review G: snap to the nearest map edge so panels do not cover the routes.
      const b = mapContainer.current?.getBoundingClientRect();
      const r = overlay.current?.getBoundingClientRect();
      let next = current.current;
      if (b && r) {
        const { x, y } = next;
        const gap = 8;
        const edges = [
          [x, "x", gap],
          [b.width - x - r.width, "x", b.width - r.width - gap],
          [y, "y", gap],
          [b.height - y - r.height, "y", b.height - r.height - gap],
        ] as const;
        const [, axis, value] = edges.reduce((a, e) => (e[0] < a[0] ? e : a));
        next = clamp({ ...next, [axis]: value });
        update(next);
      }
      save(next);
    }
  };
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.target !== event.currentTarget ||
      !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)
    )
      return;
    event.preventDefault();
    const next = clamp({
      x:
        (current.current?.x ?? 0) +
        (event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0),
      y:
        (current.current?.y ?? 0) +
        (event.key === "ArrowDown" ? 16 : event.key === "ArrowUp" ? -16 : 0),
    });
    userPlaced.current = true;
    update(next);
    save(next);
  };

  return {
    overlay,
    style: position ? { left: position.x, top: position.y } : undefined,
    className: dragging ? "dragging" : "",
    handleProps: {
      className: "overlay-drag-handle",
      tabIndex: 0,
      "aria-label": `Move ${kind} panel`,
      onPointerDown: start,
      onPointerMove: move,
      onPointerUp: stop,
      onPointerCancel: stop,
      onKeyDown: keydown,
    },
  };
}
