"use client";
// Team page: roles, search area, leases, text commands (proposals), STOP.
import { useEffect, useRef, useState } from "react";
import { VehicleType } from "@/gen/orgcs/urp/v1/common_pb";
import { useBackend, visibleRegistry } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { PlanTree } from "./team-explain";
import {
  endTeam,
  interpretText,
  pollDetections,
  dispatch,
  startTeam,
  stopTeam,
} from "@/lib/backend/team-actions";
import { useTeam, type Proposal, type TeamRole } from "@/lib/team-store";
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { parseFrameStatus, sharedFrame } from "@/lib/frame-alignment";

const roles: TeamRole[] = ["scout", "supply", "approach"];
const msg = (e: unknown) => (e instanceof Error ? e.message : apiError(e));

/** Always visible while a team is picked: STOP every team robot, no confirmation. */
export function TeamStopButton() {
  const tr = useI18n();
  const count = useTeam((s) => Object.keys(s.roles).length);
  if (!count) return null;
  return (
    <button
      className="button team-stop"
      onClick={() =>
        void stopTeam().then(
          () => toast.success(tr("STOP sent to the team")),
          (e) => toast.error({ title: tr("STOP failed"), detail: msg(e) }),
        )
      }
    >
      {tr("Stop team")}
    </button>
  );
}

const argsSummary = (a: Record<string, unknown>) =>
  Object.entries(a)
    .map(([k, v]) => {
      const t =
        typeof v === "number"
          ? String(Math.round(v * 1e5) / 1e5)
          : JSON.stringify(v);
      return `${k}=${t.length > 40 ? `${t.slice(0, 40)}…` : t}`;
    })
    .join(", ");

const MAX_REC_S = 30;
const REC_MIME = "audio/webm;codecs=opus";

/** Click to start, click to stop (auto-stops at 30 s). Hands the transcript to onText; never acts on audio. */
function VoiceRecorder({ onText }: { onText: (t: string) => void }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const [state, setState] = useState<"idle" | "rec" | "busy">("idle");
  const [secs, setSecs] = useState(0);
  const [err, setErr] = useState("");
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
      if (rec.current?.state === "recording") rec.current.stop();
    },
    [],
  );

  function stop() {
    if (timer.current) clearInterval(timer.current);
    if (rec.current?.state === "recording") rec.current.stop();
  }

  async function start() {
    setErr("");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      setErr(`${tr("Microphone unavailable")}: ${msg(e)}`);
      return;
    }
    const chunks: Blob[] = [];
    const r = new MediaRecorder(stream, { mimeType: REC_MIME });
    rec.current = r;
    r.ondataavailable = (e) => chunks.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      setState("busy");
      void (async () => {
        try {
          const audio = new Uint8Array(
            await new Blob(chunks, { type: REC_MIME }).arrayBuffer(),
          );
          const res = await api?.team.transcribe({
            audio,
            mime: REC_MIME,
            lang: "auto",
          });
          onText(res?.text ?? "");
        } catch (e) {
          setErr(msg(e));
        } finally {
          setState("idle");
        }
      })();
    };
    r.start();
    setSecs(0);
    setState("rec");
    timer.current = setInterval(
      () =>
        setSecs((n) => {
          if (n + 1 >= MAX_REC_S) stop();
          return n + 1;
        }),
      1000,
    );
  }

  return (
    <div className="team-voice">
      <button
        type="button"
        className="button primary"
        aria-pressed={state === "rec"}
        disabled={state === "busy"}
        onClick={() => (state === "rec" ? stop() : void start())}
      >
        {state === "rec" ? tr("Stop recording") : tr("Record")}
      </button>
      {state === "rec" && (
        <span role="timer">
          {secs}s / {MAX_REC_S}s
        </span>
      )}
      {state === "busy" && <span>{tr("Transcribing")}</span>}
      {err && (
        <span role="alert" className="backend-error">
          {err}
        </span>
      )}
    </div>
  );
}

