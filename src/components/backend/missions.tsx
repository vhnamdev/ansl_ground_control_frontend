"use client";
// Missions page: place waypoints, Upload (save, validate, publish, upload)
// and Start, plus saved missions and upload history.
import { HoldButton } from "@/components/hold-button";
import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  Upload,
  Plus,
  Trash2,
  Undo2,
  Route,
  FolderOpen,
  FileUp,
  Play,
  RefreshCw,
} from "lucide-react";
import { useBackend, usePermission, newRequestId } from "@/lib/backend/store";
import {
  missionPreferences,
  configuredWaypoint,
  appendConfiguredWaypoint,
} from "@/lib/backend/planning-preferences";
import { currentTeleop } from "@/lib/backend/teleop";
import { missionStartBlock } from "@/lib/backend/mission-readiness";
import {
  supportsCommand,
  supportsMissions,
  missionItemKinds,
  commandAllowedInMode,
  commandKinds,
} from "@/lib/robot-contract";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { apiError } from "@/lib/backend/api";
import { toast, type ToastMessage } from "@/lib/toast";
import { useGcs } from "@/lib/store";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { useI18n } from "@/lib/i18n";
import type { Robot } from "@/lib/fleet";
import {
  MissionPlanSchema,
  MissionStatus,
  UploadStatus,
  IssueSeverity,
  type MissionRecord,
  type MissionVersion,
  type MissionUpload,
  type ValidationResult,
} from "@/gen/orgcs/api/v1/mission_service_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { MissionItemKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { AltitudeReference } from "@/gen/orgcs/urp/v1/common_pb";
import { armInMissionMode } from "@/lib/backend/team-actions";
import { Badge, Modal, downloadJson } from "../ui";
import { VehicleParameters } from "./parameters";
import { MissionProgress } from "../mission-progress";
import { MissionRunControls } from "./mission-run-controls";
// Readable text for known server issue codes; others show the server message.
const issueText: Record<string, string> = {
  "item.outside_geofence": "Waypoint is outside the geofence.",
  "item.inside_exclusion": "Waypoint is inside an exclusion zone.",
  "item.speed_out_of_range": "Waypoint speed is out of range.",
  "item.position_invalid": "Waypoint position is invalid.",
  "mission.name_required": "The mission needs a name.",
  "mission.name_too_long": "The mission name is too long.",
  "mission.empty": "The mission has no waypoints.",
  "mission.too_many_items": "The mission has too many items.",
};
const hasError = (r?: ValidationResult) =>
  !!r?.issues.some((i) => i.severity === IssueSeverity.ERROR);

