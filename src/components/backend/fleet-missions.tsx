"use client";

import { HolderChip } from "./holder-chip";
import { useHolder } from "@/lib/backend/lease-holders";
import { StartChecklist, useStartChecklist } from "./start-checklist";
import { checklistPasses } from "@/lib/start-checklist";
import { HoldButton } from "@/components/hold-button";
import { useCallback, useEffect, useMemo, useState } from "react";
import { House, Pause, Play, RefreshCw, Square } from "lucide-react";
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import type { MissionUpload } from "@/gen/orgcs/api/v1/mission_service_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { Connectivity } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { VehicleType } from "@/gen/orgcs/urp/v1/common_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { apiError } from "@/lib/backend/api";
import { issue as teamIssue, sendStop } from "@/lib/backend/team-actions";
import {
  endFleetMissionSession,
  participateFleetMission,
  fleetLease,
  releaseFleetLease,
  retainFleetLease,
} from "@/lib/backend/fleet-mission-session";
import {
  classifyFleetMission,
  missionStartBlock,
  newestUpload,
  type FleetMissionReadiness,
} from "@/lib/backend/mission-readiness";
import {
  canDriveRobot,
  dismissRuns,
  newRequestId,
  useBackend,
  visibleRegistry,
} from "@/lib/backend/store";
import { toast } from "@/lib/toast";
import {
  commandAllowedInMode,
  commandKinds,
  supportsCommand,
} from "@/lib/robot-contract";
import { webSelectableModes } from "@/lib/manual-authority";
import { useI18n } from "@/lib/i18n";
import { Badge, Modal } from "../ui";

type Row = {
  robotId: string;
  robotName: string;
  missionName: string;
  upload?: MissionUpload;
  readiness: FleetMissionReadiness;
  reason: string;
  leaseBlocked?: boolean;
};

type Result = {
  robotId: string;
  robotName: string;
  message: string;
  ok: boolean;
};

function tone(readiness: FleetMissionReadiness) {
  if (readiness === "READY") return "green" as const;
  if (readiness === "BLOCKED") return "amber" as const;
  return "muted" as const;
}

