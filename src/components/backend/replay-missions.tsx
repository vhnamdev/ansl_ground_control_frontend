"use client";

import { useEffect, useMemo, useState } from "react";
import { Rocket, X } from "lucide-react";
import {
  UploadStatus,
  type MissionUpload,
  type MissionVersion,
} from "@/gen/orgcs/api/v1/mission_service_pb";
import { MissionItemKind } from "@/gen/orgcs/urp/v1/identity_pb";
import type { BackendApi } from "@/lib/backend/api";
import { apiError } from "@/lib/backend/api";
import { useI18n } from "@/lib/i18n";
import { Badge } from "../ui";

/** Stored waypoints of one sent mission version; nothing is inferred. */
export type MissionOverlay = {
  key: string;
  points: [number, number][];
  returnHome: boolean;
  /** Replay window: upload time -1 min .. min(+30 min, next upload of this robot). */
  startMs: number;
  endMs: number;
  sentMs: number;
};
const LABEL: Record<number, string> = {
  [UploadStatus.PENDING]: "Pending",
  [UploadStatus.ACKNOWLEDGED]: "Accepted",
  [UploadStatus.REJECTED]: "Rejected",
  [UploadStatus.TIMEOUT]: "Timed out",
  [UploadStatus.ACTIVE]: "Running",
  [UploadStatus.COMPLETED]: "Completed",
  [UploadStatus.ABORTED]: "Aborted",
  [UploadStatus.FAILED]: "Failed",
};

const millis = (u: MissionUpload) =>
  u.requestedAt
    ? Number(u.requestedAt.seconds) * 1000 + u.requestedAt.nanos / 1_000_000
    : 0;
const keyOf = (u: MissionUpload) => `${u.missionId}@${u.version}`;
const tone = (s: UploadStatus) =>
  s === UploadStatus.COMPLETED || s === UploadStatus.ACKNOWLEDGED
    ? "green"
    : s === UploadStatus.REJECTED ||
        s === UploadStatus.FAILED ||
        s === UploadStatus.TIMEOUT
      ? "amber"
      : "muted";

export function overlayOf(
  v: MissionVersion,
  sentMs: number,
  nextMs: number,
): MissionOverlay {
  const items = v.mission?.items ?? [];
  return {
    key: `${v.missionId}@${v.version}`,
    points: items
      .filter((i) => i.position)
      .map((i) => [i.position!.longitudeDeg, i.position!.latitudeDeg]),
    startMs: sentMs - 60_000,
    endMs: Math.min(sentMs + 30 * 60_000, nextMs),
    sentMs,
    returnHome: items.some((i) => i.kind === MissionItemKind.RETURN_HOME),
  };
}

export function ReplayMissions({
  api,
  robotId,
  overlay,
  onOverlay,
}: {
  api: BackendApi;
  robotId: string;
  overlay: MissionOverlay | null;
  onOverlay: (o: MissionOverlay | null) => void;
}) {
  const tr = useI18n();
  const [uploads, setUploads] = useState<MissionUpload[]>();
  const [versions, setVersions] = useState<Record<string, MissionVersion>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    (async () => {
      try {
        const r = await api.mission.listUploads(
          { robotId, limit: 100 },
          { signal },
        );
        const list = [...r.uploads].sort((a, b) => millis(b) - millis(a));
        setUploads(list);
        // Names come from the version itself; failures just fall back to the id.
        await Promise.all(
          [...new Map(list.map((u) => [keyOf(u), u])).values()].map((u) =>
            api.mission
              .getMissionVersion(
                { missionId: u.missionId, version: u.version },
                { signal },
              )
              .then((v) => {
                if (v.version && !signal.aborted)
                  setVersions((s) => ({ ...s, [keyOf(u)]: v.version! }));
              })
              .catch(() => {}),
          ),
        );
      } catch (e) {
        if (!signal.aborted) setError(apiError(e));
      }
    })();
    return () => abort.abort();
  }, [api, robotId]);
  const selected = useMemo(
    () => uploads?.find((u) => keyOf(u) === overlay?.key),
    [uploads, overlay],
  );
  async function toggle(u: MissionUpload) {
    if (keyOf(u) === overlay?.key) return onOverlay(null);
    setError("");
    try {
      let v = versions[keyOf(u)];
      if (!v) {
        v = (
          await api.mission.getMissionVersion({
            missionId: u.missionId,
            version: u.version,
          })
        ).version!;
        setVersions((s) => ({ ...s, [keyOf(u)]: v }));
      }
      const newer = uploads?.filter((x) => millis(x) > millis(u)) ?? [];
      onOverlay(
        overlayOf(v, millis(u), Math.min(Infinity, ...newer.map(millis))),
      );
    } catch (e) {
      setError(apiError(e));
    }
  }
  return (
    <section className="replay-missions" aria-label={tr("Missions sent")}>
      <div className="replay-missions-heading">
        <h3>
          <Rocket size={16} /> {tr("Missions sent")}
        </h3>
        {overlay && (
          <button className="button" onClick={() => onOverlay(null)}>
            <X size={14} /> {tr("Clear overlay")}
          </button>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!uploads && !error && (
        <p role="status">{tr("Loading missions sent...")}</p>
      )}
      {uploads?.length === 0 && <p>{tr("No missions sent to this robot")}</p>}
      {!!uploads?.length && (
        <ul
          className="replay-missions-list"
          tabIndex={0}
          aria-label={tr("Missions sent list")}
        >
          {uploads.map((u) => {
            const v = versions[keyOf(u)];
            const on = keyOf(u) === overlay?.key;
            return (
              <li key={u.uploadId} className={on ? "selected" : undefined}>
                <button
                  className="link-button"
                  aria-pressed={on}
                  onClick={() => void toggle(u)}
                >
                  {v?.mission?.name || u.missionId.slice(0, 8)} · v{u.version}
                </button>
                <small>
                  {millis(u) ? new Date(millis(u)).toLocaleString() : "—"}
                </small>
                <Badge tone={tone(u.status)}>
                  {tr(LABEL[u.status] ?? "Unknown")}
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
      {overlay && selected && !overlay.points.length && (
        <p role="status">{tr("This mission version has no waypoints")}</p>
      )}
    </section>
  );
}
