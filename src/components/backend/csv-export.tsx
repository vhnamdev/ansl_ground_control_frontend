"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import type { BackendApi } from "@/lib/backend/api";
import { apiError } from "@/lib/backend/api";
import {
  useBackend,
  useBackendFleet,
  usePermission,
} from "@/lib/backend/store";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import {
  eventsCsv,
  exportFilename,
  loadAllEvents,
  loadAllTelemetry,
  localIso,
  telemetryCsv,
  type CsvDataset,
} from "@/lib/backend/csv-export";

export function CsvExport({
  api,
  robotId,
}: {
  api: BackendApi;
  robotId: string;
}) {
  const tr = useI18n();
  const robots = useBackendFleet();
  const allowed = usePermission("robot.view");
  const [dataset, setDataset] = useState<CsvDataset>("telemetry");
  const [from, setFrom] = useState(() =>
    localIso(new Date(Date.now() - 15 * 60_000)).slice(0, 16),
  );
  const [to, setTo] = useState(() => localIso(new Date()).slice(0, 16));
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [api]);

  async function download() {
    if (!allowed || !robotId || request.current) return;
    const start = new Date(from);
    const end = new Date(to);
    setError("");
    setStatus("");
    if (
      !Number.isFinite(start.getTime()) ||
      !Number.isFinite(end.getTime()) ||
      end <= start
    ) {
      setError("Choose a valid time range with the end after the start.");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setRows(0);
    try {
      const csv =
        dataset === "telemetry"
          ? telemetryCsv(
              await loadAllTelemetry(
                api,
                robotId,
                start,
                end,
                controller.signal,
                setRows,
              ),
            )
          : eventsCsv(
              await loadAllEvents(
                api,
                robotId,
                start,
                end,
                controller.signal,
                setRows,
              ),
            );
      controller.signal.throwIfAborted();
      const url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = exportFilename(robotId, dataset, start, end);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus("CSV downloaded.");
    } catch (e) {
      if (controller.signal.aborted) setStatus("Export cancelled.");
      else setError(apiError(e));
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return (
    <section className="panel csv-export" aria-label={tr("CSV export")}>
      <h3>
        <Download size={16} aria-hidden="true" /> {tr("CSV export")}
      </h3>
      <p className="muted">
        {tr(
          "Export recorded telemetry or robot events for a time range. Times are local; CSV includes UTC and local timestamps.",
        )}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void download();
        }}
      >
        <fieldset disabled={busy} className="csv-export-fields">
          <legend className="sr-only">{tr("Export options")}</legend>
          <label className="field-label">
            {tr("Robot")}
            <select
              aria-label={tr("Export robot")}
              value={robotId}
              onChange={(event) =>
                useGcs.getState().selectRobot(event.target.value)
              }
            >
              <option value="" disabled>
                {tr("Select a robot")}
              </option>
              {robots.map((robot) => (
                <option key={robot.id} value={robot.id}>
                  {robot.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            {tr("Dataset")}
            <select
              aria-label={tr("Dataset")}
              value={dataset}
              onChange={(event) => setDataset(event.target.value as CsvDataset)}
            >
              <option value="telemetry">{tr("Telemetry history")}</option>
              <option value="events">{tr("Robot events")}</option>
            </select>
          </label>
          <label className="field-label">
            {tr("From (local time)")}
            <input
              aria-label={tr("From (local time)")}
              type="datetime-local"
              required
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </label>
          <label className="field-label">
            {tr("To (local time)")}
            <input
              aria-label={tr("To (local time)")}
              type="datetime-local"
              required
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </label>
        </fieldset>
        <div className="csv-export-actions">
          <button
            type="submit"
            className="button primary"
            disabled={busy || !allowed || !robotId}
          >
            <Download size={14} aria-hidden="true" /> {tr("Download CSV")}
          </button>
          {busy && (
            <button
              type="button"
              className="button"
              onClick={() => request.current?.abort()}
            >
              {tr("Cancel export")}
            </button>
          )}
          <span role="status">
            {busy
              ? `${tr("Exporting…")} ${tr("Rows loaded")}: ${rows}`
              : status
                ? `${tr(status)} ${tr("Rows loaded")}: ${rows}`
                : ""}
          </span>
        </div>
        {!allowed && (
          <p>{tr("Robot viewing permission is required to export data.")}</p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {tr(error)}
          </p>
        )}
      </form>
    </section>
  );
}
