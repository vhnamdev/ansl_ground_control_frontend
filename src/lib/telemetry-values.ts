import { DataQuality } from "@/gen/orgcs/urp/v1/common_pb";

export function hasKnownQuality(quality: DataQuality | undefined): boolean {
  return (
    quality === DataQuality.MEASURED ||
    quality === DataQuality.ESTIMATED ||
    quality === DataQuality.SIMULATED
  );
}

export function telemetryNumber(
  value: number | undefined,
  quality: DataQuality | undefined,
): number | undefined {
  return hasKnownQuality(quality) &&
    typeof value === "number" &&
    Number.isFinite(value)
    ? value
    : undefined;
}
