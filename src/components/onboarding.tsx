"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Bot,
  Gamepad2,
  Languages,
  List,
  Map,
  Route,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { useGcs, type Section } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import {
  completeOnboarding,
  readPreferenceFallback,
  writePreferenceFallback,
  type SupportedLanguage,
  isSupportedLanguage,
} from "@/lib/user-preferences";
import { Modal } from "./ui";

type TourStep = {
  title: string;
  body: string;
  selector?: string;
  section?: Section;
  Icon: typeof Sparkles;
  addRobot?: boolean;
};

export function Onboarding({ replayKey }: { replayKey: number }) {
  const tr = useI18n();
  const api = useBackend((state) => state.api);
  const principal = useBackend((state) => state.principal);
  const subject = principal?.subject;
  const language = useGcs((state) => state.language);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const isMember = principal?.roles.includes("member") ?? false;
  const steps = useMemo<TourStep[]>(
    () => [
      {
        title: "Welcome to ANSL Ground Control",
        body: "This short tour shows where to monitor robots, choose control modes, stop motion, and plan missions. It never controls a robot.",
        Icon: Sparkles,
      },
      {
        title: "Choose your language",
        body: "You can change this later from the top bar or workspace settings.",
        Icon: Languages,
      },
      {
        title: "Fleet list",
        body: "Choose a robot here to make its map marker, telemetry, and controls current.",
        selector: '[data-tour="fleet"]',
        section: "operations",
        Icon: List,
      },
      {
        title: "Live map",
        body: "The map shows reported robot positions. A missing GPS fix is never replaced with a guessed location.",
        selector: '[data-tour="map"]',
        section: "operations",
        Icon: Map,
      },
      {
        title: "Robot panel",
        body: "Inspect live telemetry, health, connection state, and the selected robot before operating.",
        selector: '[data-tour="robot-panel"]',
        section: "operations",
        Icon: Bot,
      },
      {
        title: "Manual, Mission, and AI",
        body: "These modes choose who drives. Selecting a mode does not arm the robot or acquire control.",
        selector: '[data-tour="control-modes"]',
        section: "operations",
        Icon: Gamepad2,
      },
      {
        title: "STOP",
        body: "Network STOP is always separate from the physical emergency stop. The tour never presses it.",
        selector: '[data-tour="stop"]',
        section: "operations",
        Icon: ShieldAlert,
      },
      {
        title: "Missions",
        body: "Plan, validate, upload, and monitor routes in the mission workspace.",
        selector: '[data-tour="missions"]',
        section: "missions",
        Icon: Route,
      },
      ...(isMember
        ? [
            {
              title: "Add your first robot",
              body: "Open the setup wizard to register and connect a vehicle when you are ready.",
              section: "robots" as Section,
              Icon: Bot,
              addRobot: true,
            },
          ]
        : []),
    ],
    [isMember],
  );

  useEffect(() => {
    if (!api || !subject) return;
    let active = true;
    // Depend on identity, not the principal object refreshed by fleet streams.
    // Cleanup may discard a pending response; a new effect must still load it.
    void api.users
      .getMyPreferences({})
      .then(({ preferences }) => {
        if (!active) return;
        if (isSupportedLanguage(preferences?.language))
          useGcs.getState().setLanguage(preferences.language);
        writePreferenceFallback(subject, {
          language: isSupportedLanguage(preferences?.language)
            ? preferences.language
            : "en",
          onboardingCompleted: !!preferences?.onboardingCompletedAt,
        });
        if (!preferences?.onboardingCompletedAt) {
          setStep(0);
          setOpen(true);
        }
      })
      .catch(() => {
        if (!active) return;
        const fallback = readPreferenceFallback(subject);
        if (fallback?.language)
          useGcs.getState().setLanguage(fallback.language);
        if (!fallback?.onboardingCompleted) {
          setStep(0);
          setOpen(true);
        }
      });
    return () => {
      active = false;
    };
  }, [api, subject]);

  useEffect(() => {
    if (!replayKey || !principal) return;
    const timer = setTimeout(() => {
      setStep(0);
      setOpen(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [principal, replayKey]);

  const current = steps[Math.min(step, steps.length - 1)];
  useEffect(() => {
    if (!open || !current) return;
    if (current.section) useGcs.getState().setSection(current.section);
    const frame = requestAnimationFrame(() => {
      document
        .querySelector(current.selector ?? "__no_tour_target__")
        ?.classList.add("tour-highlight");
    });
    return () => {
      cancelAnimationFrame(frame);
      document
        .querySelectorAll(".tour-highlight")
        .forEach((element) => element.classList.remove("tour-highlight"));
    };
  }, [current, open]);

  if (!open || !api || !principal || !current) return null;

  async function finish(addRobot = false) {
    if (!api || !principal) return;
    setSaving(true);
    await completeOnboarding(
      api,
      principal.subject,
      language as SupportedLanguage,
    );
    setSaving(false);
    setOpen(false);
    if (addRobot) {
      useGcs.getState().setSection("robots");
      useGcs.getState().openRobotDialog();
    }
  }

  const last = step === steps.length - 1;
  const StepIcon = current.Icon;
  return (
    <Modal title={tr(current.title)} onClose={() => void finish()}>
      <div className="onboarding-progress" aria-label={tr("Tour progress")}>
        {steps.map((item, index) => (
          <span
            key={item.title}
            className={index <= step ? "active" : ""}
            aria-current={index === step ? "step" : undefined}
          />
        ))}
      </div>
      <div className="onboarding-copy">
        <StepIcon aria-hidden="true" />
        <p>{tr(current.body)}</p>
      </div>
      {step === 1 && (
        <fieldset className="onboarding-language">
          <legend>{tr("Interface language")}</legend>
          {[
            ["en", "English"],
            ["ko", "한국어"],
            ["vi", "Tiếng Việt"],
          ].map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="onboarding-language"
                value={value}
                checked={language === value}
                onChange={() =>
                  useGcs.getState().setLanguage(value as SupportedLanguage)
                }
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      <p className="small muted">
        {tr(
          "This tour only explains the interface. It sends no commands and acquires no control lease.",
        )}
      </p>
      <div className="robot-form-actions onboarding-actions">
        <button
          type="button"
          className="button"
          disabled={saving}
          onClick={() => void finish()}
        >
          {tr("Skip tour")}
        </button>
        {step > 0 && (
          <button
            type="button"
            className="button"
            onClick={() => setStep((value) => value - 1)}
          >
            {tr("Back")}
          </button>
        )}
        {current.addRobot ? (
          <button
            type="button"
            className="button primary"
            disabled={saving}
            onClick={() => void finish(true)}
          >
            {tr("Add your first robot")}
          </button>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={saving}
            onClick={() =>
              last ? void finish() : setStep((value) => value + 1)
            }
          >
            {tr(last ? "Finish tour" : "Next")}
          </button>
        )}
      </div>
    </Modal>
  );
}