export function BackendMissionPlanner({
  robot,
  notify,
}: {
  robot: Robot;
  notify: (message: string) => void;
}) {
  const cached = useBackend.getState().missionEditors[robot.id];
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robot.id]);
  const issues = useBackend((s) => s.validationIssues);
  const points = useGcs((s) => s.waypoints);
  const draftDefaults = useGcs((s) => s.missionDefaults);
  const name = useGcs((s) => s.missionName);
  const history = useGcs((s) => s.waypointHistory);
  const edit = usePermission("mission.edit");
  const publish = usePermission("mission.publish");
  const uploadPermission = usePermission("mission.upload");
  const [mission, setMission] = useState<MissionRecord | undefined>(
    cached?.mission,
  );
  const [version, setVersion] = useState<MissionVersion | undefined>(
    cached?.version,
  );
  const [upload, setUpload] = useState<MissionUpload | undefined>(
    cached?.upload,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(cached?.saved ?? "");
  const [altitude, setAltitude] = useState(cached?.altitude ?? 20);
  const [kinds, setKinds] = useState<Record<string, MissionItemKind>>(
    cached?.kinds ?? {},
  );
  const [returnHome, setReturnHome] = useState(cached?.returnHome ?? false);
  const [library, setLibrary] = useState<MissionRecord[]>([]);
  const [versions, setVersions] = useState<MissionVersion[]>([]);
  const [uploads, setUploads] = useState<MissionUpload[]>([]);
  const lease = useBackend((s) => s.lease);
  const principal = useBackend((s) => s.principal);
  const importInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    useBackend.setState((state) => ({
      missionEditors: {
        ...state.missionEditors,
        [robot.id]: {
          mission,
          version,
          upload,
          saved,
          altitude,
          kinds,
          returnHome,
        },
      },
    }));
  }, [robot.id, mission, version, upload, saved, altitude, kinds, returnHome]);
  useEffect(() => {
    useBackend.setState({ validationIssues: [] });
  }, [robot.id]);

  const rthSupported =
    supportsMissions(raw) &&
    !!raw?.capabilities?.missions?.itemKinds.includes(
      MissionItemKind.RETURN_HOME,
    );
  const buildPlan = (
    planName: string,
    pts: typeof points,
    itemKinds: Record<string, MissionItemKind>,
    rth: boolean,
    alt: number,
  ) =>
    create(MissionPlanSchema, {
      name: planName,
      robotId: robot.id,
      vehicleType: raw?.vehicleType,
      defaults: draftDefaults ?? { speedMps: 1.2, acceptanceRadiusM: 2 },
      items: [
        ...pts.map((p, index) => ({
          kind:
            itemKinds[p.id] ??
            (robot.type === "UAV" &&
            index === 0 &&
            raw?.capabilities?.missions?.itemKinds.includes(
              MissionItemKind.TAKEOFF,
            )
              ? MissionItemKind.TAKEOFF
              : robot.type === "UAV" &&
                  index === pts.length - 1 &&
                  raw?.capabilities?.missions?.itemKinds.includes(
                    MissionItemKind.LAND,
                  )
                ? MissionItemKind.LAND
                : MissionItemKind.WAYPOINT),
          position: {
            latitudeDeg: p.lat,
            longitudeDeg: p.lng,
            altitudeM: robot.type === "UAV" ? alt : 0,
            altitudeReference:
              robot.type === "UAV"
                ? AltitudeReference.REL_HOME
                : AltitudeReference.UNSPECIFIED,
          },
          speedMps: p.speed,
          acceptanceRadiusM: p.acceptanceRadiusM ?? 2,
        })),
        ...(rth && rthSupported ? [{ kind: MissionItemKind.RETURN_HOME }] : []),
      ],
    });
  const stamp = (p: ReturnType<typeof buildPlan>) =>
    JSON.stringify(p, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  // An unnamed draft is named at upload; the live check must not block on it.
  const plan = buildPlan(
    name.trim() || "Route",
    points,
    kinds,
    returnHome,
    altitude,
  );
  const fingerprint = stamp(plan);
  const dirty = fingerprint !== saved;
  // Live check of the plan being edited (debounced); a failed call never blocks.
  const [check, setCheck] = useState<ValidationResult>();
  const [checkDown, setCheckDown] = useState(false);
  useEffect(() => {
    if (!api || points.length === 0) return;
    const c = new AbortController();
    const t = setTimeout(() => {
      void api.mission
        .validateMission({ plan }, { signal: c.signal })
        .then((r) => {
          setCheck(r.result);
          setCheckDown(false);
          useBackend.setState({ validationIssues: r.result?.issues ?? [] });
        })
        .catch(() => {
          if (!c.signal.aborted) setCheckDown(true);
        });
    }, 500);
    return () => {
      clearTimeout(t);
      c.abort();
    };
    // plan is derived from fingerprint
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, fingerprint, points.length]);
  const blocked = points.length > 0 && hasError(check) && !checkDown;
  const refreshLibrary = useCallback(
    async (signal?: AbortSignal) => {
      if (!api) return;
      const r = await api.mission.listMissions(
        { robotId: robot.id, pageSize: 50 },
        { signal },
      );
      setLibrary(r.missions);
    },
    [api, robot.id],
  );
  const refreshUploads = useCallback(
    async (signal?: AbortSignal) => {
      if (!api) return;
      const r = await api.mission.listUploads(
        { robotId: robot.id, limit: 10 },
        { signal },
      );
      setUploads(r.uploads);
    },
    [api, robot.id],
  );
  useEffect(() => {
    const c = new AbortController();
    const t = setTimeout(() => {
      void refreshLibrary(c.signal).catch((e) => {
        if (!c.signal.aborted) setError(apiError(e));
      });
      void refreshUploads(c.signal).catch(() => {});
    }, 0);
    return () => {
      c.abort();
      clearTimeout(t);
    };
  }, [refreshLibrary, refreshUploads]);
  const missionId = mission?.missionId;
  const latestVersion = mission?.latestVersion;
  useEffect(() => {
    if (!api || !missionId) return;
    const c = new AbortController();
    void api.mission
      .listMissionVersions({ missionId }, { signal: c.signal })
      .then((r) => setVersions(r.versions))
      .catch(() => {});
    return () => c.abort();
  }, [api, missionId, latestVersion]);
  /** Loads a server mission into the editor. */
  function openMission(record: MissionRecord) {
    const p = record.plan;
    setMission(record);
    setVersion(undefined);
    setUpload(undefined);
    useBackend.setState({
      validationIssues: record.lastValidation?.issues ?? [],
    });
    if (!p) return;
    const positional = p.items.filter((i) => i.position);
    const ids = positional.map(() => crypto.randomUUID());
    const loadedKinds = Object.fromEntries(
      positional.map((i, n) => [ids[n], i.kind]),
    );
    const rth = p.items.some((i) => i.kind === MissionItemKind.RETURN_HOME);
    const loadedPoints = positional.map((i, n) => ({
      id: ids[n],
      lng: i.position!.longitudeDeg,
      lat: i.position!.latitudeDeg,
      speed: i.speedMps || p.defaults?.speedMps || 1.2,
      acceptanceRadiusM: i.acceptanceRadiusM,
    }));
    const alt =
      robot.type === "UAV"
        ? (positional.find((i) => i.position!.altitudeM > 0)?.position
            ?.altitudeM ?? altitude)
        : altitude;
    setKinds(loadedKinds);
    setReturnHome(rth);
    setAltitude(alt);
    useGcs.getState().setMissionName(p.name);
    useGcs.getState().setWaypoints(loadedPoints, {
      speedMps: p.defaults?.speedMps ?? 1.2,
      acceptanceRadiusM: p.defaults?.acceptanceRadiusM ?? 2,
    });
    // The editor now equals the server copy.
    setSaved(stamp(buildPlan(p.name, loadedPoints, loadedKinds, rth, alt)));
  }
  // The mission start command needs the exact uploaded version + checksum.
  const latestUpload = uploads[0];
  const acknowledged =
    latestUpload?.status === UploadStatus.ACKNOWLEDGED &&
    (!missionId || latestUpload.missionId === missionId)
      ? latestUpload
      : undefined;
  const ownsLease =
    !!lease &&
    lease.robotId === robot.id &&
    lease.operatorId === principal?.subject;
  const armed = useBackend((s) => !!s.snapshots[robot.id]?.state?.mode?.armed);
  // A mission starts only in Mission mode.
  const operating = useBackend(
    (s) => s.snapshots[robot.id]?.state?.mode?.operatingMode,
  );
  const missionMode = operating === OperatingMode.MISSION;
  const px4Mode = useBackend(
    (s) => s.snapshots[robot.id]?.state?.mode?.mode ?? "",
  );
  // PX4 is driving itself: a new upload could start or redirect it at once.
  const drivingItself = armed && px4Mode === "AUTO";
  const has = (k: CommandKind) => supportsCommand(raw, k);
  // Why "Start mission" cannot run now ("" = it can).
  const startBlocked = missionStartBlock(
    useBackend.getState(),
    robot.id,
    acknowledged,
  );
  const [confirmStart, setConfirmStart] = useState(false);
  const [step, setStep] = useState("");
  /** Sends one command with a fresh request id; throws unless it took effect. */
  async function command(
    leaseId: string,
    c: Parameters<
      NonNullable<typeof api>["control"]["issueCommand"]
    >[0]["command"],
  ) {
    const current = useBackend.getState();
    if (
      !c?.case ||
      !commandAllowedInMode(
        current.registry[robot.id],
        commandKinds[c.case] ?? CommandKind.UNSPECIFIED,
        current.snapshots[robot.id]?.state?.mode?.mode ?? "",
      )
    )
      throw new Error("Robot capabilities or control authority changed.");
    const r = await api!.control.issueCommand({
      robotId: robot.id,
      leaseId,
      confirmed: true,
      requestId: newRequestId(),
      command: c,
    });
    const st = r.command?.status ?? CommandStatus.UNSPECIFIED;
    if (st !== CommandStatus.APPLIED && st !== CommandStatus.ACCEPTED)
      throw new Error(
        `${CommandStatus[st]}${r.command?.message ? `: ${r.command.message}` : ""}`,
      );
  }
  /** Start mission = take control, Manual -> arm -> Mission mode, start. */
  function startMission() {
    setConfirmStart(false);
    void action(
      async () => {
        const changed = missionStartBlock(
          useBackend.getState(),
          robot.id,
          acknowledged,
        );
        if (changed) throw new Error(changed);
        let l = ownsLease ? lease : undefined;
        if (!l) {
          setStep("Taking control…");
          l = await currentTeleop(robot.id)?.acquire();
          if (!l) throw new Error("Could not take control of the robot.");
          useBackend.setState({ lease: l });
        }
        // manual-v2 arms only in web Manual: Manual -> ARM -> Mission, as the fleet path does.
        if (!armed || (!missionMode && has(CommandKind.SET_OPERATING_MODE))) {
          setStep(armed ? "Switching to Mission mode…" : "Arming…");
          await armInMissionMode(robot.id);
        }
        setStep("Starting…");
        await command(l.leaseId, {
          case: "missionStart",
          value: {
            missionId: acknowledged!.missionId,
            version: acknowledged!.version,
            checksum: acknowledged!.checksum,
          },
        });
        setStep("Mission started.");
        await refreshUploads();
      },
      {
        loading: { title: `${robot.name} · ${tr("Starting mission…")}` },
        success: { title: `${robot.name} · ${tr("Mission started.")}` },
      },
    );
  }
  /** Upload = save the route, let the server check it, publish, send to the robot. */
  function uploadToRobot() {
    void action(
      async () => {
        if (!supportsMissions(useBackend.getState().registry[robot.id]))
          throw new Error("This robot cannot run missions.");
        const planName =
          name.trim() ||
          `Route ${new Date().toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}`;
        if (!name.trim()) useGcs.getState().setMissionName(planName);
        const p = buildPlan(planName, points, kinds, returnHome, altitude);
        const unchanged = !!mission && stamp(p) === saved;
        setStep("Checking the route…");
        try {
          const pre = await api!.mission.validateMission({ plan: p });
          setCheck(pre.result);
          setCheckDown(false);
          useBackend.setState({ validationIssues: pre.result?.issues ?? [] });
          if (hasError(pre.result))
            throw new Error("The route has problems: see the list below.");
        } catch (e) {
          // Network failure: the server validates again on publish.
          if (e instanceof ConnectError) setCheckDown(true);
          else throw e;
        }
        let m = mission;
        if (!unchanged) {
          const r = m
            ? await api!.mission.updateMission({
                missionId: m.missionId,
                expectedRevision: m.revision,
                plan: p,
              })
            : await api!.mission.createMission({ plan: p });
          m = r.mission;
          setMission(m);
          setSaved(stamp(p));
          void refreshLibrary();
        }
        if (!m) throw new Error("The server did not save the route.");
        const check = m.lastValidation;
        useBackend.setState({ validationIssues: check?.issues ?? [] });
        if (check && !check.valid)
          throw new Error("The route has problems: see the list below.");
        let v = unchanged && version ? version : undefined;
        if (!v) {
          const pub = await api!.mission.publishMission({
            missionId: m.missionId,
            expectedRevision: m.revision,
          });
          v = pub.version;
          setVersion(v);
          const latest = await api!.mission.getMission({
            missionId: m.missionId,
          });
          if (latest.mission) setMission(latest.mission);
        }
        if (!v) throw new Error("The server did not publish the route.");
        setStep("Sending to the robot…");
        if (!supportsMissions(useBackend.getState().registry[robot.id]))
          throw new Error("This robot cannot run missions.");
        const result = await api!.mission.uploadMission({
          missionId: v.missionId,
          version: v.version,
          robotId: robot.id,
          requestId: newRequestId(),
        });
        if (result.upload?.status === UploadStatus.ACKNOWLEDGED)
          useBackend.setState((s) => ({
            // A fresh upload starts a new run: forget an older stop of the same version.
            dismissedRuns: Object.fromEntries(
              Object.entries(s.dismissedRuns).filter(([id]) => id !== robot.id),
            ),
            sentDrafts: {
              ...s.sentDrafts,
              [robot.id]: { key: `${v.missionId}@${v.version}`, live: false },
            },
          }));
        setUpload(result.upload);
        await refreshUploads();
        if (result.upload?.status !== UploadStatus.ACKNOWLEDGED)
          throw new Error(
            `The robot did not accept the route${result.upload?.reason ? `: ${result.upload.reason}` : "."}`,
          );
        setStep("Uploaded to the robot. Press Start mission when ready.");
      },
      {
        loading: { title: `${robot.name} · ${tr("Uploading mission…")}` },
        success: {
          title: `${robot.name} · ${tr("Route uploaded to the robot.")}`,
        },
      },
    );
  }
  async function action(
    fn: () => Promise<void>,
    messages?: { loading: ToastMessage; success: ToastMessage },
  ) {
    setBusy(true);
    setError("");
    try {
      const operation = fn();
      await (messages
        ? toast.promise(operation, {
            ...messages,
            error: (e) => ({
              title: `${robot.name} · ${tr("Mission action failed")}`,
              detail:
                ConnectError.from(e).code === Code.Aborted
                  ? tr(
                      "Someone else changed this mission. Open it again from Saved missions.",
                    )
                  : e instanceof ConnectError
                    ? apiError(e)
                    : (e as Error).message,
            }),
          })
        : operation);
    } catch (e) {
      setStep("");
      setError(
        ConnectError.from(e).code === Code.Aborted
          ? "Someone else changed this mission. Open it again from Saved missions."
          : e instanceof ConnectError
            ? apiError(e)
            : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  const uploadId = upload?.uploadId;
  const uploadMissionId = upload?.missionId;
  useEffect(() => {
    if (!api || !uploadId || !uploadMissionId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api!.mission.listUploads(
          { robotId: robot.id, missionId: uploadMissionId, limit: 20 },
          { signal: controller.signal },
        );
        const current = result.uploads.find((u) => u.uploadId === uploadId);
        if (current) setUpload(current);
        void refreshUploads(controller.signal).catch(() => {});
      } catch (e) {
        if (!controller.signal.aborted) setError(apiError(e));
      }
      if (!controller.signal.aborted)
        timer = setTimeout(() => void poll(), 2000);
    }
    timer = setTimeout(() => void poll(), 2000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, robot.id, uploadId, uploadMissionId, refreshUploads]);
  function resetEditor() {
    setStep("");
    setMission(undefined);
    setVersion(undefined);
    setUpload(undefined);
    setKinds({});
    setReturnHome(false);
    setSaved("");
  }
  function newMission() {
    resetEditor();
    useGcs.getState().setWaypoints([]);
    useGcs.getState().setMissionName("");
    useBackend.setState({ validationIssues: [] });
  }
  // The store clears an uploaded draft when its run ends or is stopped: reset the editor too.
  const sentKey = useBackend((s) => s.sentDrafts[robot.id]);
  const hadSent = useRef(false);
  useEffect(() => {
    if (sentKey) hadSent.current = true;
    else if (hadSent.current) {
      hadSent.current = false;
      resetEditor();
    }
  }, [sentKey]);
  // Editing after the upload makes it an unsent draft again: keep it.
  useEffect(() => {
    if (dirty && sentKey) {
      hadSent.current = false; // a user edit is not a run end: keep the editor state
      useBackend.setState((s) => {
        const sentDrafts = { ...s.sentDrafts };
        delete sentDrafts[robot.id];
        return { sentDrafts };
      });
    }
  }, [dirty, sentKey, robot.id]);
  const replacePoints = () => {
    if (!robot.positionValid) return;
    useGcs
      .getState()
      .setWaypoints(
        [
          configuredWaypoint(robot.id, robot.position[0], robot.position[1]),
          configuredWaypoint(
            robot.id,
            robot.position[0] + 0.0005,
            robot.position[1] + 0.0005,
          ),
        ],
        missionPreferences(robot.id),
      );
  };
  return (
    <aside className="mission-planner backend-missions">
      <div className="panel-title">
        <h3>
          <Route size={14} />
          {tr("Mission")}
        </h3>
        <Badge>{mission ? MissionStatus[mission.status] : tr("Unsaved")}</Badge>
      </div>
      <MissionProgress robotId={robot.id} />
      <details className="mission-more">
        <summary>{tr("Saved missions & import")}</summary>
        <div className="mission-library">
          <div className="mission-actions">
            <span className="mini-label">
              <FolderOpen size={12} /> {tr("Server missions for this robot")}
            </span>
            <button
              className="icon-button"
              aria-label={tr("Reload missions")}
              onClick={() =>
                void action(async () => {
                  await refreshLibrary();
                })
              }
            >
              <RefreshCw size={12} />
            </button>
          </div>
          {library.map((m) => (
            <div
              key={m.missionId}
              className={`detail-row mission-row ${m.missionId === missionId ? "selected" : ""}`}
            >
              <button
                className="link-button"
                disabled={busy}
                onClick={() => openMission(m)}
                title={tr("Open in editor")}
              >
                {m.plan?.name || m.missionId.slice(0, 8)}
              </button>
              <span className="row-actions">
                <Badge>
                  {MissionStatus[m.status]}
                  {m.latestVersion ? ` · v${m.latestVersion}` : ""}
                </Badge>
                {edit && (
                  <button
                    className="icon-button"
                    aria-label={`${tr("Delete mission")} ${m.plan?.name ?? ""}`}
                    disabled={busy}
                    onClick={() => {
                      if (
                        !window.confirm(
                          tr(
                            "Delete this mission draft? Published versions are kept.",
                          ),
                        )
                      )
                        return;
                      void action(async () => {
                        await api!.mission.deleteMission({
                          missionId: m.missionId,
                        });
                        if (m.missionId === missionId) {
                          setMission(undefined);
                          setVersion(undefined);
                        }
                        await refreshLibrary();
                        notify("Mission deleted.");
                      });
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </span>
            </div>
          ))}
          {!library.length && (
            <p className="small muted">{tr("No saved missions yet.")}</p>
          )}
          <div className="mission-actions">
            <button className="button" disabled={busy} onClick={newMission}>
              <Plus size={13} />
              {tr("New mission")}
            </button>
            {edit && (
              <>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => importInput.current?.click()}
                >
                  <FileUp size={13} />
                  {tr("Import QGC .plan")}
                </button>
                <input
                  ref={importInput}
                  type="file"
                  accept=".plan,application/json"
                  hidden
                  aria-label={tr("QGC plan file")}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    void action(async () => {
                      if (file.size > 5 * 1024 * 1024)
                        throw new Error("Plan file is larger than 5 MiB.");
                      const result = await api!.mission.importQgcPlan({
                        planJson: await file.text(),
                        name: file.name.replace(/\.plan$/i, ""),
                        vehicleType: raw?.vehicleType,
                      });
                      if (result.mission) {
                        // Imported plans have no robot: bind it to this one.
                        const bound = await api!.mission.updateMission({
                          missionId: result.mission.missionId,
                          expectedRevision: result.mission.revision,
                          plan: { ...result.mission.plan!, robotId: robot.id },
                        });
                        if (bound.mission) openMission(bound.mission);
                      }
                      await refreshLibrary();
                      if (result.warnings.length)
                        toast.warning(
                          `Imported with warnings: ${result.warnings.join("; ")}`,
                        );
                      else notify("QGC plan imported.");
                    });
                  }}
                />
              </>
            )}
          </div>
        </div>
      </details>
      <label className="field-label">
        {tr("MISSION NAME")}
        <input
          value={name}
          disabled={!edit || busy}
          aria-label={tr("Mission name")}
          onChange={(e) => useGcs.getState().setMissionName(e.target.value)}
        />
      </label>
      <div className="mission-actions">
        <button
          className="button"
          disabled={!edit || !robot.positionValid || busy}
          onClick={replacePoints}
        >
          {tr("New route at robot")}
        </button>
        <button
          className="icon-button"
          aria-label={tr("Undo waypoint change")}
          disabled={!edit || !history.length}
          onClick={() => useGcs.getState().undoWaypoints()}
        >
          <Undo2 size={14} />
        </button>
      </div>
      <p className="small muted">
        {tr(
          "Drag numbered waypoints. Server validation determines the allowed geofence and capability constraints.",
        )}
      </p>
      {robot.type === "UAV" && (
        <label className="field-label">
          {tr("Altitude relative to home (m)")}
          <input
            type="number"
            min="1"
            max="120"
            disabled={!edit}
            value={altitude}
            onChange={(e) => setAltitude(Number(e.target.value))}
          />
        </label>
      )}
      <div className="waypoint-list">
        {points.map((p, index) => (
          <div
            key={p.id}
            className={`waypoint-row ${issues.some((i) => i.itemIndex === index && i.severity === IssueSeverity.ERROR) ? "invalid-waypoint" : ""}`}
          >
            <span className="waypoint-number">{index + 1}</span>
            <div>
              <span className="mono">
                {p.lat.toFixed(5)}, {p.lng.toFixed(5)}
              </span>
              <select
                disabled={!edit}
                aria-label={`${tr("Waypoint type")} ${index + 1}`}
                value={plan.items[index].kind}
                onChange={(e) =>
                  setKinds((s) => ({ ...s, [p.id]: Number(e.target.value) }))
                }
              >
                {missionItemKinds(raw)
                  .filter((kind) => kind !== MissionItemKind.RETURN_HOME)
                  .map((kind) => (
                    <option key={kind} value={kind}>
                      {MissionItemKind[kind]}
                    </option>
                  ))}
              </select>
            </div>
            <input
              className="backend-speed"
              aria-label={`${tr("Waypoint speed")} ${index + 1}`}
              type="number"
              value={p.speed}
              min="0.1"
              max="3"
              step=".1"
              disabled={!edit}
              onChange={(e) =>
                useGcs
                  .getState()
                  .setWaypoints(
                    points.map((v) =>
                      v.id === p.id
                        ? { ...v, speed: Number(e.target.value) }
                        : v,
                    ),
                  )
              }
            />
            <button
              className="icon-button"
              aria-label={`${tr("Remove waypoint")} ${index + 1}`}
              disabled={!edit}
              onClick={() =>
                useGcs
                  .getState()
                  .setWaypoints(points.filter((v) => v.id !== p.id))
              }
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
      {raw?.capabilities?.missions?.itemKinds.includes(
        MissionItemKind.RETURN_HOME,
      ) && (
        <label className="checkbox-row">
          <input
            type="checkbox"
            disabled={!edit}
            checked={returnHome}
            onChange={(e) => setReturnHome(e.target.checked)}
          />
          {tr("Return home after the last waypoint")}
        </label>
      )}
      <button
        className="button full"
        disabled={!edit || busy || points.length >= 100}
        onClick={() => {
          const p = points.at(-1) ?? {
            lng: robot.position[0],
            lat: robot.position[1],
          };
          appendConfiguredWaypoint(robot.id, p.lng + 0.0003, p.lat + 0.0003);
        }}
      >
        <Plus size={13} />
        {tr("Add next waypoint")}
      </button>
      {uploadPermission && edit && publish && (
        <button
          className="button primary full"
          disabled={
            busy ||
            points.length === 0 ||
            !supportsMissions(raw) ||
            drivingItself ||
            raw.connectivity !== 2 ||
            !raw.enabled ||
            blocked
          }
          title={
            blocked
              ? tr("Fix the errors listed below before uploading.")
              : undefined
          }
          onClick={uploadToRobot}
        >
          <Upload size={14} />
          {tr("Upload to robot")}
        </button>
      )}
      {drivingItself && (
        <p className="small muted">
          {tr(
            "The robot is driving itself (PX4 AUTO, armed): switch the RC to manual or disarm before uploading a new route.",
          )}
        </p>
      )}
      {step && (
        <p className="mission-step" role="status">
          {tr(step)}
        </p>
      )}
      <details className="mission-more">
        <summary>{tr("Mission control")}</summary>
        <div className="mission-control-panel">
          <MissionRunControls key={robot.id} robotId={robot.id} />
          <details className="mission-details">
            <summary>{tr("Mission details")}</summary>
            <div className="mission-info">
              {mission && (
                <>
                  <div className="detail-row">
                    <span>{tr("Status")}</span>
                    <Badge>{MissionStatus[mission.status]}</Badge>
                  </div>
                  {mission.latestVersion && (
                    <div className="detail-row">
                      <span>{tr("Latest version")}</span>
                      <span className="mono">v{mission.latestVersion}</span>
                    </div>
                  )}
                  <div className="detail-row">
                    <span>{tr("Created")}</span>
                    <time className="mono">
                      {mission.createdAt
                        ? new Date(
                            Number(mission.createdAt.seconds) * 1000,
                          ).toLocaleString("en-GB")
                        : "—"}
                    </time>
                  </div>
                </>
              )}
              {upload && (
                <>
                  <div className="detail-row">
                    <span>{tr("Upload status")}</span>
                    <Badge
                      tone={
                        upload.status === UploadStatus.ACKNOWLEDGED
                          ? "green"
                          : "amber"
                      }
                    >
                      {UploadStatus[upload.status]}
                    </Badge>
                  </div>
                  {upload.updatedAt && (
                    <div className="detail-row">
                      <span>{tr("Uploaded")}</span>
                      <time className="mono">
                        {new Date(
                          Number(upload.updatedAt.seconds) * 1000,
                        ).toLocaleString("en-GB")}
                      </time>
                    </div>
                  )}
                </>
              )}
            </div>
          </details>
        </div>
      </details>
      <details className="mission-more">
        <summary>{tr("History")}</summary>
        <div className="server-mission-state">
          {mission && (
            <div className="mission-actions">
              <button
                className="button"
                onClick={() =>
                  void action(async () => {
                    const result = await api!.mission.getMission({
                      missionId: mission.missionId,
                    });
                    if (result.mission) openMission(result.mission);
                  })
                }
              >
                {tr("Reload from server")}
              </button>
              <button
                className="button"
                onClick={() =>
                  void action(async () => {
                    const data = await api!.mission.exportQgcPlan({
                      missionId: mission.missionId,
                    });
                    downloadJson(
                      data.fileName || "mission.plan",
                      JSON.parse(data.planJson),
                    );
                  })
                }
              >
                {tr("Export QGC")}
              </button>
            </div>
          )}
          <div className="detail-row">
            <span>{tr("Server draft")}</span>
            <Badge>
              {mission ? MissionStatus[mission.status] : "—"}
              {dirty ? " *" : ""}
            </Badge>
          </div>
          <div className="detail-row">
            <span>{tr("Robot upload")}</span>
            <Badge>{upload ? UploadStatus[upload.status] : "—"}</Badge>
          </div>
          {version && (
            <p className="mono small">
              v{version.version} · {version.mission?.checksum.slice(0, 12)}
            </p>
          )}
          {missionId && versions.length > 0 && (
            <div className="mission-versions">
              <span className="mini-label">{tr("Published versions")}</span>
              {versions.map((v) => (
                <div className="detail-row" key={v.version}>
                  <button
                    className="link-button"
                    onClick={() =>
                      void action(async () => {
                        const r = await api!.mission.getMissionVersion({
                          missionId: v.missionId,
                          version: v.version,
                        });
                        setVersion(r.version);
                      })
                    }
                    title={tr("Select this version for upload")}
                  >
                    v{v.version} ·{" "}
                    {v.publishedAt
                      ? new Date(
                          Number(v.publishedAt.seconds) * 1000,
                        ).toLocaleString("en-GB")
                      : ""}
                  </button>
                  <span className="row-actions">
                    <span className="mono small">
                      {v.mission?.checksum.slice(0, 8)}
                    </span>
                    <button
                      className="icon-button"
                      aria-label={`${tr("Export version")} ${v.version}`}
                      onClick={() =>
                        void action(async () => {
                          const data = await api!.mission.exportQgcPlan({
                            missionId: v.missionId,
                            version: v.version,
                          });
                          downloadJson(
                            data.fileName || `mission-v${v.version}.plan`,
                            JSON.parse(data.planJson),
                          );
                        })
                      }
                    >
                      <Upload
                        size={12}
                        style={{ transform: "rotate(180deg)" }}
                      />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
          {uploads.length > 0 && (
            <div className="mission-uploads">
              <span className="mini-label">{tr("Uploads to this robot")}</span>
              {uploads.slice(0, 5).map((u) => (
                <div className="detail-row" key={u.uploadId}>
                  <span className="mono small">
                    {u.requestedAt
                      ? new Date(
                          Number(u.requestedAt.seconds) * 1000,
                        ).toLocaleTimeString("en-GB")
                      : ""}{" "}
                    v{u.version} · {u.checksum.slice(0, 8)}
                  </span>
                  <Badge
                    tone={
                      u.status === UploadStatus.ACKNOWLEDGED ||
                      u.status === UploadStatus.COMPLETED ||
                      u.status === UploadStatus.ACTIVE
                        ? "green"
                        : "muted"
                    }
                  >
                    {UploadStatus[u.status]}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
      <VehicleParameters robotId={robot.id} />
      <button
        className="button primary full start-mission"
        disabled={busy || !!startBlocked}
        onClick={() => setConfirmStart(true)}
      >
        <Play size={14} />
        {tr("Start mission")}
        {acknowledged ? ` · v${acknowledged.version}` : ""}
      </button>
      {startBlocked && acknowledged && (
        <p className="small muted">{tr(startBlocked)}</p>
      )}
      <p className="small muted">
        {tr(
          "Upload sends the route to the robot. It moves only after Start mission, and the RC transmitter always overrides.",
        )}
      </p>
      {confirmStart && (
        <Modal
          title={tr("Start mission")}
          onClose={() => setConfirmStart(false)}
        >
          <p className="small">
            {tr("The robot will")}{" "}
            {[
              !ownsLease && tr("take control"),
              !missionMode && tr("switch to Mission mode"),
              !armed && has(CommandKind.ARM) && tr("arm"),
              tr("drive the uploaded route"),
            ]
              .filter(Boolean)
              .join(", ")}
            . {tr("Keep the RC transmitter at hand to take over at any time.")}
          </p>
          <div className="robot-form-actions">
            <button className="button" onClick={() => setConfirmStart(false)}>
              {tr("Cancel")}
            </button>
            <HoldButton onConfirm={() => void startMission()}>
              <Play size={13} />
              {tr("Start")}
            </HoldButton>
          </div>
        </Modal>
      )}
      {points.length > 0 && check && check.totalDistanceM > 0 && (
        <p className="small muted">
          {tr("Route length")}: {Math.round(check.totalDistanceM)} m
          {check.estimatedDurationS > 0 &&
            ` · ${tr("Estimated time")}: ${Math.ceil(check.estimatedDurationS / 60)} min`}
        </p>
      )}
      {blocked && (
        <p className="small muted">
          {tr("Upload is blocked while the route has errors.")}
        </p>
      )}
      {points.length > 0 && checkDown && (
        <p className="small muted" role="status">
          {tr("Validation unavailable")}
          {" · "}
          {tr("the server still checks the route when you upload.")}
        </p>
      )}
      {issues.map((issue, index) => (
        <p
          className={
            issue.severity === IssueSeverity.ERROR
              ? "form-error"
              : "small muted"
          }
          key={index}
        >
          {issue.itemIndex >= 0 ? `WP ${issue.itemIndex + 1}: ` : ""}
          {issueText[issue.code] ? tr(issueText[issue.code]) : issue.message}
        </p>
      ))}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </aside>
  );
}
