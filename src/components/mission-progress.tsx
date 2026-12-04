"use client";

import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { useBackend } from "@/lib/backend/store";
import { calculateProgressPercent } from "@/lib/mission-progress";
import { useI18n } from "@/lib/i18n";
import { Badge } from "./ui";

const labels: Record<number, string> = {
  [MissionRunState.UNSPECIFIED]: "Unknown",
  [MissionRunState.IDLE]: "Idle",
  [MissionRunState.UPLOADED]: "Uploaded",
  [MissionRunState.ACTIVE]: "Running",
  [MissionRunState.PAUSED]: "Paused",
  [MissionRunState.COMPLETED]: "Completed",
  [MissionRunState.ABORTED]: "Aborted",
  [MissionRunState.FAILED]: "Failed",
};

export function MissionProgress({
  robotId,
  compact = false,
}: {
  robotId: string;
  compact?: boolean;
}) {
  const tr = useI18n();
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const progress = snapshot?.state?.mission;
  const plan = useBackend((s) =>
    progress
      ? s.missionPlans[`${progress.missionId}@${progress.version}`]
      : undefined,
  );
  const linked = useBackend((s) => s.connected.telemetry);
  if (!progress?.missionId) return null;
  const state = MissionRunState[progress.state] ?? "UNSPECIFIED";
  const percent = calculateProgressPercent(
    state,
    progress.totalItems,
    progress.currentIndex,
  );
  const fresh = linked && snapshot.freshness === Freshness.FRESH;
  const completed =
    progress.state === MissionRunState.COMPLETED
      ? progress.totalItems
      : Math.min(progress.totalItems, progress.currentIndex);
  return (
    <section
      className={`mission-progress-card ${compact ? "mission-progress-compact" : ""} ${fresh ? "" : "data-stale"}`}
      aria-label={tr("Robot mission progress")}
    >
      <div className="mission-progress-header">
        <strong>
          {plan?.mission?.name || progress.missionId} · v{progress.version}
        </strong>
        <Badge
          tone={
            progress.state === MissionRunState.FAILED ||
            progress.state === MissionRunState.ABORTED
              ? "amber"
              : "muted"
          }
        >
          {tr(labels[progress.state] ?? "Unknown")}
        </Badge>
        {!fresh && <Badge tone="amber">{tr("Last reported")}</Badge>}
      </div>
      <p>
        {tr("Waypoint progress")}: {completed}/{progress.totalItems}
      </p>
      <div className="mission-progress-bar-container">
        <div
          className="mission-progress-bar-fill"
          role="progressbar"
          aria-label={tr("Robot mission progress")}
          aria-valuenow={Math.floor(percent)}
          aria-valuemin={0}
          aria-valuemax={100}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span>{Math.floor(percent)}%</span>
    </section>
  );
}
