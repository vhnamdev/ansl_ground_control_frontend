// GUI review I: geofence of a mission plan as GeoJSON. Inclusion is dashed in the robot's colour;
// exclusion is red (danger) at low opacity.
import type { Geofence } from "@/gen/orgcs/urp/v1/mission_pb";

export function geofenceFeatures(
  fence: Pick<Geofence, "inclusion" | "exclusion"> | undefined,
  color: string,
): GeoJSON.Feature[] {
  const ring =
    (kind: "include" | "exclude") =>
    (p: { vertices: { latitudeDeg: number; longitudeDeg: number }[] }) => {
      const pts = p.vertices.map((v) => [v.longitudeDeg, v.latitudeDeg]);
      return pts.length < 3
        ? []
        : [
            {
              type: "Feature" as const,
              properties: { kind, color },
              geometry: {
                type: "Polygon" as const,
                coordinates: [[...pts, pts[0]]],
              },
            },
          ];
    };
  return [
    ...(fence?.inclusion ?? []).flatMap(ring("include")),
    ...(fence?.exclusion ?? []).flatMap(ring("exclude")),
  ];
}
