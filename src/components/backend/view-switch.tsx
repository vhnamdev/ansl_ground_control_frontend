"use client";
// GUI review T: Commander | Operator switch in the top bar.
import { Binoculars, Gamepad2 } from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useViewMode } from "@/lib/view-mode";

export function ViewSwitch() {
  const tr = useI18n();
  const backend = useBackend((s) => s.mode) === "backend";
  const [view, setView] = useViewMode();
  if (!backend) return null;
  const items = [
    {
      id: "commander",
      label: "Commander",
      icon: Binoculars,
      hint: "Whole map, plans, approvals and alerts. No drive controls.",
    },
    {
      id: "operator",
      label: "Operator",
      icon: Gamepad2,
      hint: "Your robots, video, drive pad and mission progress.",
    },
  ] as const;
  return (
    <div className="view-switch" role="group" aria-label={tr("View")}>
      {items.map(({ id, label, icon: Icon, hint }) => (
        <button
          key={id}
          type="button"
          aria-pressed={view === id}
          className={view === id ? "active" : ""}
          title={tr(hint)}
          onClick={() => setView(id)}
        >
          <Icon size={13} aria-hidden="true" />
          <span>{tr(label)}</span>
        </button>
      ))}
    </div>
  );
}
