/**
 * Replay Playback Utility — timeline and playback controls.
 * Manages Play/Pause, seek, speed, and current sample selection.
 * Does NOT interact with live store.
 */

import type { ReplaySample } from "@/lib/backend/replay";

export type PlaybackState = {
  isPlaying: boolean;
  currentTime: number; // milliseconds since epoch
  playbackSpeed: number; // 0.5x, 1x, 2x, 4x
  pausedAt: number | null; // timestamp when paused
  timerId: number | null; // animation frame or interval id
};

export type PlaybackOptions = {
  samples: ReplaySample[];
  onSeek: (timestamp: number) => void;
  onSampleChange: (sample: ReplaySample) => void;
};

export type PlaybackResult = {
  state: PlaybackState;
  currentSample: ReplaySample | null;
  elapsed: string;
  duration: string;
  progressPercent: number;
};

export function formatTime(ms: number): string {
  const date = new Date(ms);
  return date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatDuration(totalMs: number): string {
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1_000);

  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  return `${minutes}m ${seconds}s`;
}

export function getSampleAtTime(
  timestamp: number,
  samples: ReplaySample[],
): ReplaySample | null {
  if (samples.length === 0) return null;

  // If timestamp is before first sample, return first
  if (timestamp < samples[0].timestamp) return samples[0];

  // If timestamp is after last sample, return last
  if (timestamp >= samples[samples.length - 1].timestamp) {
    return samples[samples.length - 1];
  }

  // Binary search for the closest sample at or before timestamp
  let left = 0;
  let right = samples.length - 1;

  while (left < right) {
    const mid = Math.floor((left + right + 1) / 2);
    if (samples[mid].timestamp <= timestamp) {
      left = mid;
    } else {
      right = mid - 1;
    }
  }

  return samples[left];
}
