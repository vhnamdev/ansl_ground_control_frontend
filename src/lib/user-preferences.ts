"use client";

import type { BackendApi } from "./backend/api";
import { useBackend } from "./backend/store";
import { useGcs } from "./store";

import type { SupportedLanguage } from "./store";
export type { SupportedLanguage };

export const isSupportedLanguage = (v: unknown): v is SupportedLanguage =>
  v === "en" || v === "ko" || v === "vi";

export function preferenceFallbackKey(subject: string) {
  return `ansl-user-preferences:${subject}`;
}

export function readPreferenceFallback(subject: string) {
  try {
    return JSON.parse(
      localStorage.getItem(preferenceFallbackKey(subject)) ?? "null",
    ) as {
      language?: SupportedLanguage;
      onboardingCompleted?: boolean;
    } | null;
  } catch {
    return null;
  }
}

export function writePreferenceFallback(
  subject: string,
  value: { language: SupportedLanguage; onboardingCompleted: boolean },
) {
  localStorage.setItem(preferenceFallbackKey(subject), JSON.stringify(value));
}

export async function setPreferredLanguage(language: SupportedLanguage) {
  useGcs.getState().setLanguage(language);
  const { api, principal } = useBackend.getState();
  if (!api || !principal) return;
  try {
    const { preferences } = await api.users.updateMyPreferences({ language });
    writePreferenceFallback(principal.subject, {
      language,
      onboardingCompleted: !!preferences?.onboardingCompletedAt,
    });
  } catch {
    const previous = readPreferenceFallback(principal.subject);
    writePreferenceFallback(principal.subject, {
      language,
      onboardingCompleted: previous?.onboardingCompleted ?? false,
    });
  }
}

export async function completeOnboarding(
  api: BackendApi,
  subject: string,
  language: SupportedLanguage,
) {
  const now = Date.now();
  try {
    await api.users.updateMyPreferences({
      language,
      onboardingCompletedAt: {
        seconds: BigInt(Math.floor(now / 1000)),
        nanos: (now % 1000) * 1_000_000,
      },
    });
    writePreferenceFallback(subject, {
      language,
      onboardingCompleted: true,
    });
  } catch {
    writePreferenceFallback(subject, {
      language,
      onboardingCompleted: true,
    });
  }
}
