"use client";
// Small per-viewer preferences kept in localStorage (GUI review P, S, T). The server preferences API
// only stores language and onboarding, so these stay in the browser; storage can throw, so every
// access is guarded and the default is used when it fails.
import { useEffect } from "react";
import { create } from "zustand";
import { useBackend } from "./backend/store";

const useValues = create<{ v: Record<string, unknown> }>(() => ({ v: {} }));

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

export function useViewerPref<T>(name: string, fallback: T) {
  const subject = useBackend((s) => s.principal?.subject) ?? "anonymous";
  const key = `ansl:${name}:${subject}`;
  const stored = useValues((s) => s.v[key]);
  useEffect(() => {
    if (useValues.getState().v[key] === undefined)
      useValues.setState((s) => ({
        v: { ...s.v, [key]: read(key) ?? fallback },
      }));
    // fallback is a constant default; only the viewer key matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = (next: T) => {
    useValues.setState((s) => ({ v: { ...s.v, [key]: next } }));
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  };
  return [(stored as T | undefined) ?? fallback, set] as const;
}
