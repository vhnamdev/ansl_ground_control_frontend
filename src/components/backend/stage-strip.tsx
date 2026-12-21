"use client";
// GUI review U: Understand, Decide, Command, Execute, Feedback for a team mission, in the top bar.
import { useEffect, useState } from "react";
import { useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { useTeam } from "@/lib/team-store";
import { deriveStage, isExecuting, STAGES } from "@/lib/team-stage";
import { interpretText } from "@/lib/backend/team-actions";
import { MissionProgress } from "../mission-progress";
import { TeamChat } from "./team-chat";
import { DetectionsPanel } from "./team-plan";

export function StageStrip() {
  const tr = useI18n();
  const backend = useBackend((s) => s.mode) === "backend";
  const team = useTeam();
  const registry = useBackend((s) => s.registry);
  const executing = useBackend((s) =>
    isExecuting(
      Object.keys(useTeam.getState().roles).map(
        (id) => s.snapshots[id]?.state?.mission?.state,
      ),
    ),
  );
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open === null) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  if (!backend || !team.started) return null;
  const { current, lit, feedback } = deriveStage({
    interpreting: team.interpreting,
    chat: team.chat,
    proposals: team.proposals,
    planAt: team.planAt,
    feedback: team.feedback,
    executing,
  });
  const name = (id: string) => registry[id]?.displayName || id;
  const lastCommand = team.chat.findLast((m) => m.role === "user")?.text;
  const sendable = team.proposals.filter((p) => p.sendable);
  const robotIds = Object.keys(team.roles);
  return (
    <div className="stage-strip" role="group" aria-label={tr("Mission stage")}>
      {STAGES.map((stage, i) => {
        const isCurrent = current === i;
        const done = lit[i] || (current !== null && i < current);
        return (
          <button
            key={stage}
            type="button"
            className={`stage-step ${isCurrent ? "current" : done ? "done" : ""}`}
            aria-current={isCurrent ? "step" : undefined}
            aria-expanded={open === i}
            title={tr(stage)}
            aria-label={tr(stage)}
            onClick={() => setOpen(open === i ? null : i)}
          >
            <b>{i + 1}</b>
            <span>{tr(stage)}</span>
          </button>
        );
      })}
      {open !== null && (
        <div
          className="stage-panel"
          role="dialog"
          aria-label={tr(STAGES[open])}
        >
          <div className="stage-panel-head">
            <strong>{tr(STAGES[open])}</strong>
            <button type="button" onClick={() => setOpen(null)}>
              {tr("Close")}
            </button>
          </div>
          {open === 0 && (
            <div className="team-chat-box">
              <TeamChat />
            </div>
          )}
          {(open === 1 || open === 2) && (
            <ul className="stage-list">
              {sendable.length === 0 && (
                <li className="muted">{tr("No tasks yet")}</li>
              )}
              {sendable.map((p) => (
                <li key={p.id}>
                  <b>{name(p.robotId)}</b> {p.text}{" "}
                  <span className="muted">
                    {tr(
                      p.state === "pending"
                        ? "Waiting for approval"
                        : p.state === "sending"
                          ? "Sending"
                          : p.state === "done"
                            ? "Sent"
                            : "Error",
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {open === 3 && (
            <ul className="stage-list">
              {robotIds.map((id) => (
                <li key={id}>
                  <b>{name(id)}</b>
                  <MissionProgress robotId={id} compact />
                </li>
              ))}
            </ul>
          )}
          {open === 4 && (
            <>
              <ul className="stage-list">
                {feedback.length === 0 && (
                  <li className="muted">
                    {tr("Nothing has changed since the last plan")}
                  </li>
                )}
                {feedback.map((f) => (
                  <li key={f.id}>
                    <time>{new Date(f.at).toLocaleTimeString()}</time>{" "}
                    <b>{name(f.robotId)}</b> {f.code}: {f.text}
                  </li>
                ))}
              </ul>
              <DetectionsPanel />
              <button
                type="button"
                className="button primary"
                disabled={!lastCommand || team.interpreting}
                title={
                  lastCommand
                    ? `${tr("Sends again")}: ${lastCommand}`
                    : tr("Type a command in the team chat first")
                }
                onClick={() => {
                  setError("");
                  void interpretText(lastCommand!).catch((e) =>
                    setError(e instanceof Error ? e.message : String(e)),
                  );
                }}
              >
                {tr("Re-plan")}
              </button>
              {error && <p className="backend-error">{error}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
