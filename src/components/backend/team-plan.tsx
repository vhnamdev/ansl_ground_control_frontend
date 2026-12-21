"use client";
// GUI review M (plan cards), H (task table, readiness banner) and O (detections) for the Team page.
import { useState } from "react";
import { HoldButton } from "@/components/hold-button";
import { useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useTeam, type Proposal } from "@/lib/team-store";
import { checksBlock } from "@/lib/robot-checks";
import { stepNumbers } from "@/lib/team-plan-geo";
import {
  interpretText,
  approveAndDispatch,
  selectPlanOption,
} from "@/lib/backend/team-actions";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";

const mmss = (s: number) =>
  s > 0
    ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`
    : "—";

export function useRobotColor() {
  const robots = useBackend((s) => s.robots);
  return (id: string) => robots.find((r) => r.id === id)?.color ?? "#a855f7";
}

export function PlanCards() {
  const tr = useI18n();
  const { options, selectedOption, optionsNote, proposals } = useTeam();
  const patch = useTeam((s) => s.patch);
  const registry = useBackend((s) => s.registry);
  const color = useRobotColor();
  // Once a task of the plan went out, choosing another plan no longer makes sense.
  const locked = proposals.some((p) => p.state !== "pending");
  if (!options.length && !optionsNote) return null;
  return (
    <section
      className="plan-cards"
      aria-label={tr("Plans from the AI planner")}
    >
      {options.length > 0 && <h4>{tr("Plans from the AI planner")}</h4>}
      {options.slice(0, 3).map((o) => {
        const selected = (selectedOption || "A") === o.id;
        return (
          <button
            type="button"
            key={o.id}
            className={`plan-card${selected ? " selected" : ""}`}
            aria-pressed={selected}
            disabled={locked && !selected}
            onMouseEnter={() => patch({ previewOption: o.id })}
            onMouseLeave={() => patch({ previewOption: "" })}
            onFocus={() => patch({ previewOption: o.id })}
            onBlur={() => patch({ previewOption: "" })}
            onClick={() => void selectPlanOption(o.id)}
          >
            <b>
              {tr(o.label)}
              {selected && (
                <span className="plan-selected">{tr("Selected")}</span>
              )}
            </b>
            <span>{o.summary}</span>
            <span className="plan-chips">
              {o.robotIds.map((id) => (
                <i
                  key={id}
                  style={{ "--marker": color(id) } as React.CSSProperties}
                >
                  {registry[id]?.displayName || id}
                </i>
              ))}
            </span>
            <span className="plan-metrics small">
              <span>
                {tr("Time")} {mmss(o.estTimeS)}
              </span>
              <span title={o.riskWhy || undefined} data-risk={o.risk}>
                {tr("Risk")} {tr(o.risk || "unknown")}
              </span>
              <span title={o.confidenceBasis || undefined}>
                {tr("Confidence")}{" "}
                {o.confidence < 0 ? "—" : `${Math.round(o.confidence * 100)} %`}
              </span>
            </span>
          </button>
        );
      })}
      {optionsNote && (
        <p className="small" role="status">
          {tr(optionsNote)}
        </p>
      )}
    </section>
  );
}

/** Why the current plan must not be approved, or "" (GUI review H). */
export function planBlock(proposals: Proposal[]): string {
  const tr0 = (s: string) => s;
  const st = useBackend.getState();
  const conf = useTeam.getState().explain?.nlu?.confidence;
  const reasons: string[] = [];
  const ids = [
    ...new Set(
      proposals
        .filter((p) => p.state === "pending" && p.robotId)
        .map((p) => p.robotId),
    ),
  ];
  if (conf !== undefined && conf > 0 && conf < 0.6)
    reasons.push(`${tr0("Low confidence")} (${Math.round(conf * 100)} %)`);
  for (const id of ids) {
    const name = st.registry[id]?.displayName || id;
    const r = st.robots.find((x) => x.id === id);
    const snap = st.snapshots[id];
    if (r?.freshness === "OFFLINE" || r?.freshness === "STALE")
      reasons.push(
        `${name}: ${r.freshness === "OFFLINE" ? "offline" : "stale link"}`,
      );
    else if (snap && snap.freshness !== Freshness.FRESH)
      reasons.push(`${name}: stale link`);
  }
  const checks = checksBlock(ids, st.health);
  if (checks) reasons.push(checks.split("\n").slice(1).join("; "));
  return reasons.join(" · ");
}

export function TaskTable() {
  const tr = useI18n();
  const proposals = useTeam((s) => s.proposals);
  const patch = useTeam((s) => s.patch);
  const registry = useBackend((s) => s.registry);
  // Re-evaluate when telemetry or checks change.
  useBackend((s) => s.robots);
  useBackend((s) => s.health);
  const color = useRobotColor();
  const rows = proposals.filter((p) => p.sendable);
  if (!rows.length) return null;
  const steps = stepNumbers(rows);
  const pending = rows.filter((p) => p.state === "pending");
  const block = planBlock(rows);
  const approveRobots = [
    ...new Set(pending.map((p) => p.robotId).filter(Boolean)),
  ];
  const count = approveRobots.length || pending.length;
  return (
    <section className="task-table" aria-label={tr("Tasks")}>
      {block && pending.length > 0 && (
        <p className="plan-banner" role="alert">
          {tr("Approve is off")}: {block}
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>{tr("Robot")}</th>
            <th>{tr("Task")}</th>
            <th>{tr("State")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} data-state={p.state}>
              <td>{steps.get(p)}</td>
              <td>
                <i
                  className="plan-dot"
                  style={{ background: color(p.robotId) }}
                  aria-hidden
                />{" "}
                {registry[p.robotId]?.displayName || p.robotId}
              </td>
              <td>{p.tool}</td>
              <td>{tr(p.state)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {pending.length > 0 && (
        <ul aria-label={tr("Robots that will move")} className="small">
          {approveRobots.map((r) => (
            <li key={r}>
              {registry[r]?.displayName || r}:{" "}
              {pending
                .filter((p) => p.robotId === r)
                .map((p) => p.text)
                .join("; ")}
            </li>
          ))}
        </ul>
      )}
      {pending.length > 0 && (
        <div className="task-table-actions">
          <HoldButton
            disabled={!!block}
            title={block || tr("Press and hold to approve and start")}
            onConfirm={approveAndDispatch}
          >
            {tr("Approve and start")} ({count}{" "}
            {tr(count === 1 ? "robot" : "robots")})
          </HoldButton>
          <button
            type="button"
            className="button"
            onClick={() =>
              patch({
                proposals: useTeam
                  .getState()
                  .proposals.filter((p) => p.state !== "pending"),
              })
            }
          >
            {tr("Reject")}
          </button>
        </div>
      )}
    </section>
  );
}

const when = (at?: number) =>
  at
    ? new Date(at).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";

export function DetectionsPanel() {
  const tr = useI18n();
  const detections = useTeam((s) => s.detections).filter(
    (d) => !d.id.startsWith("pin-"),
  );
  const focus = useTeam((s) => s.focus);
  const patch = useTeam((s) => s.patch);
  const registry = useBackend((s) => s.registry);
  const color = useRobotColor();
  const [error, setError] = useState("");
  return (
    <section className="detections-panel" aria-label={tr("Detections")}>
      <h4>{tr("Detections")}</h4>
      {detections.length === 0 && (
        <p className="small muted">{tr("No detections yet")}</p>
      )}
      {detections.map((d) => (
        <article
          key={d.id}
          className={`detection-card${focus?.id === d.id ? " selected" : ""}`}
        >
          <button
            type="button"
            className="detection-open"
            aria-label={`${tr("Show on map")} ${d.label}`}
            onClick={() => patch({ focus: { id: d.id, seq: Date.now() } })}
          >
            {d.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={d.image} alt={d.label} />
            ) : d.thumb ? (
              <span className="detection-thumb">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={d.thumb} alt={`${tr("Camera frame")} ${d.label}`} />
                <small>
                  {tr("camera frame at")} {when(d.thumbAt)}
                </small>
              </span>
            ) : (
              <span className="detection-icon" aria-hidden>
                !
              </span>
            )}
            <span>
              <b>{d.label}</b>
              <small>
                {d.confidence === undefined
                  ? "—"
                  : `${Math.round(d.confidence * 100)} %`}{" "}
                ·{" "}
                <span style={{ color: color(d.robotId ?? "") }}>
                  {registry[d.robotId ?? ""]?.displayName || d.robotId || "—"}
                </span>{" "}
                · {when(d.at)}
              </small>
              <small>
                {d.lat.toFixed(5)}, {d.lon.toFixed(5)}
              </small>
            </span>
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              setError("");
              // The AI turns it into a go_to task that still needs approval.
              void interpretText(
                `go to ${d.lat.toFixed(6)}, ${d.lon.toFixed(6)}`,
                true,
              ).catch((e) =>
                setError(e instanceof Error ? e.message : String(e)),
              );
            }}
          >
            {tr("Send a robot here")}
          </button>
        </article>
      ))}
      {error && (
        <p role="alert" className="backend-error">
          {error}
        </p>
      )}
    </section>
  );
}
