"use client";
// GUI review T: Commander (whole situation, plans, approvals, alerts) or Operator (own robots,
// video, drive pad, progress). Remembered per viewer; Operator is the layout used so far.
import { useViewerPref } from "./viewer-pref";

export type ViewMode = "commander" | "operator";

export function useViewMode() {
  return useViewerPref<ViewMode>("view-mode", "operator");
}