export function TeamPanel() {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const registry = useBackend((s) => s.registry);
  const health = useBackend((s) => s.health);
  const {
    roles: picked,
    area,
    drawing,
    started,
    proposals,
    reply,
    detections,
    goal,
    plan,
    trace,
    mode,
    exploreRadiusM,
    explainShow,
    autoDispatch,
    explore,
  } = useTeam();
  const patch = useTeam((s) => s.patch);
  const [text, setText] = useState("");
  const [voice, setVoice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const since = useRef(new Date());
  const seen = useRef(new Set<string>());

  useEffect(() => {
    if (!started) return;
    since.current = new Date(Date.now() - 1000);
    seen.current = new Set();
    const poll = () => void pollDetections(since.current, seen.current);
    poll();
    const id = setInterval(poll, 3000);
    return () => clearInterval(id);
  }, [started]);

  const dismiss = (id: string) =>
    patch({
      proposals: useTeam.getState().proposals.filter((p) => p.id !== id),
    });

  async function guarded(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }

  function toggle(id: string, on: boolean) {
    const next = { ...picked };
    if (on) next[id] = "scout";
    else delete next[id];
    patch({ roles: next });
  }

  async function interpret() {
    if (!api || !text.trim()) return;
    const t = text;
    setText("");
    await interpretText(t);
  }

  const send = (p: Proposal) => dispatch(p.id);

  const robots = visibleRegistry(registry);
  const realRobots = Object.keys(picked).filter(
    (id) => registry[id]?.identity?.simulated === false,
  );
  const ownExplore =
    mode === "explore" &&
    Object.keys(picked).length === 2 &&
    Object.keys(picked).every(
      (id) => registry[id]?.vehicleType === VehicleType.UGV,
    );
  const frameWarning =
    !ownExplore &&
    realRobots.length >= 2 &&
    !sharedFrame(realRobots.map((id) => parseFrameStatus(health[id]?.health)));
  return (
    <div className="team-panel">
      <h2>{tr("Team")}</h2>
      {frameWarning && (
        <p className="merge-warning" role="alert">
          {tr(
            "Real robots are not in one shared SLAM frame: the same target means different places. Align them in Indoor map → Merged map → Use for navigation.",
          )}
        </p>
      )}
      <section>
        {robots.map((r) => (
          <div className="team-row" key={r.robotId}>
            <label>
              <input
                type="checkbox"
                disabled={started}
                checked={r.robotId in picked}
                aria-label={r.displayName || r.robotId}
                onChange={(e) => toggle(r.robotId, e.target.checked)}
              />
              {r.displayName || r.robotId}
            </label>
            {r.robotId in picked && (
              <select
                disabled={started}
                aria-label={`${tr("Role")} ${r.robotId}`}
                value={picked[r.robotId]}
                onChange={(e) =>
                  patch({
                    roles: {
                      ...picked,
                      [r.robotId]: e.target.value as TeamRole,
                    },
                  })
                }
              >
                {roles.map((role) => (
                  <option key={role} value={role}>
                    {tr(role)}
                  </option>
                ))}
              </select>
            )}
          </div>
        ))}
      </section>
      <section className="team-mode">
        <div role="group" aria-label={tr("Search mode")} className="team-mode">
          {(["explore", "known"] as const).map((m) => (
            <button
              key={m}
              className="button"
              aria-pressed={mode === m}
              disabled={started}
              onClick={() => patch({ mode: m })}
            >
              {tr(m === "explore" ? "Explore" : "Known position")}
            </button>
          ))}
        </div>
        {mode === "explore" && (
          <label className="small">
            {tr("Explore radius (m)")}{" "}
            <input
              type="number"
              min={0}
              max={2000}
              step={1}
              disabled={started}
              placeholder="200"
              value={exploreRadiusM || ""}
              onChange={(e) =>
                patch({
                  exploreRadiusM: Math.min(
                    2000,
                    Math.max(0, Number(e.target.value) || 0),
                  ),
                })
              }
            />
          </label>
        )}
      </section>
      {mode === "known" && (
        <section>
          <p className="small muted">
            {tr("Click the map to drop a target pin.")}
          </p>
          {detections
            .filter((d) => d.id.startsWith("pin-"))
            .map((d) => (
              <div className="team-row" key={d.id}>
                <span>
                  {d.id} {d.lat.toFixed(5)}, {d.lon.toFixed(5)}
                </span>
                <button
                  className="button"
                  disabled={started}
                  aria-label={`${tr("Remove")} ${d.id}`}
                  onClick={() =>
                    patch({
                      detections: detections.filter((x) => x.id !== d.id),
                    })
                  }
                >
                  {tr("Remove")}
                </button>
              </div>
            ))}
        </section>
      )}
      <section className="team-area">
        <button
          className="button"
          aria-pressed={drawing}
          disabled={started}
          onClick={() => patch({ drawing: !drawing })}
        >
          {drawing ? tr("Finish area") : tr("Draw search area")}
        </button>
        <button
          className="button"
          disabled={started || !area.length}
          onClick={() => patch({ area: [] })}
        >
          {tr("Clear area")}
        </button>
        <span className="small muted">
          {area.length} {tr("points")}
        </span>
      </section>
      <section className="team-actions">
        {!started ? (
          <button
            className="button primary"
            disabled={busy || !Object.keys(picked).length}
            onClick={() => void guarded(startTeam)}
          >
            {tr("Start team")}
          </button>
        ) : (
          <button
            className="button"
            disabled={busy}
            onClick={() => void guarded(endTeam)}
          >
            {tr("End team")}
          </button>
        )}
      </section>
      {error && (
        <div className="backend-error" role="alert">
          {error}
        </div>
      )}
      {started && (
        <>
          <div role="group" aria-label={tr("Input mode")} className="team-mode">
            <button
              className="button"
              aria-pressed={!voice}
              onClick={() => setVoice(false)}
            >
              {tr("Text")}
            </button>
            <button
              className="button"
              aria-pressed={voice}
              onClick={() => setVoice(true)}
            >
              {tr("Voice")}
            </button>
          </div>
          {voice && <VoiceRecorder onText={setText} />}
          <form
            className="team-command"
            onSubmit={(e) => {
              e.preventDefault();
              void guarded(interpret);
            }}
          >
            <input
              aria-label={tr("Team command")}
              placeholder={tr("Tell the team what to do")}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button className="button primary" disabled={busy || !text.trim()}>
              {tr("Interpret")}
            </button>
          </form>
          {reply && <p className="team-reply">{reply}</p>}
          {explore && (
            <p className="team-reply" role="status">
              {explore.running ? "● " : ""}
              {explore.message}
            </p>
          )}
          <label className="small">
            <input
              type="checkbox"
              checked={explainShow}
              onChange={(e) => patch({ explainShow: e.target.checked })}
            />{" "}
            {tr("Show reasoning")}
          </label>
          <label className="small">
            <input
              type="checkbox"
              checked={autoDispatch}
              onChange={(e) => patch({ autoDispatch: e.target.checked })}
            />{" "}
            {tr("Auto-dispatch on detection (simulated robots)")}
          </label>
          {plan.length > 0 && (
            <details className="team-plan" open>
              <summary>
                {tr("Plan")}
                {goal ? `: ${goal}` : ""}
              </summary>
              <PlanTree nodes={plan} />
            </details>
          )}
          <p className="small muted">
            {detections.length} {tr("detections")}
          </p>
          {proposals.map((p) => (
            <article className="team-card" key={p.id} data-state={p.state}>
              <strong>{p.text}</strong>
              {p.reason && <p className="team-reason">{p.reason}</p>}
              {Object.keys(p.args).length > 0 && (
                <code className="small muted">{argsSummary(p.args)}</code>
              )}
              {p.message && <p role="alert">{p.message}</p>}
              <footer>
                {p.sendable && p.state !== "done" && (
                  <button
                    className="button primary"
                    disabled={p.state === "sending"}
                    onClick={() => void send(p)}
                  >
                    {tr("Send")}
                  </button>
                )}
                {p.state === "done" && <span>{tr("Sent")}</span>}
                <button className="button" onClick={() => dismiss(p.id)}>
                  {tr("Dismiss")}
                </button>
              </footer>
            </article>
          ))}
          {trace.length > 0 && (
            <details className="team-trace">
              <summary>
                {tr("Trace")} ({trace.length})
              </summary>
              <ul>
                {trace.map((e, i) => (
                  <li key={i}>
                    <span className="team-perm" data-perm={e.permission}>
                      {e.permission}
                    </span>{" "}
                    {e.tool}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}
