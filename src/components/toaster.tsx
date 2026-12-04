"use client";

import {
  AlertTriangle,
  Check,
  CircleAlert,
  Info,
  LoaderCircle,
  X,
} from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { toast, useToastStore, type ToastKind } from "@/lib/toast";

const icons: Record<ToastKind, typeof Check> = {
  success: Check,
  error: CircleAlert,
  warning: AlertTriangle,
  info: Info,
  loading: LoaderCircle,
};

export function Toaster() {
  const tr = useI18n();
  const items = useToastStore((state) => state.items);
  return (
    <div className="toast-viewport" aria-label={tr("Notifications")}>
      {items.map((item) => {
        const Icon = icons[item.kind];
        const alert = item.kind === "error";
        return (
          <div
            className={`toast toast-${item.kind}`}
            data-toast-kind={item.kind}
            key={item.id}
            role={alert ? "alert" : "status"}
            aria-live={alert ? "assertive" : "polite"}
            aria-atomic="true"
          >
            <span className="toast-icon" aria-hidden="true">
              <Icon
                size={16}
                className={item.kind === "loading" ? "spin" : ""}
              />
            </span>
            <span className="toast-copy">
              <strong>{tr(item.title)}</strong>
              {item.detail && <span>{tr(item.detail)}</span>}
            </span>
            <button
              className="icon-button toast-dismiss"
              aria-label={tr("Dismiss notification")}
              onClick={() => toast.dismiss(item.id)}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
