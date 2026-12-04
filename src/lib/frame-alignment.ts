import type { HealthReport } from "@/gen/orgcs/urp/v1/health_pb";

export type FrameStatus = {
  state: "own" | "aligned" | "stale" | "unknown";
  ref?: string;
  session?: number;
  current?: number;
};

export function parseFrameStatus(
  health?: Pick<HealthReport, "adapters"> | null,
): FrameStatus {
  const message = health?.adapters.find(
    (a) => a.name === "frame_alignment",
  )?.message;
  if (message === "own") return { state: "own" };
  const match = message?.match(
    /^(aligned|stale) ref=(\S+) session=(\d+)(?: current=(\d+))?$/,
  );
  if (
    !match ||
    (match[1] === "stale") !== (match[4] !== undefined) ||
    !Number.isSafeInteger(Number(match[3])) ||
    (match[4] !== undefined && !Number.isSafeInteger(Number(match[4])))
  )
    return { state: "unknown" };
  return {
    state: match[1] as "aligned" | "stale",
    ref: match[2],
    session: Number(match[3]),
    ...(match[4] !== undefined ? { current: Number(match[4]) } : {}),
  };
}

export function sharedFrame(statuses: FrameStatus[]): boolean {
  const ref = statuses[0]?.ref;
  return !!ref && statuses.every((s) => s.state === "aligned" && s.ref === ref);
}
