"use client";
// Theme and language controls.
import { useEffect } from "react";
import { Sun, Moon, Languages, Presentation } from "lucide-react";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import {
  setPreferredLanguage,
  type SupportedLanguage,
} from "@/lib/user-preferences";
export function AppearanceControls() {
  const theme = useGcs((s) => s.theme);
  const language = useGcs((s) => s.language);
  const density = useGcs((s) => s.density);
  const presentation = useGcs((s) => s.presentation);
  const tr = useI18n();
  // Until the user picks a theme, follow the OS light/dark setting.
  useEffect(() => {
    const os = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      if (!useGcs.getState().themeChosen)
        useGcs.setState({ theme: os.matches ? "dark" : "light" });
    };
    follow();
    os.addEventListener("change", follow);
    return () => os.removeEventListener("change", follow);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = language === "vi" ? "vi-VN" : language;
  }, [theme, language]);
  useEffect(() => {
    document.documentElement.dataset.density = density;
    document.documentElement.dataset.presentation = presentation ? "on" : "off";
  }, [density, presentation]);
  return (
    <div className="appearance-controls">
      <button
        className="icon-button theme-toggle"
        aria-label={
          theme === "dark"
            ? tr("Switch to light mode")
            : tr("Switch to dark mode")
        }
        title={
          theme === "dark"
            ? tr("Switch to light mode")
            : tr("Switch to dark mode")
        }
        onClick={() =>
          useGcs.getState().setTheme(theme === "dark" ? "light" : "dark")
        }
      >
        {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
      </button>
      <button
        className={`icon-button presentation-toggle ${presentation ? "active" : ""}`}
        aria-label={tr("Presentation mode")}
        aria-pressed={presentation}
        title={tr(
          "Presentation mode: larger labels, only the map, robot cards and STOP",
        )}
        onClick={() => useGcs.getState().setPresentation(!presentation)}
      >
        <Presentation size={17} />
      </button>
      <label className="language-control">
        <Languages size={14} />
        <span className="language-code" aria-hidden="true">
          {language.toUpperCase()}
        </span>
        <select
          value={language}
          onChange={(e) =>
            void setPreferredLanguage(e.target.value as SupportedLanguage)
          }
          aria-label={tr("Interface language")}
        >
          <option value="en">English</option>
          <option value="ko">한국어</option>
          <option value="vi">Tiếng Việt</option>
        </select>
      </label>
    </div>
  );
}

export function PreferenceFields() {
  const tr = useI18n();
  const theme = useGcs((s) => s.theme);
  const language = useGcs((s) => s.language);
  const density = useGcs((s) => s.density);
  const presentation = useGcs((s) => s.presentation);
  return (
    <div className="settings-group">
      <h3>
        <Languages size={17} />
        {tr("Appearance & language")}
      </h3>
      <div className="preference-fields">
        <label className="field-label">
          {tr("Theme")}
          <select
            aria-label={tr("Theme")}
            value={theme}
            onChange={(e) =>
              useGcs.getState().setTheme(e.target.value as "light" | "dark")
            }
          >
            <option value="dark">{tr("Dark")}</option>
            <option value="light">{tr("Light")}</option>
          </select>
        </label>
        <label className="field-label">
          {tr("Language")}
          <select
            aria-label={tr("Language")}
            value={language}
            onChange={(e) =>
              void setPreferredLanguage(e.target.value as SupportedLanguage)
            }
          >
            <option value="en">English</option>
            <option value="ko">한국어</option>
            <option value="vi">Tiếng Việt</option>
          </select>
        </label>
        <label className="field-label">
          {tr("Text density")}
          <select
            aria-label={tr("Text density")}
            value={density}
            onChange={(e) =>
              useGcs
                .getState()
                .setDensity(e.target.value as "comfortable" | "compact")
            }
          >
            <option value="comfortable">{tr("Comfortable")}</option>
            <option value="compact">{tr("Compact")}</option>
          </select>
        </label>
        <label className="field-label">
          {tr("Presentation mode")}
          <input
            type="checkbox"
            aria-label={tr("Presentation mode")}
            checked={presentation}
            onChange={(e) =>
              useGcs.getState().setPresentation(e.target.checked)
            }
          />
        </label>
      </div>
    </div>
  );
}
