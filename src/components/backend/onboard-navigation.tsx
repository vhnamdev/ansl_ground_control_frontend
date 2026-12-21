"use client";

import { useState } from "react";
import { useBackend } from "@/lib/backend/store";
import { sendOnboardChoice } from "@/lib/backend/onboard-explore";
import { currentNavProgress, parseOnboardNav } from "@/lib/onboard-nav";
import { useTeam, type OnboardRobot } from "@/lib/team-store";
import { useI18n } from "@/lib/i18n";

const TASK_LABELS = {
  explore: "Explore",
  goto: "Check gap",
  return_home: "Return home",
  hold: "Hold",
};

function Confirmation({
  robotId,
  robot,
}: {
  robotId: string;
  robot: OnboardRobot;
}) {
  const tr = useI18n();
  const [picked, setPicked] = useState("");
  const [error, setError] = useState("");
  const decision = robot.decision!;
  const selected = decision.choices.find(
    (c) => c.id === (picked || decision.suggested),
  );
  async function send(choiceId: string) {
    setError("");
    try {
      await sendOnboardChoice(robotId, robot.request!.requestId, choiceId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <div
      className="team-card"
      aria-label={`${tr("Navigation proposal")} ${robotId}`}
    >
      <strong>{tr("Navigation proposal")}</strong>
      <p className="team-reason">{tr(decision.reason)}</p>
      <p className="small muted">
        {tr("Review the robot map before sending a task.")}
      </p>
      <label className="small">
        {tr("Pick another option")}{" "}
        <select
          value={selected?.id || ""}
          disabled={robot.sending}
          onChange={(e) => setPicked(e.target.value)}
        >
          {decision.choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {tr(choice.label)}
              {choice.cost !== undefined
                ? ` (${tr("Cost")}: ${choice.cost})`
                : ""}
            </option>
          ))}
        </select>
      </label>
      {selected?.unavailable && (
        <p role="status" className="small">
          {tr(selected.unavailable)}
        </p>
      )}
      <footer>
        <button
          type="button"
          className="button primary"
          disabled={robot.sending || !selected?.task}
          onClick={() => selected && void send(selected.id)}
        >
          {tr("Send")}
        </button>
        <button
          type="button"
          className="button"
          disabled={robot.sending}
          onClick={() => {
            const hold = decision.choices.find((c) => c.task === "hold");
            if (hold) void send(hold.id);
          }}
        >
          {tr("Hold")}
        </button>
      </footer>
      {error && <p role="alert">{tr(error)}</p>}
    </div>
  );
}

/** Each robot's own task and latest-value progress; no telemetry-driven commands. */
export function OnboardNavigation({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const health = useBackend((s) => s.health[robotId]?.health);
  const progress = useBackend((s) => s.snapshots[robotId]?.state?.navProgress);
  const robot = useTeam((s) => s.onboard?.[robotId]);
  const running = useTeam((s) => s.explore?.running);
  const status = parseOnboardNav(health);
  const current = currentNavProgress(progress, robot?.taskId);
  return (
    <article
      className="team-card"
      aria-label={`${tr("Onboard navigation")} ${robotId}`}
    >
      <strong>{robotId}</strong>
      <dl>
        <dt>{tr("Task")}</dt>
        <dd>
          {robot ? tr(TASK_LABELS[robot.kind]) : "—"}
          {robot?.sending ? ` · ${tr("Sending…")}` : ""}
          {robot?.finished ? ` · ${tr("Finished")}` : ""}
        </dd>
        <dt>{tr("Onboard state")}</dt>
        <dd>
          {tr(status.status)}
          {status.state ? ` · ${tr(status.state)}` : ""}
        </dd>
        <dt>{tr("Distance left")}</dt>
        <dd>
          {current && Number.isFinite(current.distLeftM)
            ? `${current.distLeftM.toFixed(2)} m`
            : "—"}
        </dd>
        <dt>{tr("Recoveries")}</dt>
        <dd>{current?.recoveries ?? "—"}</dd>
      </dl>
      {robot?.request && (
        <p
          className="team-reason"
          role={robot.decision?.outcome === "warning" ? "alert" : "status"}
        >
          {tr("Latest request")}: {tr(robot.request.kind)} ·{" "}
          {tr(robot.request.reason || robot.decision?.reason || "")}
        </p>
      )}
      {robot?.message && <p role="alert">{tr(robot.message)}</p>}
      {running && robot?.decision?.outcome === "propose" && (
        <Confirmation
          key={robot.request?.requestId}
          robotId={robotId}
          robot={robot}
        />
      )}
    </article>
  );
}
