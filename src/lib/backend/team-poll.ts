"use client";
// GUI review O: detections and robot events are collected while the team session runs,
// whichever page is open (mounted once in BackendRuntime).
import { useEffect } from "react";
import { useTeam } from "@/lib/team-store";
import { pollDetections } from "./team-actions";

export function useTeamPoll() {
  const started = useTeam((s) => s.started);
  useEffect(() => {
    if (!started) return;
    const since = new Date(Date.now() - 1000);
    const seen = new Set<string>();
    const poll = () => void pollDetections(since, seen).catch(() => undefined);
    poll();
    const id = setInterval(poll, 3000);
    return () => clearInterval(id);
  }, [started]);
}
