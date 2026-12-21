"use client";
// GUI review D: the planning pages' settings column is a side sheet over the map (right edge).
import { useEffect, useState, type ReactNode } from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";

export function PlanSheet({ children }: { children: ReactNode }) {
  const tr = useI18n();
  const viewer = useBackend((s) => s.principal?.subject) ?? "anonymous";
  const key = `ansl:plan-sheet:${viewer}`;
  const [open, setOpen] = useState(true);
  useEffect(() => {
    let saved = "1";
    try {
      saved = localStorage.getItem(key) ?? "1";
    } catch {}
    const id = setTimeout(() => setOpen(saved !== "0"), 0);
    return () => clearTimeout(id);
  }, [key]);
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(key, open ? "0" : "1");
    } catch {}
  };
  return (
    <aside
      className={`plan-sheet ${open ? "open" : "closed"}`}
      aria-label={tr("Settings panel")}
    >
      <button
        type="button"
        className="plan-sheet-toggle"
        aria-expanded={open}
        aria-label={tr(
          open ? "Collapse settings panel" : "Expand settings panel",
        )}
        title={tr(open ? "Collapse settings panel" : "Expand settings panel")}
        onClick={toggle}
      >
        {open ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
      </button>
      <div className="plan-sheet-body">{children}</div>
    </aside>
  );
}
