"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Play, RefreshCw, Square } from "lucide-react";
import type { MissionUpload } from "@/gen/orgcs/api/v1/mission_service_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { apiError } from "@/lib/backend/api";
import {
  endFleetMissionSession,
  participateFleetMission,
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

export function FleetMissions({ compact = false }: { compact?: boolean }) {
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
  // Stop all covers every running mission, however it was started.
  const running = [
    ...new Set([
      ...Object.keys(participants),
      ...liveRows
        .filter((row) => row.readiness === "RUNNING")
        .map((row) => row.robotId),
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

  async function startAll() {
    setBusy(true);
    setError("");
    setResults([]);
    try {
      const started = await toast.promise(
        (async () => {
          // Confirmation may have stayed open while telemetry, access, or uploads
          // changed. Only this freshly loaded READY set is dispatched.
          const current = await load();
          const dispatch = current.filter((row) => row.readiness === "READY");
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
    const stopped = await Promise.all(
      running.map(async (robotId) => {
        const robotName = state.registry[robotId]?.displayName || robotId;
        try {
          await issue(robotId, "", { case: "stopMotion", value: {} });
          return { robotId, robotName, message: "Stop sent", ok: true };
        } catch (e) {
          const reason = e instanceof Error ? e.message : apiError(e);
          return {
            robotId,
            robotName,
            message: `${tr("Rejected")}: ${tr(reason)}`,
            ok: false,
          };
        }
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
          disabled={busy || ready.length === 0}
          onClick={() => setConfirm(true)}
        >
          <Play size={13} />
          {tr("Start all ready")} ({ready.length})
        </button>
        <button
          className="button danger fleet-stop-all"
          disabled={running.length === 0}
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
              {ready.length} {tr("ready")}
            </Badge>
            <span>{tr("Only the missions listed below will start.")}</span>
          </div>
          {ready.map((row) => (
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
          <div className="robot-form-actions">
            <button className="button" onClick={() => setConfirm(false)}>
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy}
              onClick={() => void startAll()}
            >
              {tr("Start all ready")}
            </button>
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
