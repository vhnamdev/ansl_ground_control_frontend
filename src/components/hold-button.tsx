"use client";
// GUI review change B: commands that start motion need a ~1 s hold (mouse, touch, Space or Enter).
// Releasing early cancels. STOP never uses this: it stays a single click.
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";

export const HOLD_MS = 1000;

export function HoldButton({
  onConfirm,
  disabled,
  className = "button primary",
  children,
  title,
  holdMs = HOLD_MS,
}: {
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
  title?: string;
  holdMs?: number;
}) {
  const tr = useI18n();
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (disabled || timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setHolding(false);
      if (enabled.current) onConfirm();
    }, holdMs);
  };
  // Disabling mid-hold (busy, lost lease) must not fire the command.
  const enabled = useRef(!disabled);
  useEffect(() => {
    enabled.current = !disabled;
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className={`${className} hold-button${holding && !disabled ? " holding" : ""}`}
      disabled={disabled}
      title={title ?? tr("Press and hold to confirm")}
      style={{ "--hold-ms": `${holdMs}ms` } as React.CSSProperties}
      onPointerDown={(e) => {
        if (e.button === 0) start();
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") cancel();
      }}
      onBlur={cancel}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="hold-fill" aria-hidden="true" />
      <span className="hold-label">{children}</span>
      <small className="hold-hint" aria-hidden="true">
        {holding ? tr("Keep holding…") : tr("Hold to start")}
      </small>
    </button>
  );
}
