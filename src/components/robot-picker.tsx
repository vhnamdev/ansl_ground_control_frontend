"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui";
import type { Status, VehicleType } from "@/lib/fleet";
import { useI18n } from "@/lib/i18n";
import { filterRobots, type PickerRobot } from "@/lib/robot-filter";

const TYPES: VehicleType[] = ["UGV", "UAV", "USV", "QUADRUPED"];
const STATUSES: Status[] = ["online", "stale", "offline"];
const DOT = { online: "green", stale: "amber", offline: "gray" } as const;
const STATUS_TEXT = {
  online: "Online",
  stale: "Stale",
  offline: "Offline",
} as const;

export function RobotPicker({
  robots,
  selected,
  onChange,
  disabled,
  label,
}: {
  robots: PickerRobot[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  label: string;
}) {
  const tr = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<VehicleType | "all">("all");
  const [status, setStatus] = useState<Status | "all">("all");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const shown = filterRobots(robots, { query, type, status });
  const blocked = (r: PickerRobot) => !!r.reason && !selected.includes(r.id);
  const toggle = (id: string) =>
    onChange(
      selected.includes(id)
        ? selected.filter((x) => x !== id)
        : [...selected, id],
    );
  const addShown = () =>
    onChange([
      ...selected,
      ...shown
        .filter((r) => !blocked(r) && !selected.includes(r.id))
        .map((r) => r.id),
    ]);

  return (
    <div className="robot-picker" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="robot-picker-trigger"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{`${label} · ${selected.length} ${tr("selected")}`}</span>
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && (
        <div className="robot-picker-panel">
          <input
            type="search"
            aria-label={tr("Search robots")}
            placeholder={tr("Search robots")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="robot-picker-filters">
            <select
              aria-label={tr("Robot type")}
              value={type}
              onChange={(e) => setType(e.target.value as VehicleType | "all")}
            >
              <option value="all">{tr("All")}</option>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t === "QUADRUPED" ? tr("Quadruped") : t}
                </option>
              ))}
            </select>
            <select
              aria-label={tr("Robot status")}
              value={status}
              onChange={(e) => setStatus(e.target.value as Status | "all")}
            >
              <option value="all">{tr("All")}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {tr(STATUS_TEXT[s])}
                </option>
              ))}
            </select>
          </div>
          <div className="robot-picker-list">
            {shown.map((r) => (
              <label key={r.id} className="robot-picker-row">
                <input
                  type="checkbox"
                  aria-label={r.name}
                  checked={selected.includes(r.id)}
                  disabled={disabled || blocked(r)}
                  onChange={() => toggle(r.id)}
                />
                <span className="robot-picker-name">
                  {r.name}
                  {r.tag && (
                    <b className="robot-picker-tag" title={tr("UAV scout")}>
                      {r.tag}
                    </b>
                  )}
                  {r.reason && <small>{r.reason}</small>}
                </span>
                <span className="robot-picker-meta">
                  <Badge>{r.type}</Badge>
                  <span className="robot-picker-status">
                    <i className={`dot ${DOT[r.status]}`} />
                    {tr(STATUS_TEXT[r.status])}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <footer>
            <button type="button" disabled={disabled} onClick={addShown}>
              {tr("Select all shown")}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange([])}
            >
              {tr("Clear selection")}
            </button>
          </footer>
        </div>
      )}
    </div>
  );
}
