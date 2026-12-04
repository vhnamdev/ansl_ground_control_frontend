"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { create, clone, toJsonString } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  ConfigurationModulesSchema,
  type ConfigurationModules,
  type RobotConfiguration,
  type ConfigurationIssue,
  type GetRobotConfigurationResponse,
} from "@/gen/orgcs/api/v1/configuration_pb";
import { useBackend, putGcsConfiguration } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { capabilityProblems, supportsMissions } from "@/lib/robot-contract";
import {
  configurationExport,
  configurationImport,
} from "@/lib/configuration-file";
import { useI18n } from "@/lib/i18n";
import { Badge, Modal, downloadJson } from "../ui";

type Pending =
  | { action: "save"; modules: ConfigurationModules }
  | { action: "restore"; source: RobotConfiguration }
  | { action: "reload" };
const empty = () => create(ConfigurationModulesSchema, { schemaVersion: 1 });
const stamp = (modules: ConfigurationModules) =>
  toJsonString(ConfigurationModulesSchema, modules);

export function RobotConfigurationPanel({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const robot = useBackend((s) => s.registry[robotId]);
  const principal = useBackend((s) => s.principal);
  const editable =
    !!principal?.permissions.includes("robot.create") &&
    robot?.ownerSubject === principal.subject;
  const [current, setCurrent] = useState<RobotConfiguration>();
  const [draft, setDraft] = useState<ConfigurationModules>(empty);
  const [history, setHistory] = useState<RobotConfiguration[]>([]);
  const [cursor, setCursor] = useState(0n);
  const [preview, setPreview] = useState<RobotConfiguration>();
  const [pending, setPending] = useState<Pending>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [issues, setIssues] = useState<ConfigurationIssue[]>([]);
  const [validated, setValidated] = useState("");
  const [conflict, setConflict] = useState(false);
  const [applied, setApplied] = useState<GetRobotConfigurationResponse>();
  const request = useRef<AbortController | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const dirty = !!current && stamp(draft) !== stamp(current.modules ?? empty());
  const available =
    !!robot && capabilityProblems(robot.capabilities).length === 0;

  const load = useCallback(async () => {
    if (!api) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const [result, revisions] = await Promise.all([
        api.fleet.getRobotConfiguration(
          { robotId },
          { signal: controller.signal },
        ),
        api.fleet.listRobotConfigurationRevisions(
          { robotId, pageSize: 10 },
          { signal: controller.signal },
        ),
      ]);
      if (controller.signal.aborted) return;
      if (!result.configuration)
        throw new Error("Configuration response is missing.");
      putGcsConfiguration(api, result.configuration);
      setCurrent(result.configuration);
      setApplied(result);
      setDraft(
        clone(
          ConfigurationModulesSchema,
          result.configuration.modules ?? empty(),
        ),
      );
      setHistory(revisions.configurations);
      setCursor(revisions.nextBeforeRevision);
      setPreview(undefined);
      setIssues([]);
      setValidated("");
      setConflict(false);
      setMessage("");
      setNote("");
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          ConnectError.from(e).code === Code.Unimplemented
            ? "Configuration management is unavailable on this server."
            : apiError(e),
        );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [api, robotId]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
    };
  }, [load]);

  const edit = (update: (modules: ConfigurationModules) => void) => {
    const next = clone(ConfigurationModulesSchema, draft);
    update(next);
    setDraft(next);
    setIssues([]);
    setValidated("");
    setMessage("");
  };
  const failed = (e: unknown) => {
    setError(apiError(e));
    if (ConnectError.from(e).code === Code.Aborted) setConflict(true);
  };
  async function validate(save: boolean) {
    if (!api || busy) return;
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const modules = clone(ConfigurationModulesSchema, draft);
      const result = await api.fleet.validateRobotConfiguration(
        {
          robotId,
          modules,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setIssues(result.issues);
      setValidated(result.valid ? stamp(modules) : "");
      if (result.valid && save) setPending({ action: "save", modules });
    } catch (e) {
      if (!controller.signal.aborted) failed(e);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function commit() {
    if (!api || !current || !pending || pending.action === "reload" || busy)
      return;
    const state = useBackend.getState();
    if (
      state.api !== api ||
      !state.principal?.permissions.includes("robot.create") ||
      state.registry[robotId]?.ownerSubject !== state.principal.subject
    ) {
      setError(
        tr("Configuration permission changed. Reload before continuing."),
      );
      setPending(undefined);
      return;
    }
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const input = { robotId, expectedRevision: current.revision, note };
      const result =
        pending.action === "save"
          ? await api.fleet.saveRobotConfiguration(
              { ...input, modules: pending.modules },
              { signal: controller.signal },
            )
          : await api.fleet.restoreRobotConfiguration(
              { ...input, sourceRevision: pending.source.revision },
              { signal: controller.signal },
            );
      if (controller.signal.aborted) return;
      const saved = result.configuration;
      if (!saved) throw new Error("Configuration response is missing.");
      putGcsConfiguration(api, saved);
      setCurrent(saved);
      setDraft(clone(ConfigurationModulesSchema, saved.modules ?? empty()));
      setHistory((rows) => [
        saved,
        ...rows.filter((r) => r.revision !== saved.revision),
      ]);
      setPreview(undefined);
      setPending(undefined);
      setNote("");
      setIssues([]);
      setValidated("");
      setConflict(false);
      setMessage(
        tr(
          "Configuration saved and sent to the robot. It applies when the robot is online.",
        ),
      );
    } catch (e) {
      if (!controller.signal.aborted) {
        failed(e);
        setPending(undefined);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function more() {
    if (!api || !cursor || busy) return;
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await api.fleet.listRobotConfigurationRevisions(
        { robotId, pageSize: 10, beforeRevision: cursor },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setHistory((rows) => [
        ...rows,
        ...result.configurations.filter(
          (r) => !rows.some((old) => old.revision === r.revision),
        ),
      ]);
      setCursor(result.nextBeforeRevision);
    } catch (e) {
      if (!controller.signal.aborted) failed(e);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="robot-configuration"
      aria-label={tr("Robot configuration")}
    >
      <h3>{tr("Modular configuration")}</h3>
      <Badge tone="amber">{tr("GCS preferences")}</Badge>
      <p className="small muted">
        {tr(
          "Saving updates GCS preferences. Existing mission drafts and robot settings stay unchanged.",
        )}
      </p>
      {!editable && (
        <p className="small muted">
          {tr("Only the owner can edit configuration.")}
        </p>
      )}
      {current && (
        <div className="detail-row">
          <span>{tr("Saved revision")}</span>
          <b>
            {current.revision.toString()}
            {dirty ? ` · ${tr("Unsaved changes")}` : ""}
          </b>
        </div>
      )}
      {current && current.revision > 0n && (
        <div className="small" data-testid="config-applied">
          <span>{tr("Applied on robot")}</span>
          <b>
            {applied && applied.appliedRevision >= current.revision
              ? `${tr("Revision")} ${applied.appliedRevision}`
              : applied && applied.appliedRevision > 0n
                ? `${tr("Revision")} ${applied.appliedRevision} · ${tr("Saved revision")} ${current.revision} ${tr("pending (robot offline or not yet acknowledged)")}`
                : `${tr("Saved revision")} ${current.revision} ${tr("pending (robot offline or not yet acknowledged)")}`}
          </b>
          {applied?.appliedIssues.map((i) => (
            <small key={i.fieldPath} className="muted">
              {i.fieldPath}: {i.message}
            </small>
          ))}
          {applied && applied.pendingRestart.length > 0 && (
            <small className="muted">
              {tr("Pending restart")}: {applied.pendingRestart.join(", ")}
            </small>
          )}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {tr(error)}
        </p>
      )}
      {conflict && (
        <p className="small">
          {tr(
            "Your draft is preserved. Reload to inspect the latest revision before saving again.",
          )}
        </p>
      )}
      {message && (
        <p className="small" role="status">
          {message}
        </p>
      )}
      <button
        className="button full"
        disabled={busy}
        onClick={() => (dirty ? setPending({ action: "reload" }) : void load())}
      >
        {tr("Reload configuration")}
      </button>
      {current && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void validate(true);
            }}
          >
            <fieldset disabled={!editable || busy}>
              <legend>{tr("Configuration modules")}</legend>
              <div className="configuration-module">
                <label className="configuration-toggle">
                  <input
                    type="checkbox"
                    aria-label={tr("Include telemetry module")}
                    checked={!!draft.telemetry}
                    disabled={
                      !draft.telemetry &&
                      (!available || !robot?.capabilities?.telemetry.length)
                    }
                    onChange={(e) =>
                      edit((c) => {
                        c.telemetry = e.target.checked
                          ? create(ConfigurationModulesSchema, {
                              telemetry: {
                                maxRateHz: 10,
                                historyWindowMinutes: 15,
                              },
                            }).telemetry
                          : undefined;
                      })
                    }
                  />
                  {tr("Telemetry module")}
                </label>
                {draft.telemetry && (
                  <>
                    <label className="field-label">
                      {tr("Requested maximum rate (Hz)")}
                      <input
                        type="number"
                        min="0.1"
                        max="50"
                        step="0.1"
                        value={draft.telemetry.maxRateHz}
                        onChange={(e) =>
                          edit((c) => {
                            c.telemetry!.maxRateHz = Number(e.target.value);
                          })
                        }
                      />
                    </label>
                    <label className="field-label">
                      {tr("History window (minutes)")}
                      <input
                        type="number"
                        min="1"
                        max="1440"
                        step="1"
                        value={draft.telemetry.historyWindowMinutes}
                        onChange={(e) =>
                          edit((c) => {
                            c.telemetry!.historyWindowMinutes = Number(
                              e.target.value,
                            );
                          })
                        }
                      />
                    </label>
                  </>
                )}
              </div>
              <div className="configuration-module">
                <label className="configuration-toggle">
                  <input
                    type="checkbox"
                    aria-label={tr("Include mission module")}
                    checked={!!draft.mission}
                    disabled={!draft.mission && !supportsMissions(robot)}
                    onChange={(e) =>
                      edit((c) => {
                        c.mission = e.target.checked
                          ? create(ConfigurationModulesSchema, {
                              mission: {
                                defaultSpeedMps: 1,
                                acceptanceRadiusM: 2,
                              },
                            }).mission
                          : undefined;
                      })
                    }
                  />
                  {tr("Mission defaults module")}
                </label>
                {draft.mission && (
                  <>
                    <label className="field-label">
                      {tr("Default speed (m/s)")}
                      <input
                        type="number"
                        min="0.01"
                        max="15"
                        step="0.01"
                        value={draft.mission.defaultSpeedMps}
                        onChange={(e) =>
                          edit((c) => {
                            c.mission!.defaultSpeedMps = Number(e.target.value);
                          })
                        }
                      />
                    </label>
                    <label className="field-label">
                      {tr("Acceptance radius (m)")}
                      <input
                        type="number"
                        min="0.01"
                        max="100"
                        step="0.01"
                        value={draft.mission.acceptanceRadiusM}
                        onChange={(e) =>
                          edit((c) => {
                            c.mission!.acceptanceRadiusM = Number(
                              e.target.value,
                            );
                          })
                        }
                      />
                    </label>
                  </>
                )}
              </div>
              <div className="configuration-module">
                <label className="configuration-toggle">
                  <input
                    type="checkbox"
                    aria-label={tr("Include camera module")}
                    checked={!!draft.camera}
                    disabled={
                      !draft.camera &&
                      (!available || !robot?.capabilities?.cameras.length)
                    }
                    onChange={(e) =>
                      edit((c) => {
                        c.camera = e.target.checked
                          ? create(ConfigurationModulesSchema, {
                              camera: {
                                preferredCameraId:
                                  robot?.capabilities?.cameras[0]?.cameraId,
                                showOverlay: true,
                              },
                            }).camera
                          : undefined;
                      })
                    }
                  />
                  {tr("Camera module")}
                </label>
                {draft.camera && (
                  <>
                    <label className="field-label">
                      {tr("Preferred camera")}
                      <select
                        value={draft.camera.preferredCameraId}
                        onChange={(e) =>
                          edit((c) => {
                            c.camera!.preferredCameraId = e.target.value;
                          })
                        }
                      >
                        {!robot?.capabilities?.cameras.some(
                          (camera) =>
                            camera.cameraId === draft.camera!.preferredCameraId,
                        ) && (
                          <option value={draft.camera.preferredCameraId}>
                            {draft.camera.preferredCameraId || "—"} (
                            {tr("Not declared")})
                          </option>
                        )}
                        {robot?.capabilities?.cameras.map((camera) => (
                          <option key={camera.cameraId} value={camera.cameraId}>
                            {camera.name || camera.cameraId}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="configuration-toggle">
                      <input
                        type="checkbox"
                        checked={draft.camera.showOverlay}
                        onChange={(e) =>
                          edit((c) => {
                            c.camera!.showOverlay = e.target.checked;
                          })
                        }
                      />
                      {tr("Show camera overlay")}
                    </label>
                  </>
                )}
              </div>
              <label className="field-label">
                {tr("Revision note")}
                <input
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <p className="small muted">
                {tr("Do not include passwords, tokens or private keys.")}
              </p>
            </fieldset>
            {issues.map((issue, index) => (
              <p className="form-error" key={index}>
                <b>{issue.fieldPath}</b>: {issue.message}
              </p>
            ))}
            {validated === stamp(draft) && (
              <p className="small" role="status">
                {tr("Configuration is valid.")}
              </p>
            )}
            <div className="configuration-actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void validate(false)}
              >
                {tr("Validate configuration")}
              </button>
              {editable && (
                <button
                  className="button primary"
                  type="submit"
                  disabled={busy || !dirty}
                >
                  {tr("Save new revision")}
                </button>
              )}
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  downloadJson(
                    `${robotId}-configuration.json`,
                    configurationExport(robotId, draft),
                  )
                }
              >
                {tr("Export configuration")}
              </button>
              {editable && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => file.current?.click()}
                >
                  {tr("Import configuration")}
                </button>
              )}
            </div>
          </form>
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            hidden
            aria-label={tr("Configuration JSON file")}
            onChange={(e) => {
              const selected = e.target.files?.[0];
              e.target.value = "";
              if (!selected) return;
              if (selected.size > 65536) {
                setError(tr("Configuration file must be at most 64 KiB."));
                return;
              }
              void selected
                .text()
                .then((text) => {
                  setDraft(configurationImport(text, robotId));
                  setIssues([]);
                  setValidated("");
                  setMessage(
                    tr("Imported into draft. Validate and save explicitly."),
                  );
                  setError("");
                })
                .catch(failed);
            }}
          />
          <h4>{tr("Configuration history")}</h4>
          {!history.length && (
            <p className="small muted">{tr("No saved revisions.")}</p>
          )}
          {history.map((revision) => (
            <button
              className="button configuration-history-row"
              key={revision.revision.toString()}
              disabled={busy}
              onClick={() => setPreview(revision)}
            >
              <span>
                {tr("Revision")} {revision.revision.toString()} ·{" "}
                {revision.createdBy}
              </span>
              <small>{revision.note}</small>
            </button>
          ))}
          {!!cursor && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void more()}
            >
              {tr("Load older revisions")}
            </button>
          )}
          {preview && (
            <div className="configuration-preview">
              <h4>
                {tr("Revision")} {preview.revision.toString()}
              </h4>
              <pre>
                {toJsonString(
                  ConfigurationModulesSchema,
                  preview.modules ?? empty(),
                  { prettySpaces: 2 },
                )}
              </pre>
              {editable && (
                <button
                  className="button"
                  disabled={busy || preview.revision === current.revision}
                  onClick={() =>
                    setPending({ action: "restore", source: preview })
                  }
                >
                  {tr("Restore as new revision")}
                </button>
              )}
            </div>
          )}
        </>
      )}
      {pending && (
        <Modal
          title={tr(
            pending.action === "reload"
              ? "Discard unsaved configuration?"
              : "Confirm configuration revision",
          )}
          onClose={() => {
            if (!busy) setPending(undefined);
          }}
        >
          <p className="small">
            {tr(
              pending.action === "reload"
                ? "Reload replaces your unsaved draft."
                : pending.action === "restore"
                  ? "Restore creates a new saved revision and replaces your draft. The robot applies it when online."
                  : "Save this desired configuration as a new revision? The robot applies it when online.",
            )}
          </p>
          {pending.action === "restore" && (
            <p>
              {tr("Source revision")}: {pending.source.revision.toString()}
            </p>
          )}
          <div className="robot-form-actions">
            <button
              className="button"
              disabled={busy}
              onClick={() => setPending(undefined)}
            >
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy || (pending.action !== "reload" && !editable)}
              onClick={() => {
                if (pending.action === "reload") {
                  setPending(undefined);
                  void load();
                } else void commit();
              }}
            >
              {tr("Confirm")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
