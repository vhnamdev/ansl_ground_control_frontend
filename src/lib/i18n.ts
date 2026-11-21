"use client";
import { useCallback } from "react";
import { useGcs } from "./store";
import { korean } from "./ko";
export function translate(text: string, language: "en" | "ko"): string {
  if (language === "en") return text;
  if (korean[text]) return korean[text];
  // Translate parameterized UI labels while preserving robot names, IDs and numbers.
  const patterns: [RegExp, (m: RegExpMatchArray) => string][] = [
    [/^Select (.+) on map$/, (m) => `지도에서 ${m[1]} 선택`],
    [/^Select (.+)$/, (m) => `${m[1]} 선택`],
    [/^Connection (.+)$/, (m) => `${m[1]} 연결`],
    [/^Monitor (.+)$/, (m) => `${m[1]} 모니터링`],
    [/^Move waypoint (\d+)$/, (m) => `경유점 ${m[1]} 이동`],
    [/^Waypoint (\d+) speed$/, (m) => `경유점 ${m[1]} 속도`],
    [/^Remove waypoint (\d+)$/, (m) => `경유점 ${m[1]} 삭제`],
    [/^Waypoint (\d+)$/, (m) => `경유점 ${m[1]}`],
    [/^(\d+) waypoints$/, (m) => `${m[1]}개 경유점`],
    [/^(\d+) robots in workspace$/, (m) => `작업 공간의 로봇 ${m[1]}대`],
    [/^(\d+) frames sampled$/, (m) => `${m[1]}개 프레임 수집`],
    [/^(\d+) robots$/, (m) => `로봇 ${m[1]}대`],
  ];
  for (const [pattern, render] of patterns) {
    const match = text.match(pattern);
    if (match) return render(match);
  }
  return text;
}
export function useI18n() {
  const language = useGcs((s) => s.language);
  return useCallback((text: string) => translate(text, language), [language]);
}
