// Pure data shaping for the team explanation view (no imports, so node unit tests can load it).
export type StepLike = {
  kind: string;
  name: string;
  permission?: string;
  detail?: string;
  ok: boolean;
};
export type SlotLike = { text: string; label: string };
export type Seg = { text: string; label?: string };

/** Splits the sentence into plain and slot-highlighted spans (first free, case-insensitive match per slot). */
export function segments(text: string, slots: SlotLike[]): Seg[] {
  const hay = text.toLowerCase();
  const hits: { from: number; to: number; label: string }[] = [];
  for (const s of slots) {
    const needle = s.text.toLowerCase();
    if (!needle) continue;
    let from = hay.indexOf(needle);
    const taken = (f: number) =>
      hits.some((h) => f < h.to && f + needle.length > h.from);
    while (from >= 0 && taken(from)) from = hay.indexOf(needle, from + 1);
    if (from >= 0)
      hits.push({ from, to: from + needle.length, label: s.label });
  }
  hits.sort((a, b) => a.from - b.from);
  const out: Seg[] = [];
  let at = 0;
  for (const h of hits) {
    if (h.from > at) out.push({ text: text.slice(at, h.from) });
    out.push({ text: text.slice(h.from, h.to), label: h.label });
    at = h.to;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

export type Stage = "input" | "nlu" | "goal" | "step" | "proposals" | "done";

/** Playback order: input, nlu (if any), goal, one entry per step (k = steps shown), proposals, done. */
export function stages(
  nSteps: number,
  hasNlu: boolean,
): { stage: Stage; k: number }[] {
  const s: { stage: Stage; k: number }[] = [{ stage: "input", k: 0 }];
  if (hasNlu) s.push({ stage: "nlu", k: 0 });
  s.push({ stage: "goal", k: 0 });
  for (let k = 1; k <= nSteps; k++) s.push({ stage: "step", k });
  return [
    ...s,
    { stage: "proposals", k: nSteps },
    { stage: "done", k: nSteps },
  ];
}

/** The n best-scored acts, highest first. */
export function topActs<T extends { score: number }>(acts: T[], n = 3): T[] {
  return [...acts].sort((a, b) => b.score - a.score).slice(0, n);
}

/** [lat, lon] of a go_to target "point:lat,lon", else undefined. */
export function pointTarget(target: unknown): [number, number] | undefined {
  const m = /^point:(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/.exec(
    String(target ?? ""),
  );
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

/** Next free pin id: pin-1, pin-2, ... */
export function nextPinId(detections: { id: string }[]): string {
  const n = detections.map((d) => /^pin-(\d+)$/.exec(d.id)?.[1]);
  return `pin-${Math.max(0, ...n.map(Number).filter(Number.isFinite)) + 1}`;
}

/** Length in metres of a [lat, lon] polyline (equirectangular, fine at route scale). */
export function routeLengthM(route: [number, number][]): number {
  let m = 0;
  for (let i = 1; i < route.length; i++) {
    const [a, b] = [route[i - 1], route[i]];
    const dy = (b[0] - a[0]) * 111320;
    const dx = (b[1] - a[1]) * 111320 * Math.cos((a[0] * Math.PI) / 180);
    m += Math.hypot(dx, dy);
  }
  return Math.round(m);
}
