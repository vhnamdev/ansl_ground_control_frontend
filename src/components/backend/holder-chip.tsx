"use client";
// GUI review N: who holds a robot: "You", the other operator's name, "Held" (no name known) or "Free".
import { useState } from "react";
import { UserRound } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { releaseControl, type Holder } from "@/lib/backend/lease-holders";
import { toast } from "@/lib/toast";
import { HandOverDialog } from "./hand-over-dialog";

export function HolderChip({
  holder,
  robotId,
  name = "",
}: {
  holder: Holder;
  /** Gives your own holder chip its Release and "Hand over…" buttons. */
  robotId?: string;
  /** Robot name for the buttons' accessible names. */
  name?: string;
}) {
  const tr = useI18n();
  const [dialog, setDialog] = useState(false);
  const onRelease = () =>
    void releaseControl(robotId ?? "").then(
      () => toast.success(`${name} · ${tr("Control released")}`),
      (e) =>
        toast.error({
          title: `${name} · ${tr("Could not release control")}`,
          detail: e instanceof Error ? e.message : String(e),
        }),
    );
  const text =
    holder.kind === "you"
      ? tr("You")
      : holder.kind === "other"
        ? holder.name || tr("Held")
        : holder.kind === "free"
          ? tr("Free")
          : "—";
  return (
    <span className={`holder-chip holder-${holder.kind}`}>
      <UserRound size={11} aria-hidden="true" />
      <span title={tr("Who controls this robot")}>{text}</span>
      {robotId && holder.kind === "you" && !holder.fleet && (
        <>
          <button
            type="button"
            className="holder-release"
            aria-label={`${tr("Release")} ${name}`}
            onClick={onRelease}
            title={tr("Release your control so another operator can take it.")}
          >
            {tr("Release")}
          </button>
          <button
            type="button"
            className="holder-release"
            aria-label={`${tr("Hand over")} ${name}`}
            onClick={() => setDialog(true)}
            title={tr("Give your control of this robot to another operator")}
          >
            {tr("Hand over…")}
          </button>
        </>
      )}
      {dialog && robotId && (
        <HandOverDialog
          robotId={robotId}
          robotName={name || robotId}
          onClose={() => setDialog(false)}
        />
      )}
    </span>
  );
}
