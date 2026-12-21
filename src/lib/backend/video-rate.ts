"use client";
// GUI review Q: video bit rate per robot while a camera stream is open (LiveKit receiver stats).
import { create } from "zustand";

export const useVideoRate = create<{
  kbps: Record<string, number | undefined>;
}>(() => ({ kbps: {} }));

export function setVideoRate(robotId: string, kbps: number | undefined) {
  useVideoRate.setState((s) => ({ kbps: { ...s.kbps, [robotId]: kbps } }));
}
