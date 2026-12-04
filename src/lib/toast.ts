import { create } from "zustand";

export type ToastKind = "success" | "error" | "warning" | "info" | "loading";

export type ToastMessage = {
  title: string;
  detail?: string;
};

export type ToastItem = ToastMessage & {
  id: string;
  kind: ToastKind;
};

type ToastState = {
  items: ToastItem[];
  upsert: (item: ToastItem) => void;
  dismiss: (id: string) => void;
  clear: () => void;
};

const MAX_VISIBLE = 4;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let sequence = 0;

export const useToastStore = create<ToastState>((set) => ({
  items: [],
  upsert: (item) =>
    set((state) => ({
      items: [
        item,
        ...state.items.filter((toast) => toast.id !== item.id),
      ].slice(0, MAX_VISIBLE),
    })),
  dismiss: (id) => {
    const timer = timers.get(id);
    if (timer) clearTimeout(timer);
    timers.delete(id);
    set((state) => ({ items: state.items.filter((toast) => toast.id !== id) }));
  },
  clear: () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    set({ items: [] });
  },
}));

function id() {
  sequence += 1;
  return `toast-${Date.now().toString(36)}-${sequence.toString(36)}`;
}

function duration(kind: ToastKind) {
  if (kind === "loading") return 0;
  if (kind === "error" || kind === "warning") return 8_000;
  return 4_000;
}

function scheduleDismiss(toastId: string, kind: ToastKind) {
  const old = timers.get(toastId);
  if (old) clearTimeout(old);
  timers.delete(toastId);
  const delay = duration(kind);
  if (!delay) return;
  timers.set(
    toastId,
    setTimeout(() => useToastStore.getState().dismiss(toastId), delay),
  );
}

function show(kind: ToastKind, message: string | ToastMessage, toastId = id()) {
  const content = typeof message === "string" ? { title: message } : message;
  useToastStore.getState().upsert({ id: toastId, kind, ...content });
  scheduleDismiss(toastId, kind);
  return toastId;
}

type PromiseMessage<T> =
  ToastMessage | string | ((value: T) => ToastMessage | string);

function resolveMessage<T>(message: PromiseMessage<T>, value: T) {
  return typeof message === "function" ? message(value) : message;
}

export const toast = {
  success: (message: string | ToastMessage) => show("success", message),
  error: (message: string | ToastMessage, toastId?: string) =>
    show("error", message, toastId),
  warning: (message: string | ToastMessage) => show("warning", message),
  info: (message: string | ToastMessage) => show("info", message),
  loading: (message: string | ToastMessage) => show("loading", message),
  dismiss: (toastId: string) => useToastStore.getState().dismiss(toastId),
  promise: async <T>(
    promise: Promise<T>,
    messages: {
      loading: string | ToastMessage;
      success: PromiseMessage<T>;
      error: PromiseMessage<unknown>;
    },
  ) => {
    const toastId = id();
    const loadingTimer = setTimeout(
      () => show("loading", messages.loading, toastId),
      300,
    );
    try {
      const value = await promise;
      clearTimeout(loadingTimer);
      show("success", resolveMessage(messages.success, value), toastId);
      return value;
    } catch (error) {
      clearTimeout(loadingTimer);
      show("error", resolveMessage(messages.error, error), toastId);
      throw error;
    }
  },
};

/** Compatibility wrapper for existing screens that accept notify(message). */
export function notify(message: string) {
  toast.success(message);
}
