"use client";
// Map follow/recenter behavior for the selected robot.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { Map as LibreMap, MapEventType } from "maplibre-gl";
import { useGcs } from "@/lib/store";
import type { Robot } from "@/lib/fleet";
import { hasMapPosition, showBasemap, basemapOf } from "@/lib/geographic-map";
const ROBOT_FOCUS_ZOOM = 19;
export function useMapTracking({
  map,
  ready,
  robots,
  selectedId,
  backend,
  planning,
}: {
  map: RefObject<LibreMap | null>;
  ready: boolean;
  robots: Robot[];
  selectedId: string;
  backend: boolean;
  planning: boolean;
}) {
  const [choice, setChoice] = useState({ id: selectedId, enabled: backend });
  const [center, setCenter] = useState<[number, number] | null>(null);
  const [moving, setMoving] = useState(false);
  const focused = useRef<string | null>(null);
  const target = robots.find((r) => r.id === selectedId);
  const valid = hasMapPosition(target, backend);
  const following =
    !planning && (choice.id === selectedId ? choice.enabled : backend);
  useEffect(
    () =>
      useGcs.subscribe((state, previous) => {
        if (state.selectedId !== previous.selectedId)
          setChoice({ id: state.selectedId, enabled: backend });
      }),
    [backend],
  );
  useEffect(() => {
    if (!ready || !map.current) return;
    const instance = map.current;
    const update = () => {
      const c = instance.getCenter().wrap();
      setCenter([c.lng, c.lat]);
    };
    const interact = (event: MapEventType["movestart"]) => {
      setMoving(true);
      if (event.originalEvent) setChoice({ id: selectedId, enabled: false });
    };
    const idle = () => {
      update();
      setMoving(false);
    };
    instance.on("moveend", idle);
    instance.on("move", update);
    instance.on("movestart", interact);
    update();
    return () => {
      instance.off("moveend", idle);
      instance.off("move", update);
      instance.off("movestart", interact);
    };
  }, [map, ready, selectedId]);
  useEffect(() => {
    if (!ready || !map.current || !valid) return;
    const instance = map.current;
    const changed = focused.current !== target.id;
    if ((backend && changed) || following) {
      if (changed)
        instance.jumpTo({ center: target.position, zoom: ROBOT_FOCUS_ZOOM });
      else {
        const current = instance.getCenter().wrap();
        if (
          Math.abs(current.lng - target.position[0]) > 1e-9 ||
          Math.abs(current.lat - target.position[1]) > 1e-9
        )
          instance.jumpTo({ center: target.position });
      }
      focused.current = target.id;
      // Do not request geographic tiles around an arbitrary initial location.
      showBasemap(instance, basemapOf(useGcs.getState().mapLayer));
    }
  }, [map, ready, target, valid, following, backend]);
  const recenter = () => {
    if (!map.current || !hasMapPosition(target, backend)) return;
    map.current.jumpTo({ center: target.position, zoom: ROBOT_FOCUS_ZOOM });
    focused.current = target.id;
    setChoice({ id: selectedId, enabled: true });
  };
  return {
    center,
    moving,
    valid,
    following,
    target,
    recenter,
    toggleFollow: () => setChoice({ id: selectedId, enabled: !following }),
  };
}
