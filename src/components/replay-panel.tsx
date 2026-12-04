"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  FastForward,
  RotateCcw,
  Square,
} from "lucide-react";
import type { ReplaySample } from "@/lib/backend/replay";
import { formatDuration, getSampleAtTime } from "@/lib/backend/replay-playback";
import { useI18n } from "@/lib/i18n";
import { ReplayTelemetry } from "./replay-telemetry";
import type { MissionOverlay } from "./backend/replay-missions";

const ReplayMap = dynamic(
  () => import("./replay-map").then((m) => m.ReplayMap),
  { ssr: false },
);

// Playback state is local. This component never opens a live stream or sends commands.
export function ReplayPanel({
  samples,
  overlay = null,
}: {
  samples: ReplaySample[];
  overlay?: MissionOverlay | null;
}) {
  const tr = useI18n();
  const start = samples[0]?.timestamp ?? 0;
  const duration = Math.max(0, (samples.at(-1)?.timestamp ?? start) - start);
  const [playback, setPlayback] = useState({
    offset: 0,
    playing: false,
    speed: 1,
  });
  const { offset, playing, speed } = playback;
  useEffect(() => {
    if (!playing) return;
    let previous = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const elapsed = (now - previous) * speed;
      previous = now;
      setPlayback((s) => {
        const next = Math.min(duration, s.offset + elapsed);
        return { ...s, offset: next, playing: next < duration };
      });
    }, 100);
    return () => clearInterval(timer);
  }, [playing, speed, duration]);
  const seek = (next: number) =>
    setPlayback((s) => ({
      ...s,
      offset: Math.max(0, Math.min(duration, next)),
    }));
  const current = getSampleAtTime(start + offset, samples);
  if (!samples.length)
    return (
      <div className="panel replay-panel">
        <ReplayMap
          samples={samples}
          currentSample={null}
          isPaused
          overlay={overlay}
        />
      </div>
    );
  return (
    <div className="panel replay-panel">
      <ReplayMap
        samples={samples}
        currentSample={current}
        isPaused={!playing}
        overlay={overlay}
      />
      <ReplayTelemetry currentSample={current} />
      <div className="controls-row">
        <button
          className="button icon"
          onClick={() => seek(0)}
          title={tr("Start from beginning")}
        >
          <SkipBack size={16} />
        </button>
        <button
          className="button icon"
          onClick={() => seek(offset - 5000)}
          title={tr("Rewind 5 seconds")}
        >
          <RotateCcw size={16} />
        </button>
        <button
          className="button icon"
          disabled={!duration}
          onClick={() =>
            setPlayback((s) => ({
              ...s,
              offset: s.offset >= duration ? 0 : s.offset,
              playing: !s.playing,
            }))
          }
          title={tr(playing ? "Pause" : "Play")}
        >
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <button
          className="button icon"
          onClick={() => seek(offset + 5000)}
          title={tr("Forward 5 seconds")}
        >
          <FastForward size={16} />
        </button>
        <button
          className="button icon"
          onClick={() =>
            setPlayback((s) => ({ ...s, offset: duration, playing: false }))
          }
          title={tr("Go to end")}
        >
          <SkipForward size={16} />
        </button>
        <button
          className="button icon"
          onClick={() =>
            setPlayback((s) => ({ ...s, offset: 0, playing: false }))
          }
          title={tr("Stop playback")}
        >
          <Square size={16} />
        </button>
        <label>
          {tr("Playback speed")}{" "}
          <select
            aria-label={tr("Playback speed")}
            value={speed}
            onChange={(e) =>
              setPlayback((s) => ({ ...s, speed: Number(e.target.value) }))
            }
          >
            {[0.5, 1, 2, 4].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {tr("Replay timeline")}
        <input
          type="range"
          aria-label={tr("Replay timeline")}
          min={0}
          max={duration}
          step={100}
          value={offset}
          onChange={(e) => seek(Number(e.target.value))}
          disabled={!duration}
        />
      </label>
      <p className="mono" data-testid="replay-elapsed">
        {formatDuration(offset)} / {formatDuration(duration)} ·{" "}
        {playing ? `${speed}×` : tr("Paused")}
      </p>
    </div>
  );
}
