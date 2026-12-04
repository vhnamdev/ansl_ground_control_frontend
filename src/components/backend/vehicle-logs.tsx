"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FileArchive, RefreshCw, Square } from "lucide-react";
import {
  VehicleLogDownloadState,
  type VehicleLog,
} from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { apiError } from "@/lib/backend/api";
import { useBackend, usePermission } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";

function bytes(value: bigint) {
  const n = Number(value);
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 ** 2).toFixed(1)} MiB`;
}

function logDate(log: VehicleLog) {
  if (!log.time) return "—";
  return new Date(
    Number(log.time.seconds) * 1000 + log.time.nanos / 1_000_000,
  ).toLocaleString();
}

export function VehicleLogs({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const robot = useBackend((s) => s.robots.find((r) => r.id === robotId));
  const allowed = usePermission("robot.view");
  const [logs, setLogs] = useState<VehicleLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [expected, setExpected] = useState(0);
  const listAbort = useRef<AbortController | undefined>(undefined);
  const [error, setError] = useState("");
  const [active, setActive] = useState<{
    id: string;
    logId: number;
    received: bigint;
    total: bigint;
  }>();
  const armed = snapshot?.state?.mode?.armed === true;
  const offline = !robot || robot.status === "offline";
  const disabledReason = useMemo(
    () =>
      !allowed
        ? tr("Robot viewing permission is required to download vehicle logs.")
        : offline
          ? tr("Vehicle is offline.")
          : armed
            ? tr("Vehicle is armed. Disarm it before downloading logs.")
            : "",
    [allowed, armed, offline, tr],
  );

  useEffect(() => () => listAbort.current?.abort(), []);

  async function refresh() {
    if (!api || disabledReason || loading || active) return;
    const abort = new AbortController();
    listAbort.current = abort;
    setLoading(true);
    setError("");
    setLogs([]);
    setExpected(0);
    try {
      for await (const msg of api.telemetry.listVehicleLogs(
        { robotId },
        { signal: abort.signal },
      )) {
        const entry = msg.log;
        if (entry) setLogs((prev) => [...prev, entry]);
        if (msg.numLogs) setExpected(msg.numLogs);
      }
    } catch (e) {
      if (!abort.signal.aborted) setError(apiError(e));
    } finally {
      setLoading(false);
    }
  }

  async function download(log: VehicleLog) {
    if (!api || disabledReason || active) return;
    setError("");
    try {
      const started = await api.telemetry.startVehicleLogDownload({
        robotId,
        log,
      });
      setActive({
        id: started.downloadId,
        logId: log.logId,
        received: 0n,
        total: log.sizeBytes,
      });
      for await (const progress of api.telemetry.watchVehicleLogDownload({
        robotId,
        downloadId: started.downloadId,
      })) {
        setActive((current) =>
          current
            ? {
                ...current,
                received: progress.receivedBytes,
                total: progress.totalBytes,
              }
            : current,
        );
        if (progress.state === VehicleLogDownloadState.FAILED) {
          throw new Error(progress.error || "Vehicle log download failed.");
        }
        if (progress.state === VehicleLogDownloadState.COMPLETE) {
          const result = await api.telemetry.getVehicleLogUrl({
            robotId,
            downloadId: started.downloadId,
          });
          const link = document.createElement("a");
          link.href = result.url;
          link.download = result.filename;
          document.body.appendChild(link);
          link.click();
          link.remove();
          break;
        }
      }
    } catch (e) {
      setError(apiError(e));
    } finally {
      setActive(undefined);
    }
  }

  return (
    <section className="panel vehicle-logs" aria-label={tr("Vehicle logs")}>
      <div className="vehicle-logs-heading">
        <h3>
          <FileArchive size={16} aria-hidden="true" /> {tr("Vehicle logs")}
        </h3>
        <button
          className="icon-button"
          type="button"
          aria-label={tr("Refresh vehicle logs")}
          title={disabledReason || tr("Refresh vehicle logs")}
          disabled={!!disabledReason || loading || !!active}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <p className="muted">
        {tr("Download PX4 ULog files stored on the vehicle.")}
      </p>
      {disabledReason && <p className="muted">{disabledReason}</p>}
      {!disabledReason && logs.length === 0 && !loading && (
        <button className="button" type="button" onClick={() => void refresh()}>
          {tr("Load vehicle logs")}
        </button>
      )}
      {loading && (
        <p role="status">
          {tr("Loading logs…")} {logs.length} {tr("of")} {expected || "?"}{" "}
          <button
            className="button"
            type="button"
            onClick={() => listAbort.current?.abort()}
          >
            <Square size={13} /> {tr("Stop")}
          </button>
        </p>
      )}
      {logs.length > 0 && (
        <ul
          className="vehicle-log-list"
          tabIndex={0}
          aria-label={tr("Vehicle log list")}
        >
          {[...logs]
            .sort((a, b) => b.logId - a.logId)
            .map((log) => {
              const current = active?.logId === log.logId ? active : undefined;
              const percent = current?.total
                ? Math.min(
                    100,
                    Number((current.received * 100n) / current.total),
                  )
                : 0;
              return (
                <li key={log.logId}>
                  <div>
                    <b>#{log.logId}</b> · {bytes(log.sizeBytes)}
                    <small>{logDate(log)}</small>
                    {current && (
                      <progress
                        aria-label={tr("Log download progress")}
                        max={100}
                        value={percent}
                      />
                    )}
                  </div>
                  <button
                    className="button"
                    type="button"
                    disabled={!!disabledReason || !!active}
                    title={disabledReason}
                    onClick={() => void download(log)}
                  >
                    <Download size={13} />{" "}
                    {current ? `${percent}%` : tr("Download .ulg")}
                  </button>
                </li>
              );
            })}
        </ul>
      )}
      {error && (
        <p className="form-error" role="alert">
          {tr(error)}
        </p>
      )}
    </section>
  );
}
