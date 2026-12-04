"use client";
// Small shared UI pieces: icons, badges, battery, status, sparkline, modal.
import { useI18n } from "@/lib/i18n";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import {
  CarFront,
  Ship,
  Plane,
  Bot,
  Battery,
  Signal,
  Check,
  AlertTriangle,
  Info,
  X,
} from "lucide-react";
import type { Robot, VehicleType, EventEntry } from "@/lib/fleet";

/** Floating map panels must not clip command confirmations or fleet dialogs. */
export const OverlayModalContext = createContext(false);

export function VehicleIcon({
  type,
  size = 19,
}: {
  type: VehicleType;
  size?: number;
}) {
  const Icon =
    type === "UGV"
      ? CarFront
      : type === "USV"
        ? Ship
        : type === "UAV"
          ? Plane
          : Bot;
  return <Icon size={size} />;
}
export function Badge({
  children,
  tone = "muted",
}: {
  children: React.ReactNode;
  tone?: string;
}) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
export function BatteryIndicator({
  value,
  known,
}: {
  value: number;
  known?: boolean;
}) {
  const tr = useI18n();
  return (
    <span
      className={`battery-value ${value > 0 && value < 30 ? "warning-text" : ""}`}
    >
      <Battery size={14} />
      {known === false || (known === undefined && value === 0)
        ? "—"
        : tr(`${Number.isFinite(value) ? Math.round(value) : "—"}%`)}
    </span>
  );
}
export function RobotStatus({ robot }: { robot: Robot }) {
  const tr = useI18n();
  return (
    <span className={`status-text ${robot.status}`}>
      <i
        className={`dot ${robot.status === "online" ? "green" : robot.status === "stale" ? "amber" : "gray"}`}
      />
      {robot.status === "online"
        ? tr("Online")
        : robot.status === "stale"
          ? tr("Stale")
          : tr("Offline")}
    </span>
  );
}
export function Connection() {
  const tr = useI18n();
  return (
    <span className="connection">
      <Signal size={13} />
      {tr("Local simulator")}
    </span>
  );
}
export function EventIcon({ severity }: { severity: EventEntry["severity"] }) {
  return (
    <span className={`event-icon ${severity}`}>
      {severity === "success" ? (
        <Check size={12} />
      ) : severity === "warning" ? (
        <AlertTriangle size={12} />
      ) : (
        <Info size={12} />
      )}
    </span>
  );
}
export function Sparkline({
  seed = 0,
  color = "#b5ed75",
  large = false,
}: {
  seed?: number;
  color?: string;
  large?: boolean;
}) {
  const tr = useI18n();
  const points = Array.from(
    { length: 40 },
    (_, i) =>
      `${i * 4},${25 - Math.sin(i * 0.52 + seed) * 6 - Math.cos(i * 1.7 + seed) * 3 - i * 0.2}`,
  ).join(" ");
  return (
    <svg
      viewBox="0 0 156 40"
      className={large ? "sparkline large" : "sparkline"}
      aria-label={tr("Simulated telemetry trend")}
      role="img"
    >
      <path
        d={`M0,40 L${points.replaceAll(" ", " L")} L156,40 Z`}
        fill={color}
        opacity=".06"
      />
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const tr = useI18n();
  const portal = useContext(OverlayModalContext);
  const dialog = useRef<HTMLElement>(null);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    if (!element) return;
    const focusable = () =>
      Array.from(
        element.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]',
        ),
      ).filter((node) => node.offsetParent !== null);
    if (!element.contains(document.activeElement)) focusable()[0]?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    element.addEventListener("keydown", handleKey);
    return () => {
      element.removeEventListener("keydown", handleKey);
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const content = (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        ref={dialog}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr(title)}
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>{title}</h2>
          <button
            className="icon-button"
            onClick={onClose}
            aria-label={tr("Close dialog")}
          >
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
  return portal && typeof document !== "undefined"
    ? createPortal(content, document.body)
    : content;
}
export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
