"use client";
// Reasoning panel docked in the map corner: replays the last team answer step by step, by itself.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Wrench,
} from "lucide-react";
import type { PlanNode, Step } from "@/gen/orgcs/api/v1/team_service_pb";
import { loadCatalog } from "@/lib/backend/team-actions";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import { useTeam } from "@/lib/team-store";
import {
  routeLengthM,
  segments,
  stages,
  topActs,
  type Stage,
} from "@/lib/team-explain";

const STEP_MS = 1200;
const reducedMotion = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function PlanTree({ nodes }: { nodes: PlanNode[] }) {
  return (
    <ul className="team-tree">
      {nodes.map((n) => (
        <li key={n.id}>
          {n.children.length ? (
            <details open>
              <summary>
                <span className="team-status" data-status={n.status}>
                  {n.status}
                </span>{" "}
                {n.label}
              </summary>
              <PlanTree nodes={n.children} />
            </details>
          ) : (
            <span>
              <span className="team-status" data-status={n.status}>
                {n.status}
              </span>{" "}
              {n.label}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

const pct = (v = 0) => `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`;

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div className="xp-bar">
      <span>{label}</span>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
      >
        <i style={{ width: pct(value) }} />
      </div>
      <b>{pct(value)}</b>
    </div>
  );
}

const pairs = (o: object | undefined) =>
  Object.entries(o ?? {}).map(([k, v]) => `${k} = ${JSON.stringify(v)}`);

export function TeamExplain() {
  const tr = useI18n();
  const show = useTeam((s) => s.explainShow);
  const seq = useTeam((s) => s.explain?.seq);
  // GUI review H: collapsed by default (store flag), one click away.
  const collapsed = useTeam((s) => s.explainCollapsed);
  const setCollapsed = (v: boolean) =>
    useTeam.getState().patch({ explainCollapsed: v });
  if (!show || !seq) return null;
  if (collapsed)
    return (
      <button
        className="xp-pill"
        aria-label={tr("Expand panel")}
        aria-expanded={false}
        onClick={() => setCollapsed(false)}
      >
        <Sparkles size={13} aria-hidden /> {tr("Reasoning")}
      </button>
    );
  // A new answer remounts, so it plays from the start.
  return <Reasoning key={seq} onCollapse={() => setCollapsed(true)} />;
}

function Reasoning({ onCollapse }: { onCollapse: () => void }) {
  const tr = useI18n();
  const language = useGcs((s) => s.language);
  const explain = useTeam((s) => s.explain)!;
  const catalog = useTeam((s) => s.catalog);
  const proposals = useTeam((s) => s.proposals);
  const goalName = useTeam((s) => s.goal);
  const { steps, nlu } = explain;
  const tl = useMemo(
    () => stages(explain.steps.length, !!explain.nlu),
    [explain],
  );
  const last = tl.length - 1;
  const [i, setI] = useState(() => (reducedMotion() ? last : 0));
  const [paused, setPaused] = useState(false);
  const [err, setErr] = useState("");
  const playing = !paused && i < last;
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    loadCatalog(explain.lang || language).catch((e) =>
      setErr(e instanceof Error ? e.message : String(e)),
    );
  }, [explain.lang, language]);
  useEffect(() => {
    if (!playing) return;
    const id = setTimeout(() => setI(i + 1), STEP_MS);
    return () => clearTimeout(id);
  }, [playing, i]);
  // Keep the newest stage in view when the map is short (scrolls only the panel).
  useEffect(() => {
    const el = bodyRef.current;
    el?.scrollTo({
      top: el.scrollHeight,
      behavior: reducedMotion() ? "auto" : "smooth",
    });
  }, [i]);

  const { stage, k } = tl[i];
  const seen = (s: Stage) => tl.slice(0, i + 1).some((x) => x.stage === s);
  const desc = (st: Step) =>
    (st.kind === "skill" ? catalog?.skills : catalog?.tools)?.find(
      (x) => x.name === st.name,
    )?.description;
  const cur = stage === "step" ? steps[k - 1] : undefined;
  const goal = explain.goal?.name || goalName || tr("(none)");
  const sentence = explain.input || tr("(event)");
  const pending = proposals.filter((p) => p.state === "pending");
  const now = {
    input: tr("Reading the input"),
    nlu: `${tr("Understood as")} ${nlu?.kind} (${pct(nlu?.confidence)})`,
    goal: `${tr("Goal")}: ${goal}`,
    step: cur
      ? `${k}/${steps.length} ${cur.name}${cur.ok ? "" : ` (${tr("refused")})`}: ${cur.detail || desc(cur) || ""}`
      : "",
    proposals: `${tr("Proposals")}: ${pending.length}. ${tr("Nothing is sent from here.")}`,
    done: tr("Finished"),
  }[stage];

  const kindIcon = (st: Step) =>
    st.kind === "skill" ? (
      <Sparkles size={12} aria-label={tr("Skill")} />
    ) : (
      <Wrench size={12} aria-label={tr("Tool")} />
    );

  const body =
    stage === "done" ? (
      <>
        <p className="xp-chain">
          <q>{sentence}</q>
          {nlu && (
            <>
              <span aria-hidden> → </span>
              <b>{nlu.kind}</b>{" "}
              <span className="xp-muted">{pct(nlu.confidence)}</span>
            </>
          )}
          <span aria-hidden> → </span>
          <b>{goal}</b>
        </p>
        {steps.length > 0 && (
          <ul className="xp-chips">
            {steps.map((st, j) => (
              <li
                key={j}
                data-ok={st.ok}
                title={st.detail || desc(st) || st.name}
              >
                {kindIcon(st)} {st.name}
                {st.ok ? "" : ` (${tr("refused")})`}
              </li>
            ))}
          </ul>
        )}
        <p className="xp-muted">
          {tr("Proposals")}: {pending.length}
        </p>
      </>
    ) : (
      <>
        <p
          className="xp-quote"
          aria-label={nlu ? tr("Sentence with highlighted parts") : undefined}
        >
          {segments(sentence, seen("nlu") && nlu ? nlu.slots : []).map(
            (s, j) =>
              s.label ? (
                <mark key={j} title={s.label}>
                  {s.text}
                  <small>{s.label}</small>
                </mark>
              ) : (
                <span key={j}>{s.text}</span>
              ),
          )}
        </p>
        {seen("nlu") && nlu && (
          <div className="xp-nlu">
            <p>
              <span className="xp-badge">
                {tr(
                  nlu.source === "nlu"
                    ? "NLU"
                    : nlu.source === "stop_rule"
                      ? "Stop rule"
                      : "Parser",
                )}
              </span>{" "}
              {tr("Understood as")} <b>{nlu.kind}</b>
            </p>
            <Bar label={tr("Confidence")} value={nlu.confidence} />
            {nlu.acts.length > 0 && (
              <ul className="xp-chips">
                {topActs(nlu.acts).map((a) => (
                  <li key={a.name}>
                    {a.name} {pct(a.score)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {seen("goal") && (
          <div className="xp-goal">
            <p>
              {tr("Goal")}: <b>{goal}</b>
            </p>
            {pairs({ ...explain.goal?.args, ...explain.goal?.constraints })
              .length > 0 && (
              <ul className="xp-chips">
                {pairs({
                  ...explain.goal?.args,
                  ...explain.goal?.constraints,
                }).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {k > 0 && (
          <ol className="xp-steps">
            {steps.slice(0, k).map((st, j) => (
              <li
                key={j}
                data-ok={st.ok}
                data-current={cur !== undefined && j === k - 1}
              >
                {kindIcon(st)}
                <span>
                  {st.name}
                  {st.ok ? "" : ` (${tr("refused")})`}
                </span>
                {st.permission && (
                  <span className="team-perm" data-perm={st.permission}>
                    {st.permission}
                  </span>
                )}
                {st.detail && <small>{st.detail}</small>}
                {j === k - 1 && cur && desc(st) && (
                  <small className="xp-desc">{desc(st)}</small>
                )}
              </li>
            ))}
          </ol>
        )}
        {seen("proposals") && (
          <div className="xp-props">
            <p>
              {tr("Proposals")}: {pending.length}
            </p>
            {pending.length ? (
              <ul className="xp-chips">
                {pending.map((p) => (
                  <li key={p.id} title={p.reason}>
                    {p.text}
                    {p.route && p.route.length > 1
                      ? ` · ${routeLengthM(p.route)} m`
                      : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="xp-muted">{tr("No proposals.")}</p>
            )}
          </div>
        )}
      </>
    );

  return (
    <section className="xp" aria-label={tr("Reasoning")} data-stage={stage}>
      <header>
        <Sparkles size={13} aria-hidden />
        <strong>{tr("Reasoning")}</strong>
        <span className="xp-count">
          {i + 1}/{tl.length}
        </span>
        <button
          className="icon-button"
          aria-label={tr(playing ? "Pause" : "Resume")}
          disabled={i >= last}
          onClick={() => setPaused(playing)}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
          className="icon-button"
          aria-label={tr("Replay")}
          onClick={() => {
            setI(reducedMotion() ? last : 0);
            setPaused(false);
          }}
        >
          <RotateCcw size={13} />
        </button>
        <button
          className="icon-button"
          aria-label={tr("Collapse panel")}
          aria-expanded
          onClick={onCollapse}
        >
          <Minimize2 size={13} />
        </button>
      </header>
      <div className="xp-track" aria-hidden>
        <i style={{ width: `${(i / last) * 100}%` }} />
      </div>
      <div className="xp-body" ref={bodyRef}>
        {body}
      </div>
      {err && (
        <p role="alert" className="xp-err">
          {err}
        </p>
      )}
      <p className="xp-now" aria-live="polite">
        {now}
      </p>
    </section>
  );
}
