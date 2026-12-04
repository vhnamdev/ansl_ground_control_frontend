// Folds PX4's calibration progress, as the edge turns it into robot events
// (calibration.started/progress/done/failed/cancelled), into one UI state.

export type CalPhase = "idle" | "running" | "done" | "failed" | "cancelled";
export type CalState = {
  phase: CalPhase;
  percent: number;
  /** Latest PX4 instruction, e.g. "rotate the vehicle: Z up". */
  hint: string;
  /** Failure text. */
  message: string;
};
export type CalEvent = {
  eventId: string;
  code: string;
  message: string;
  attributes: Record<string, string>;
};

export const CAL_TIMEOUT_MS = 180_000;
export const calStarted: CalState = {
  phase: "running",
  percent: 0,
  hint: "",
  message: "",
};

// [cal] lines the edge already turns into calibration.* events.
const handledLine =
  /^\[cal\]\s*(progress|calibration (started|failed|cancel)|.*calibration done)/i;

/**
 * Applies events not seen before. `events` is newest first, as the API lists
 * them. `seen` is updated. A finished state is never reopened by older lines.
 */
export function foldCalibration(
  prev: CalState,
  events: CalEvent[],
  seen: Set<string>,
): CalState {
  let s = prev;
  for (const e of [...events].reverse()) {
    if (seen.has(e.eventId)) continue;
    seen.add(e.eventId);
    if (s.phase !== "running") continue;
    switch (e.code) {
      case "calibration.progress": {
        const n = Number(e.attributes.percent);
        if (Number.isFinite(n)) s = { ...s, percent: Math.max(s.percent, n) };
        break;
      }
      case "calibration.done":
        s = { ...s, phase: "done", percent: 100 };
        break;
      case "calibration.failed":
        s = { ...s, phase: "failed", message: e.message };
        break;
      case "calibration.cancelled":
        s = { ...s, phase: "cancelled" };
        break;
      case "autopilot.statustext":
        if (e.message.startsWith("[cal]") && !handledLine.test(e.message))
          s = { ...s, hint: e.message.replace(/^\[cal\]\s*/, "") };
        break;
    }
  }
  return s;
}
