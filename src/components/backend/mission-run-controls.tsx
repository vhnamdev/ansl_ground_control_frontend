"use client";

import { useState } from "react";
import { commandCapability, supportsCommand } from "@/lib/robot-contract";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { canDriveRobot, newRequestId, useBackend } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { useI18n } from "@/lib/i18n";
import { Badge, Modal } from "../ui";
import { ConnectError } from "@connectrpc/connect";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { toast } from "@/lib/toast";

type Action = "missionPause" | "missionResume" | "missionAbort";
const actions: {
  action: Action;
  kind: CommandKind;
  label: string;
  states: MissionRunState[];
}[] = [
  {
    action: "missionPause",
    kind: CommandKind.MISSION_PAUSE,
    label: "Pause mission",
    states: [MissionRunState.ACTIVE],
  },
  {
    action: "missionResume",
    kind: CommandKind.MISSION_RESUME,
    label: "Resume mission",
    states: [MissionRunState.PAUSED],
  },
  {
    action: "missionAbort",
    kind: CommandKind.MISSION_ABORT,
    label: "Abort mission",
    states: [MissionRunState.ACTIVE, MissionRunState.PAUSED],
  },
];

// Resolve authority again when confirming; a dialog may outlive its lease/snapshot.
function allowed(robotId: string, action: Action) {
  const s = useBackend.getState();
  const robot = s.registry[robotId],
    snapshot = s.snapshots[robotId];
  const command = actions.find((candidate) => candidate.action === action);
  const capability = command
    ? commandCapability(robot, command.kind)
    : undefined;
  return (
    !!s.api &&
    !!robot &&
    !!command &&
    canDriveRobot(robot, s.principal) &&
    !!s.principal?.permissions.includes("control.command") &&
    s.lease?.robotId === robotId &&
    s.lease.operatorId === s.principal.subject &&
    robot.enabled &&
    robot.connectivity === 2 &&
    !!s.connected.fleet &&
    !!s.connected.control &&
    !!s.connected.telemetry &&
    snapshot?.freshness === Freshness.FRESH &&
    Number(snapshot.ageMs) + performance.now() - (s.arrivals[robotId] ?? 0) <
      2000 &&
    !!snapshot.state?.mission?.missionId &&
    command.states.includes(snapshot.state.mission.state) &&
    snapshot.state.mode?.operatingMode !== OperatingMode.MANUAL &&
    !!capability &&
    (capability.allowedModes.length === 0 ||
      capability.allowedModes.includes(snapshot.state.mode?.mode ?? ""))
  );
}

export function MissionRunControls({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const raw = useBackend((s) => s.registry[robotId]);
  const principal = useBackend((s) => s.principal);
  const lease = useBackend((s) => s.lease);
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const connected = useBackend((s) => s.connected);
  const [pending, setPending] = useState<{
    action: Action;
    missionId: string;
    version: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mode = snapshot?.state?.mission?.state ?? MissionRunState.UNSPECIFIED;
  const choices = actions.filter(
    (a) => a.states.includes(mode) && supportsCommand(raw, a.kind),
  );
  if (
    !raw ||
    !canDriveRobot(raw, principal) ||
    !principal?.permissions.includes("control.command") ||
    !choices.length
  )
    return null;
  const ready =
    snapshot?.state?.mode?.operatingMode !== OperatingMode.MANUAL &&
    lease?.robotId === robotId &&
    lease.operatorId === principal.subject &&
    snapshot?.freshness === Freshness.FRESH &&
    connected.control &&
    connected.telemetry &&
    connected.fleet &&
    raw.enabled &&
    raw.connectivity === 2;
  const selected = actions.find((a) => a.action === pending?.action);
  return (
    <section className="mission-run-controls">
      <div className="control-buttons">
        {choices.map((a) => (
          <button
            key={a.action}
            className="button"
            disabled={busy || !ready}
            onClick={() => {
              setError("");
              setPending({
                action: a.action,
                missionId: snapshot?.state?.mission?.missionId ?? "",
                version: snapshot?.state?.mission?.version ?? 0,
              });
            }}
          >
            {tr(a.label)}
          </button>
        ))}
      </div>
      {!ready && (
        <p className="small muted">
          {tr(
            "Acquire control and wait for fresh telemetry before controlling the mission.",
          )}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {selected && (
        <Modal title={tr(selected.label)} onClose={() => setPending(null)}>
          <p>{tr("Confirm this mission command?")}</p>
          <button className="button" onClick={() => setPending(null)}>
            {tr("Cancel")}
          </button>
          <button
            className="button primary"
            disabled={
              busy ||
              !ready ||
              !choices.some((a) => a.action === selected.action)
            }
            onClick={async () => {
              if (
                !allowed(robotId, selected.action) ||
                pending?.missionId !==
                  useBackend.getState().snapshots[robotId]?.state?.mission
                    ?.missionId ||
                pending?.version !==
                  useBackend.getState().snapshots[robotId]?.state?.mission
                    ?.version
              ) {
                setError(
                  tr(
                    "Control authority or robot state changed. Check the lease and telemetry.",
                  ),
                );
                setPending(null);
                return;
              }
              const s = useBackend.getState();
              setBusy(true);
              try {
                const { command } = await s.api!.control.issueCommand({
                  robotId,
                  leaseId: s.lease!.leaseId,
                  requestId: newRequestId(),
                  confirmed: true,
                  command: { case: selected.action, value: {} },
                });
                if (command)
                  useBackend.setState((current) => ({
                    commands: [
                      command,
                      ...current.commands.filter(
                        (c) => c.commandId !== command.commandId,
                      ),
                    ].slice(0, 50),
                  }));
                if (
                  command &&
                  command.status !== CommandStatus.APPLIED &&
                  command.status !== CommandStatus.ACCEPTED
                )
                  throw new Error(
                    command.message || CommandStatus[command.status],
                  );
                // Show the returned acknowledgement; mission state changes only through telemetry.
                toast.success(
                  `${raw.displayName || robotId} · ${tr(`${selected.label} command accepted`)}`,
                );
                setPending(null);
              } catch (e) {
                const message =
                  e instanceof ConnectError
                    ? apiError(e)
                    : (e as Error).message;
                setError(message);
                toast.error({
                  title: `${raw.displayName || robotId} · ${tr(`${selected.label} command rejected`)}`,
                  detail: message,
                });
                setPending(null);
              } finally {
                setBusy(false);
              }
            }}
          >
            {tr("Confirm")}
          </button>
        </Modal>
      )}
      <Badge tone="muted">{tr("Robot-reported mission state")}</Badge>
    </section>
  );
}
