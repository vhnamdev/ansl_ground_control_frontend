import { useBackend } from "./store";
import { useGcs } from "../store";
import { gcsPreferences } from "../gcs-preferences";

export function missionPreferences(robotId: string) {
  const s = useBackend.getState();
  return gcsPreferences(s.registry[robotId], s.gcsConfigurations[robotId])
    .mission;
}
export function configuredWaypoint(robotId: string, lng: number, lat: number) {
  const defaults = missionPreferences(robotId);
  return {
    id: crypto.randomUUID(),
    lng,
    lat,
    speed: defaults.speedMps,
    acceptanceRadiusM: defaults.acceptanceRadiusM,
  };
}
export function appendConfiguredWaypoint(
  robotId: string,
  lng: number,
  lat: number,
) {
  const s = useGcs.getState();
  s.setWaypoints(
    [...s.waypoints, configuredWaypoint(robotId, lng, lat)],
    s.waypoints.length ? undefined : missionPreferences(robotId),
  );
}
