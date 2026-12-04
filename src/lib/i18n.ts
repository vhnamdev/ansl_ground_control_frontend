"use client";
// Translation lookup (English source strings, Korean table).
import { useCallback } from "react";
import { useGcs } from "./store";
import { korean } from "./ko";
import { vietnamese } from "./vi";
import type { SupportedLanguage } from "./store";
// [English pattern, Korean template, Vietnamese template]; $1 is capture group 1.
const patterns: [RegExp, string, string][] = [
  [/^Select (.+) on map$/, "지도에서 $1 선택", "Chọn $1 trên bản đồ"],
  [/^Select (.+)$/, "$1 선택", "Chọn $1"],
  [/^Connection (.+)$/, "$1 연결", "Kết nối $1"],
  [/^Monitor (.+)$/, "$1 모니터링", "Giám sát $1"],
  [/^Move waypoint (\d+)$/, "경유점 $1 이동", "Di chuyển điểm mốc $1"],
  [/^Waypoint (\d+) speed$/, "경유점 $1 속도", "Tốc độ điểm mốc $1"],
  [/^Remove waypoint (\d+)$/, "경유점 $1 삭제", "Xóa điểm mốc $1"],
  [/^Waypoint (\d+)$/, "경유점 $1", "Điểm mốc $1"],
  [/^(\d+) waypoints$/, "$1개 경유점", "$1 điểm mốc"],
  [
    /^(\d+) robots in workspace$/,
    "작업 공간의 로봇 $1대",
    "$1 robot trong không gian làm việc",
  ],
  [/^(\d+) frames sampled$/, "$1개 프레임 수집", "Đã lấy mẫu $1 khung hình"],
  [/^(\d+) robots$/, "로봇 $1대", "$1 robot"],
  [/^Battery (\d+)%$/, "배터리 $1%", "Pin $1%"],
];
export function translate(text: string, language: SupportedLanguage): string {
  if (language === "en") return text;
  const table = language === "ko" ? korean : vietnamese;
  if (table[text]) return table[text];
  // Translate parameterized UI labels while preserving robot names, IDs and numbers.
  const col = language === "ko" ? 1 : 2;
  for (const row of patterns) {
    const match = text.match(row[0]);
    if (match) return row[col].replace(/\$(\d)/g, (_, n) => match[+n]);
  }
  return text;
}
export function useI18n() {
  const language = useGcs((s) => s.language);
  return useCallback((text: string) => translate(text, language), [language]);
}
