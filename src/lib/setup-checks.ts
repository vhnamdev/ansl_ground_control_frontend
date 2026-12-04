// Pure math for the robot setup wizard's Direction check and Test drive.
// Read-only: it only interprets telemetry samples, it never talks to a robot.

export type Sample = {
  lat: number;
  lon: number;
  /** Degrees clockwise from north. */
  headingDeg: number;
  /** Body-frame forward velocity (m/s); negative means reversing. */
  forwardMps?: number;
};

export const PASS_DEG = 20;
export const WARN_DEG = 45;
export const MIN_DISTANCE_M = 2;

const rad = (d: number) => (d * Math.PI) / 180;
const norm = (d: number) => ((d % 360) + 360) % 360;

/** Signed smallest difference b - a in (-180, 180]. */
export function angleDiffDeg(a: number, b: number) {
  const d = norm(b - a + 180) - 180;
  return d === -180 ? 180 : d;
}

export function distanceM(a: Sample, b: Sample) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a: Sample, b: Sample) {
  const dLon = rad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLon);
  return norm((Math.atan2(y, x) * 180) / Math.PI);
}

export function circularMeanDeg(values: number[]) {
  const s = values.reduce((n, v) => n + Math.sin(rad(v)), 0);
  const c = values.reduce((n, v) => n + Math.cos(rad(v)), 0);
  return norm((Math.atan2(s, c) * 180) / Math.PI);
}

export type DirectionResult = {
  verdict: "pass" | "warn" | "fail";
  reason: "ok" | "no-fix" | "short" | "reversing" | "mismatch";
  distanceM: number;
  trackDeg: number;
  headingDeg: number;
  diffDeg: number;
};

/** Samples must already be GPS-fixed; pass an empty list when there is no fix. */
export function evaluateDirection(samples: Sample[]): DirectionResult {
  const empty = { distanceM: 0, trackDeg: 0, headingDeg: 0, diffDeg: 0 };
  const valid = samples.filter(
    (s) => Number.isFinite(s.lat) && Number.isFinite(s.lon),
  );
  if (valid.length < 2) return { verdict: "fail", reason: "no-fix", ...empty };
  const first = valid[0];
  const last = valid[valid.length - 1];
  const distance = distanceM(first, last);
  const track = bearingDeg(first, last);
  const heading = circularMeanDeg(valid.map((s) => s.headingDeg));
  const diff = angleDiffDeg(heading, track);
  const base = {
    distanceM: distance,
    trackDeg: track,
    headingDeg: heading,
    diffDeg: diff,
  };
  if (distance < MIN_DISTANCE_M)
    return { verdict: "fail", reason: "short", ...base };
  const fwd = valid
    .map((s) => s.forwardMps)
    .filter((v): v is number => v !== undefined);
  const reversing =
    fwd.length > 0 && fwd.reduce((n, v) => n + v, 0) / fwd.length < -0.1;
  if (reversing) return { verdict: "fail", reason: "reversing", ...base };
  const abs = Math.abs(diff);
  if (abs <= PASS_DEG) return { verdict: "pass", reason: "ok", ...base };
  return {
    verdict: abs <= WARN_DEG ? "warn" : "fail",
    reason: "mismatch",
    ...base,
  };
}

export type Drive = {
  fwdM: number;
  revM: number;
  leftDeg: number;
  rightDeg: number;
  moved: boolean;
  stopped: boolean;
  idle: boolean;
  last?: Sample & { armed: boolean; speed: number };
};

export const emptyDrive: Drive = {
  fwdM: 0,
  revM: 0,
  leftDeg: 0,
  rightDeg: 0,
  moved: false,
  stopped: false,
  idle: false,
};

/** Folds one live sample into the auto-detected test-drive progress. */
export function foldDrive(
  d: Drive,
  s: Sample & { armed: boolean; speed: number },
): Drive {
  const p = d.last;
  const n = { ...d, last: s };
  if (p && s.armed) {
    const step = distanceM(p, s);
    const f = s.forwardMps ?? 0;
    if (f > 0.1) n.fwdM += step;
    else if (f < -0.1) n.revM += step;
    const turn = angleDiffDeg(p.headingDeg, s.headingDeg);
    // Ignore sub-half-degree compass jitter.
    if (turn <= -0.5) n.leftDeg -= turn;
    else if (turn >= 0.5) n.rightDeg += turn;
  }
  n.moved = n.moved || n.fwdM >= 1 || n.revM >= 1;
  if (n.moved && s.armed && s.speed <= 0.1) n.stopped = true;
  if (n.moved && !s.armed) n.idle = true;
  return n;
}
