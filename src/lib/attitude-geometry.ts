// Pure geometry for the attitude indicator and compass (no React, unit tested).
export const PITCH_PX_PER_DEG = 1.2;
export const PITCH_LIMIT_DEG = 40;

const finite = (v: number | undefined): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** Horizon transform in a gauge of radius r: roll rotates the sky, pitch slides it. */
export function horizonTransform(
  rollDeg: number | undefined,
  pitchDeg: number | undefined,
): { rotateDeg: number; offsetPx: number } | null {
  if (!finite(rollDeg) || !finite(pitchDeg)) return null;
  const pitch = Math.max(-PITCH_LIMIT_DEG, Math.min(PITCH_LIMIT_DEG, pitchDeg));
  return { rotateDeg: -rollDeg, offsetPx: pitch * PITCH_PX_PER_DEG };
}

/** Heading folded to [0, 360); null when unknown. */
export function normalizeHeading(deg: number | undefined): number | null {
  return finite(deg) ? ((deg % 360) + 360) % 360 : null;
}

/** Compass rose rotation so the current heading points up. */
export function compassRotation(deg: number | undefined): number | null {
  const h = normalizeHeading(deg);
  return h === null ? null : -h;
}

/** Caption under the gauges: null when live, otherwise says why it is not. */
export function staleCaption(
  stale: boolean | undefined,
  heading: number | null,
  hasAttitude: boolean,
): { key: "stale attitude" | "stale"; heading: number | null } | null {
  if (!stale || (heading === null && !hasAttitude)) return null;
  return {
    key: heading === null ? "stale attitude" : "stale",
    heading: heading === null ? null : Math.round(heading),
  };
}