export function FleetMissions({
  compact = false,
  dock = false,
}: {
  compact?: boolean;
  /** GUI review G: one row per robot with group commands, docked at the map's bottom edge. */
  dock?: boolean;
}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const principal = useBackend((s) => s.principal);
  const registry = useBackend((s) => s.registry);
  const snapshots = useBackend((s) => s.snapshots);
  const connected = useBackend((s) => s.connected);
  const participants = useBackend((s) => s.fleetMissions);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState("");
  const [unchecked, setUnchecked] = useState<Record<string, boolean>>({});
  const colors = useBackend((s) => s.robots);

  const robots = useMemo(
    () =>
      visibleRegistry(registry)
        .filter((robot) => canDriveRobot(robot, principal))
        .sort((a, b) =>
          (a.displayName || a.robotId).localeCompare(
            b.displayName || b.robotId,
          ),
        ),
    [registry, principal],
  );

  const load = useCallback(async () => {
    if (!api) return [] as Row[];
    const loaded = await Promise.all(
      robots.map(async (robot): Promise<Row> => {
        try {
          const [uploads, leaseResult] = await Promise.all([
            api.mission.listUploads({
              robotId: robot.robotId,
              limit: 10,
            }),
            api.control.getLease({ robotId: robot.robotId }),
          ]);
          const upload = newestUpload(uploads.uploads);
          let missionName = "";
          if (upload?.missionId) {
            const mission = await api.mission
              .getMission({ missionId: upload.missionId })
              .catch(() => undefined);
            missionName = mission?.mission?.plan?.name ?? upload.missionId;
          }
          const state = classifyFleetMission(
            useBackend.getState(),
            robot.robotId,
            upload,
          );
          const heldByOther =
            leaseResult.lease &&
            leaseResult.lease.operatorId !== principal?.subject;
          return {
            robotId: robot.robotId,
            robotName: robot.displayName || robot.robotId,
            missionName,
            upload,
            leaseBlocked: !!heldByOther,
            ...(heldByOther
              ? {
                  readiness: "BLOCKED" as const,
                  reason: "Another operator holds control.",
                }
              : state),
          };
        } catch (e) {
          return {
            robotId: robot.robotId,
            robotName: robot.displayName || robot.robotId,
            missionName: "",
            readiness: "BLOCKED",
            reason: apiError(e),
          };
        }
      }),
    );
    setRows(loaded);
    return loaded;
  }, [api, principal, robots]);

  // Ignore position/age ticks: only mission changes require fetching uploads.
  const missionKey = useMemo(
    () =>
      JSON.stringify(
        Object.keys(snapshots)
          .sort()
          .map((id) => {
            const mission = snapshots[id].state?.mission;
            return [id, mission?.missionId, mission?.version, mission?.state];
          }),
      ),
    [snapshots],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (!controller.signal.aborted) void load();
    }, 500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [load, missionKey]);

  const liveRows = useMemo(() => {
    const liveState = {
      ...useBackend.getState(),
      snapshots,
      connected,
      fleetMissions: participants,
    };
    return rows.map((row) => ({
      ...row,
      ...(row.leaseBlocked
        ? {
            readiness: "BLOCKED" as const,
            reason: "Another operator holds control.",
          }
        : classifyFleetMission(liveState, row.robotId, row.upload)),
    }));
  }, [rows, participants, snapshots, connected]);
  const ready = liveRows.filter((row) => row.readiness === "READY");
  // GUI review J: "ready" for a group start also needs the automatic pre-start checklist.
  const check = useStartChecklist(
    ready.map((row) => row.robotId),
    {
      needsMission: true,
      uploads: Object.fromEntries(ready.map((r) => [r.robotId, r.upload])),
    },
  );
  const startable = ready.filter((row) =>
    checklistPasses(check.lists[row.robotId]),
  );
  // Stop all covers every running mission, however it was started.
  const running = [
    ...new Set([
      ...Object.keys(participants),
      ...liveRows
        .filter((row) => row.readiness === "RUNNING")
        .map((row) => row.robotId),
    ]),
  ];
  // Panic stop also covers any online ground robot that is armed or in AUTO, however it got there.
  const stoppable = [
    ...new Set([
      ...running,
      ...robots
        .filter((robot) => {
          const mode = snapshots[robot.robotId]?.state?.mode;
          return (
            robot.vehicleType !== VehicleType.UAV &&
            robot.connectivity === Connectivity.ONLINE &&
            (mode?.armed || /^AUTO/i.test(mode?.mode ?? ""))
          );
        })
        .map((robot) => robot.robotId),
    ]),
  ];

  async function issue(
    robotId: string,
    leaseId: string,
    command: Parameters<
      NonNullable<typeof api>["control"]["issueCommand"]
    >[0]["command"],
  ) {
    if (!api || !command?.case) throw new Error("Backend is not connected.");
    const state = useBackend.getState();
    const kind = commandKinds[command.case] ?? CommandKind.UNSPECIFIED;
    if (
      command.case !== "stopMotion" &&
      !commandAllowedInMode(
        state.registry[robotId],
        kind,
        state.snapshots[robotId]?.state?.mode?.mode ?? "",
      )
    )
      throw new Error("Robot capabilities or control authority changed.");
    const response = await api.control.issueCommand({
      robotId,
      leaseId: command.case === "stopMotion" ? "" : leaseId,
      requestId: newRequestId(),
      confirmed: command.case !== "stopMotion",
      command,
    });
    const status = response.command?.status ?? CommandStatus.UNSPECIFIED;
    if (status !== CommandStatus.APPLIED && status !== CommandStatus.ACCEPTED)
      throw new Error(
        response.command?.message ||
          CommandStatus[status] ||
          "Command rejected.",
      );
  }

  async function prepareOne(row: Row) {
    const upload = row.upload;
    try {
      const before = missionStartBlock(
        useBackend.getState(),
        row.robotId,
        upload,
      );
      if (before) throw new Error(before);
      const lease = await retainFleetLease(row.robotId);
      const afterLease = missionStartBlock(
        useBackend.getState(),
        row.robotId,
        upload,
      );
      if (afterLease) throw new Error(afterLease);
      const state = useBackend.getState();
      const robot = state.registry[row.robotId];
      const mode = state.snapshots[row.robotId]?.state?.mode;
      const waitFor = async (ok: () => boolean, what: string) => {
        for (let i = 0; i < 30; i++) {
          if (ok()) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error(what);
      };
      const live = () =>
        useBackend.getState().snapshots[row.robotId]?.state?.mode;
      if (!mode?.armed) {
        if (!supportsCommand(robot, CommandKind.ARM))
          throw new Error("Arm the robot with the RC transmitter first.");
        // manual-v2 arms only in web Manual / PX4 MANUAL. Do Manual -> ARM ->
        // Mission back to back so PX4 never sits armed in MANUAL without
        // input (its manual-control-loss failsafe), then wait for the fleet.
        if (webSelectableModes(robot)) {
          await issue(row.robotId, lease.leaseId, {
            case: "setOperatingMode",
            value: { mode: OperatingMode.MANUAL },
          });
          await waitFor(
            () => live()?.mode === "MANUAL",
            "PX4 did not enter MANUAL for arming.",
          );
        }
        await issue(row.robotId, lease.leaseId, { case: "arm", value: {} });
        await waitFor(() => !!live()?.armed, "The robot did not report armed.");
      }
      if (live()?.operatingMode !== OperatingMode.MISSION) {
        if (!supportsCommand(robot, CommandKind.SET_OPERATING_MODE))
          throw new Error(
            "Switch the RC to Mission first (the mode is selected with the RC switch).",
          );
        await issue(row.robotId, lease.leaseId, {
          case: "setOperatingMode",
          value: { mode: OperatingMode.MISSION },
        });
      }
      if (!upload) throw new Error("Upload the route first.");
      await waitFor(
        () =>
          live()?.operatingMode === OperatingMode.MISSION && !!live()?.armed,
        "The robot did not report Mission mode and armed.",
      );
      return { lease, upload };
    } catch (e) {
      await releaseFleetLease(row.robotId);
      throw e;
    }
  }

  async function startOne(
    row: Row,
    { lease, upload }: Awaited<ReturnType<typeof prepareOne>>,
  ): Promise<Result> {
    try {
      await issue(row.robotId, lease.leaseId, {
        case: "missionStart",
        value: {
          missionId: upload.missionId,
          version: upload.version,
          checksum: upload.checksum,
        },
      });
      participateFleetMission(row.robotId, {
        missionId: upload.missionId,
        version: upload.version,
        checksum: upload.checksum,
        name: row.missionName,
      });
      return {
        robotId: row.robotId,
        robotName: row.robotName,
        message: "Started",
        ok: true,
      };
    } catch (e) {
      await releaseFleetLease(row.robotId);
      const reason = e instanceof Error ? e.message : apiError(e);
      return {
        robotId: row.robotId,
        robotName: row.robotName,
        message: `${tr("Rejected")}: ${tr(reason)}`,
        ok: false,
      };
    }
  }

  async function startAll(only?: string[]) {
    setBusy(true);
    setError("");
    setResults([]);
    try {
      const started = await toast.promise(
        (async () => {
          // Confirmation may have stayed open while telemetry, access, or uploads
          // changed. Only this freshly loaded READY set is dispatched.
          const current = await load();
          const dispatch = current.filter(
            (row) =>
              row.readiness === "READY" &&
              (!only || only.includes(row.robotId)),
          );
          const prepared = await Promise.allSettled(dispatch.map(prepareOne));
          // No robot starts until every preparation attempt has settled.
          const started = await Promise.allSettled(
            prepared.map(async (result, index): Promise<Result> => {
              const row = dispatch[index];
              if (result.status === "fulfilled")
                return startOne(row, result.value);
              const reason =
                result.reason instanceof Error
                  ? result.reason.message
                  : apiError(result.reason);
              return {
                robotId: row.robotId,
                robotName: row.robotName,
                message: `${tr("Rejected")}: ${tr(reason)}`,
                ok: false,
              };
            }),
          );
          return started.map((result) => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
          });
        })(),
        {
          loading: "Starting ready fleet missions…",
          success: (results) => {
            const ok = results.filter((result) => result.ok).length;
            const failed = results.find((result) => !result.ok);
            return {
              title: `${tr("Started")} ${ok}/${results.length}`,
              detail: failed
                ? `${failed.robotName}: ${failed.message}`
                : tr("All ready missions started."),
            };
          },
          error: (e) => ({
            title: "Could not start fleet missions.",
            detail: e instanceof Error ? e.message : apiError(e),
          }),
        },
      );
      setResults(started);
      setConfirm(false);
      await load();
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  }

  async function stopAll() {
    setError("");
    const state = useBackend.getState();
    // STOP goes to every robot first and never waits on the later steps.
    const stops = await Promise.allSettled(
      stoppable.map((id) => sendStop([id])),
    );
    const stopped = await Promise.all(
      stoppable.map(async (robotId, i) => {
        const robotName = state.registry[robotId]?.displayName || robotId;
        const stop = stops[i];
        const problems: string[] = [];
        const why = (e: unknown) =>
          e instanceof Error ? e.message : apiError(e);
        if (stop.status === "rejected")
          problems.push(`${tr("Rejected")}: ${tr(why(stop.reason))}`);
        else dismissRuns([robotId]);
        if (state.registry[robotId]?.vehicleType === VehicleType.UAV)
          return {
            robotId,
            robotName,
            message: problems[0] ?? "Stop sent",
            ok: !problems.length,
          };
        // Ground robots: disarm, then MANUAL, each independently of the others (needs a lease).
        // Fleet lease, else the single-robot lease; only acquire one when neither exists.
        const had =
          fleetLease(robotId) ||
          useBackend.getState().lease?.robotId === robotId;
        try {
          if (!had) await retainFleetLease(robotId);
        } catch {
          /* reported by the steps below */
        }
        try {
          await teamIssue(robotId, { case: "disarm", value: {} });
        } catch (e) {
          problems.push(`${tr("not disarmed")}: ${tr(why(e))}`);
        }
        try {
          await teamIssue(robotId, {
            case: "setOperatingMode",
            value: { mode: OperatingMode.MANUAL },
          });
        } catch (e) {
          problems.push(`${tr("MANUAL failed")}: ${tr(why(e))}`);
        }
        if (!had) await releaseFleetLease(robotId);
        return {
          robotId,
          robotName,
          message: problems.length
            ? problems.join("; ")
            : "Stopped, disarmed, MANUAL",
          ok: !problems.length,
        };
      }),
    );
    setResults(stopped);
    const ok = stopped.filter((result) => result.ok).length;
    const failed = stopped.find((result) => !result.ok);
    const summary = {
      title: `${tr("Stopped")} ${ok}/${stopped.length}`,
      detail: failed
        ? `${failed.robotName}: ${failed.message}`
        : tr("STOP sent to every running robot."),
    };
    if (failed) toast.error(summary);
    else toast.success(summary);
  }

  // Group commands for the checked rows. A lease is taken for the call only if none is held.
  const checkedIds = liveRows
    .filter((row) => !unchecked[row.robotId])
    .map((row) => row.robotId);
  async function withLease(id: string, fn: () => Promise<void>) {
    const st = useBackend.getState();
    const had =
      !!fleetLease(id) ||
      (st.lease?.robotId === id &&
        st.lease.operatorId === st.principal?.subject);
    if (!had) await retainFleetLease(id);
    try {
      await fn();
    } finally {
      if (!had) await releaseFleetLease(id);
    }
  }
  async function groupDo(
    label: string,
    ids: string[],
    command: (id: string) => Promise<void>,
  ) {
    setError("");
    const done = await Promise.allSettled(
      ids.map((id) => withLease(id, () => command(id))),
    );
    const failed = done.findIndex((r) => r.status === "rejected");
    const summary = {
      title: `${tr(label)} ${done.length - done.filter((r) => r.status === "rejected").length}/${done.length}`,
      detail:
        failed < 0
          ? ""
          : `${rowName(ids[failed])}: ${String((done[failed] as PromiseRejectedResult).reason?.message ?? (done[failed] as PromiseRejectedResult).reason)}`,
    };
    if (failed < 0) toast.success(summary);
    else toast.error(summary);
  }
  const rowName = (id: string) =>
    liveRows.find((row) => row.robotId === id)?.robotName ?? id;
  const resumeChecked = async () => {
    const readyIds = checkedIds.filter((id) =>
      ready.some((row) => row.robotId === id),
    );
    const held = checkedIds.filter((id) => !readyIds.includes(id));
    if (held.length)
      await groupDo("Resumed", held, (id) =>
        teamIssue(id, {
          case: "setOperatingMode",
          value: { mode: OperatingMode.MISSION },
        }),
      );
    if (readyIds.length) await startAll(readyIds);
  };
  // Dock group Start/Resume: the same pre-start checklist for the checked robots, then hold to go.
  const [dockAction, setDockAction] = useState<"start" | "resume" | null>(null);
  const checkedReady = checkedIds.filter((id) =>
    ready.some((row) => row.robotId === id),
  );
  const dockIds = dockAction === "resume" ? checkedIds : checkedReady;
  const dockCheck = useStartChecklist(dockIds, {
    needsMission: dockAction === "start",
    uploads: Object.fromEntries(ready.map((r) => [r.robotId, r.upload])),
  });
  const openDock = (a: "start" | "resume") => {
    dockCheck.setManual([false, false]);
    setDockAction(a);
  };
  const dockPanel = (
    <section className="fleet-dock" aria-label={tr("Fleet missions")}>
      {dockAction && (
        <Modal
          title={tr(dockAction === "start" ? "Start" : "Resume")}
          onClose={() => setDockAction(null)}
        >
          <StartChecklist ids={dockIds} check={dockCheck} />
          <div className="robot-form-actions">
            <button className="button" onClick={() => setDockAction(null)}>
              {tr("Cancel")}
            </button>
            <HoldButton
              disabled={busy || !dockCheck.ready}
              onConfirm={() => {
                setDockAction(null);
                void (dockAction === "start"
                  ? startAll(dockIds)
                  : resumeChecked());
              }}
            >
              <Play size={13} />{" "}
              {tr(dockAction === "start" ? "Start" : "Resume")}
            </HoldButton>
          </div>
        </Modal>
      )}
      <div className="fleet-dock-actions">
        <strong>{tr("Fleet missions")}</strong>
        <span className="muted">
          {checkedIds.length} / {liveRows.length} {tr("selected")}
        </span>
        <button
          className="button primary"
          disabled={busy || !checkedReady.length}
          onClick={() => openDock("start")}
        >
          <Play size={13} /> {tr("Start")}
        </button>
        <button
          className="button"
          disabled={!checkedIds.length}
          onClick={() =>
            void groupDo("Paused", checkedIds, (id) =>
              teamIssue(id, { case: "hold", value: {} }),
            )
          }
        >
          <Pause size={13} /> {tr("Pause")}
        </button>
        <button
          className="button"
          disabled={busy || !checkedIds.length}
          onClick={() => openDock("resume")}
        >
          <Play size={13} /> {tr("Resume")}
        </button>
        <HoldButton
          className="button"
          disabled={!checkedIds.length}
          title={tr("Press and hold to return home")}
          onConfirm={() =>
            void groupDo("Return", checkedIds, (id) =>
              teamIssue(id, { case: "returnHome", value: {} }),
            )
          }
        >
          <House size={13} /> {tr("Return")}
        </HoldButton>
        <button
          className="button danger fleet-stop-all"
          disabled={!checkedIds.length}
          onClick={() =>
            void sendStop(checkedIds).then(
              () => toast.success(`${tr("STOP sent")} (${checkedIds.length})`),
              (e) =>
                toast.error({
                  title: tr("STOP failed"),
                  detail: e instanceof Error ? e.message : String(e),
                }),
            )
          }
        >
          <Square size={13} /> {tr("Stop")}
        </button>
      </div>
      <div className="fleet-dock-rows">
        {liveRows.map((row) => {
          const mission = snapshots[row.robotId]?.state?.mission;
          const total = mission?.totalItems ?? 0;
          const current = Math.min(mission?.currentIndex ?? 0, total);
          const state =
            mission?.state === MissionRunState.PAUSED
              ? "PAUSED"
              : row.readiness;
          return (
            <label
              className="fleet-dock-row"
              key={row.robotId}
              title={row.reason ? tr(row.reason) : row.robotId}
              style={
                {
                  "--marker": colors.find((r) => r.id === row.robotId)?.color,
                } as React.CSSProperties
              }
            >
              <input
                type="checkbox"
                aria-label={`${tr("Select")} ${row.robotName}`}
                checked={!unchecked[row.robotId]}
                onChange={(e) =>
                  setUnchecked((o) => ({
                    ...o,
                    [row.robotId]: !e.target.checked,
                  }))
                }
              />
              <i className="fleet-dock-dot" />
              <strong>{row.robotName}</strong>
              <DockHolder robotId={row.robotId} />
              <span className="fleet-dock-mission">
                {row.upload ? row.missionName : tr("No uploaded mission")}
              </span>
              <span className="fleet-dock-progress">
                <span
                  style={{ width: `${total ? (100 * current) / total : 0}%` }}
                />
              </span>
              <span className="fleet-dock-count">
                {total ? `${current}/${total}` : "—"}
              </span>
              <Badge tone={tone(row.readiness)}>{tr(state)}</Badge>
            </label>
          );
        })}
        {!liveRows.length && (
          <p className="small muted">{tr("No drivable robots")}</p>
        )}
      </div>
      {error && <p className="form-error">{error}</p>}
    </section>
  );
  if (dock) return dockPanel;

  const panel = (
    <section className="fleet-missions" aria-label={tr("Fleet missions")}>
      <div className="panel-title">
        <h3>{tr("Fleet missions")}</h3>
        <button
          className="icon-button"
          aria-label={tr("Refresh fleet missions")}
          disabled={busy}
          onClick={() => void load()}
        >
          <RefreshCw size={13} />
        </button>
      </div>
      <div className="fleet-mission-list">
        {liveRows.map((row) => (
          <div
            className={`fleet-mission-row readiness-${row.readiness.toLowerCase().replace(" ", "-")}`}
            key={row.robotId}
          >
            <div>
              <strong>{row.robotName}</strong>
              <span className="small muted">
                {row.upload
                  ? `${row.missionName} · v${row.upload.version}`
                  : tr("No uploaded mission")}
              </span>
              {row.reason && (
                <span className="fleet-mission-reason">
                  <b>{tr("Why blocked")}</b>
                  {tr(row.reason)}
                </span>
              )}
            </div>
            <Badge tone={tone(row.readiness)}>{tr(row.readiness)}</Badge>
          </div>
        ))}
        {!liveRows.length && (
          <p className="small muted">{tr("No drivable robots")}</p>
        )}
      </div>
      <div className="fleet-mission-actions">
        <button
          className="button primary"
          disabled={busy || startable.length === 0}
          onClick={() => {
            check.setManual([false, false]);
            setConfirm(true);
          }}
        >
          <Play size={13} />
          {tr("Start all ready")} ({startable.length})
        </button>
        <button
          className="button danger fleet-stop-all"
          disabled={stoppable.length === 0}
          onClick={() => void stopAll()}
        >
          <Square size={13} />
          {tr("Stop all")}
        </button>
      </div>
      {running.length > 0 && (
        <button
          className="link-button"
          disabled={busy}
          onClick={() => void endFleetMissionSession()}
        >
          {tr("End fleet session")}
        </button>
      )}
      {results.map((result) => (
        <div className="detail-row" key={`${result.robotId}-${result.message}`}>
          <span>{result.robotName}</span>
          <Badge tone={result.ok ? "green" : "amber"}>
            {tr(result.message)}
          </Badge>
        </div>
      ))}
      {error && <p className="form-error">{error}</p>}
      {confirm && (
        <Modal
          title={tr("Start all ready missions")}
          onClose={() => setConfirm(false)}
        >
          <p className="small">
            {tr("Confirm the missions to start in parallel.")}
          </p>
          <div className="fleet-confirm-summary">
            <Badge tone="green">
              {startable.length} {tr("ready")}
            </Badge>
            <span>{tr("Only the missions listed below will start.")}</span>
          </div>
          {startable.map((row) => (
            <div className="fleet-confirm-row" key={row.robotId}>
              <Badge tone="green">{tr("READY")}</Badge>
              <div>
                <strong>{row.robotName}</strong>
                <span>
                  {row.missionName} · v{row.upload?.version}
                </span>
              </div>
            </div>
          ))}
          <StartChecklist ids={ready.map((row) => row.robotId)} check={check} />
          <div className="robot-form-actions">
            <button className="button" onClick={() => setConfirm(false)}>
              {tr("Cancel")}
            </button>
            <HoldButton
              disabled={
                busy || !check.manual.every(Boolean) || !startable.length
              }
              onConfirm={() =>
                void startAll(startable.map((row) => row.robotId))
              }
            >
              {tr("Start all ready")}
            </HoldButton>
          </div>
        </Modal>
      )}
    </section>
  );

  if (!compact) return panel;
  return (
    <>
      <button
        className="button fleet-missions-compact"
        onClick={() => setCompactOpen(true)}
      >
        <Play size={12} /> {tr("Fleet missions")} · {ready.length} {tr("ready")}
      </button>
      {compactOpen && (
        <Modal
          title={tr("Fleet missions")}
          onClose={() => setCompactOpen(false)}
        >
          {panel}
        </Modal>
      )}
    </>
  );
}

function DockHolder({ robotId }: { robotId: string }) {
  const name = useBackend((s) => s.registry[robotId]?.displayName) || robotId;
  return (
    <HolderChip holder={useHolder(robotId)} robotId={robotId} name={name} />
  );
}
