"use client";
// Artificial horizon + compass rose for the selected robot's card.
import { useId } from "react";
import { useI18n } from "@/lib/i18n";
import {
  compassRotation,
  horizonTransform,
  normalizeHeading,
  staleCaption,
  PITCH_PX_PER_DEG,
} from "@/lib/attitude-geometry";

const R = 36; // gauge radius, viewBox is 80x80
const SMOOTH = { transition: "transform 0.4s linear" };

export function AttitudeCompass({
  rollDeg,
  pitchDeg,
  headingDeg,
  stale,
}: {
  /** undefined = unknown (never drawn as zero) */
  rollDeg?: number;
  pitchDeg?: number;
  headingDeg?: number;
  stale?: boolean;
}) {
  const tr = useI18n();
  const clipId = useId();
  const h = horizonTransform(rollDeg, pitchDeg);
  const cap = staleCaption(stale, normalizeHeading(headingDeg), h !== null);
  const rose = compassRotation(headingDeg);
  const heading = normalizeHeading(headingDeg);
  const ladder = [-20, -10, 10, 20];
  return (
    <div
      className={`attitude-compass ${stale ? "stale" : ""}`}
      data-testid="attitude-compass"
    >
      <figure>
        <svg viewBox="-40 -40 80 80" role="img" aria-label={tr("Attitude")}>
          <defs>
            <clipPath id={clipId}>
              <circle r={R} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipId})`}>
            {h ? (
              <g
                style={{
                  ...SMOOTH,
                  transform: `rotate(${h.rotateDeg}deg)`,
                }}
              >
                <g
                  style={{
                    ...SMOOTH,
                    transform: `translateY(${h.offsetPx}px)`,
                  }}
                >
                  <rect
                    x="-120"
                    y="-120"
                    width="240"
                    height="120"
                    className="att-sky"
                  />
                  <rect
                    x="-120"
                    y="0"
                    width="240"
                    height="120"
                    className="att-ground"
                  />
                  <line x1="-120" x2="120" className="att-line" />
                  {ladder.map((p) => (
                    <line
                      key={p}
                      x1={p % 20 === 0 ? -12 : -7}
                      x2={p % 20 === 0 ? 12 : 7}
                      y1={-p * PITCH_PX_PER_DEG}
                      y2={-p * PITCH_PX_PER_DEG}
                      className="att-tick"
                    />
                  ))}
                </g>
              </g>
            ) : (
              <rect
                x="-40"
                y="-40"
                width="80"
                height="80"
                className="att-none"
              />
            )}
          </g>
          <circle r={R} className="att-ring" />
          {/* fixed aircraft symbol */}
          <path d="M-16 0H-5L0 5L5 0H16" className="att-plane" />
          {!h && (
            <text y="3" className="att-text">
              {tr("no attitude")}
            </text>
          )}
        </svg>
      </figure>
      <figure>
        <svg viewBox="-40 -40 80 80" role="img" aria-label={tr("Compass")}>
          <circle r={R} className="cmp-face" />
          {rose !== null && (
            <g style={{ ...SMOOTH, transform: `rotate(${rose}deg)` }}>
              {Array.from({ length: 36 }, (_, i) => (
                <line
                  key={i}
                  y1={-R + 1}
                  y2={i % 9 === 0 ? -R + 8 : i % 3 === 0 ? -R + 5 : -R + 3}
                  transform={`rotate(${i * 10})`}
                  className="cmp-tick"
                />
              ))}
              {(
                [
                  ["N", 0],
                  ["E", 90],
                  ["S", 180],
                  ["W", 270],
                ] as const
              ).map(([l, a]) => (
                <text
                  key={l}
                  y={-R + 17}
                  transform={`rotate(${a})`}
                  className={l === "N" ? "cmp-n" : "cmp-l"}
                >
                  {l}
                </text>
              ))}
            </g>
          )}
          {/* lubber line: current heading is always up */}
          <path d="M0 -30 L-3 -36 L3 -36 Z" className="cmp-mark" />
          <text
            y="5"
            className={`cmp-heading ${stale ? "cmp-stale" : ""}`}
            data-testid="compass-heading"
          >
            {heading === null ? tr("no heading") : `${Math.round(heading)}°`}
          </text>
        </svg>
      </figure>
      {cap && (
        <p className="att-caption" data-testid="attitude-stale">
          {tr(cap.key)}
          {cap.heading !== null && ` · ${tr("last")} ${cap.heading}°`}
        </p>
      )}
    </div>
  );
}
