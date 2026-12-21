import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import type { MissionUpload } from "@/gen/orgcs/api/v1/mission_service_pb";
import { UploadStatus } from "@/gen/orgcs/api/v1/mission_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import { OperatingMode, RcLinkState } from "@/gen/orgcs/urp/v1/state_pb";
import { webSelectableModes } from "@/lib/manual-authority";
import { commandAllowedInMode, supportsCommand } from "../robot-contract";
import { canDriveRobot, type BackendState } from "./store";

export type FleetMissionReadiness =
  "READY" | "RUNNING" | "COMPLETED" | "NO MISSION" | "BLOCKED";

export function newestUpload(uploads: MissionUpload[]) {
  return uploads[0];
}

/**
 * Shared UI gate for single and fleet starts. It mirrors the current start
 * sequence: a lease, Mission mode and arming may be acquired/performed by the
 * UI; every condition that cannot safely be repaired is a hard block.
 */
export function missionStartBlock(
  state: BackendState,
  robotId: string,
  upload?: MissionUpload,
) {
  const robot = state.registry[robotId];
  const snapshot = state.snapshots[robotId];
  const mode = snapshot?.state?.mode;
  const principal = state.principal;
  const activeLease = snapshot?.state?.control;
  const elapsed = performance.now() - (state.arrivals[robotId] ?? 0);
  const effectiveAge = Number(snapshot?.ageMs ?? 0n) + elapsed;
  if (!upload || upload.status !== UploadStatus.ACKNOWLEDGED)
    return "Upload the route first.";
  if (!upload.checksum || !upload.missionId || !upload.version)
    return "The uploaded mission version is not verified.";
  if (
    !principal?.permissions.includes("control.command") ||
    !robot ||
    !canDriveRobot(robot, principal)
  )
    return "View only: you cannot drive this robot.";
  if (!supportsCommand(robot, CommandKind.MISSION_START))
    return "This robot cannot run missions.";
  if (
    !state.connected.fleet ||
    !state.connected.control ||
    !state.connected.telemetry
  )
    return "Backend control or telemetry is not connected.";
  if (!robot.enabled || robot.connectivity !== 2)
    return "The robot is offline or quarantined.";
  if (
    snapshot?.freshness !== Freshness.FRESH ||
    !Number.isFinite(effectiveAge) ||
    effectiveAge < 0 ||
    effectiveAge >= 2000
  )
    return "Wait for fresh robot telemetry.";
  if (mode?.rc?.present && (mode.rc.stale || !mode.rc.linkStateFresh))
    return "Wait for a fresh RC link state.";
  // Field 2026-12-14: indoors (outdoor GPS profile) PX4 had no position, the
  // mission stood still and the mode change fell into a LAND failsafe.
  if (!snapshot?.state?.positionValid)
    return "No valid position (no GPS fix): the robot cannot drive a waypoint mission. Wait for GPS outdoors.";
  if (
    activeLease?.activeLeaseId &&
    activeLease.leaseOperatorId !== principal.subject
  )
    return "Another operator holds control.";
  // On web-selected-mode robots Manual is the web's own mode (needed to arm);
  // Start switches it to Mission. Only an RC that holds control blocks.
  if (
    mode?.operatingMode === OperatingMode.MANUAL &&
    (!webSelectableModes(robot) || mode.rc?.linkState === RcLinkState.ON)
  )
    return "RC manual mode is active: switch the RC back to auto first.";
  if (
    mode?.operatingMode !== OperatingMode.MISSION &&
    !supportsCommand(robot, CommandKind.SET_OPERATING_MODE)
  )
    return "Switch the RC to Mission first (the mode is selected with the RC switch).";
  if (!mode?.armed && !supportsCommand(robot, CommandKind.ARM))
    return "Arm the robot with the RC transmitter first.";
  // manual-v2 firmware arms only in PX4 MANUAL: the operator arms each robot
  // (Manual mode, then ARM); Start never arms a robot from another mode.
  // Start arms web-selected-mode robots itself (Manual -> ARM -> Mission -> Start).
  if (
    !mode?.armed &&
    !webSelectableModes(robot) &&
    !commandAllowedInMode(robot, CommandKind.ARM, mode?.mode ?? "")
  )
    return "Arm this robot first: select Manual, press ARM, then Start.";
  return "";
}

export function classifyFleetMission(
  state: BackendState,
  robotId: string,
  upload?: MissionUpload,
): { readiness: FleetMissionReadiness; reason: string } {
  if (!upload) return { readiness: "NO MISSION", reason: "" };
  const participant = state.fleetMissions[robotId];
  if (
    participant?.missionId === upload.missionId &&
    participant.version === upload.version
  )
    return { readiness: "RUNNING", reason: "" };
  const progress = state.snapshots[robotId]?.state?.mission;
  const same =
    progress?.missionId === upload.missionId &&
    progress.version === upload.version;
  const liveRunning =
    same &&
    [MissionRunState.ACTIVE, MissionRunState.PAUSED].includes(progress.state);
  // The robot's live report wins over a stored ACTIVE upload: a run whose
  // completion was never reported (e.g. link lost) must not look RUNNING forever.
  const reported = !!state.snapshots[robotId]?.state;
  if (liveRunning || (upload.status === UploadStatus.ACTIVE && !reported))
    return { readiness: "RUNNING", reason: "" };
  if (
    upload.status === UploadStatus.COMPLETED ||
    upload.status === UploadStatus.ACTIVE ||
    (same && progress.state === MissionRunState.COMPLETED)
  )
    return { readiness: "COMPLETED", reason: "" };
  if (
    same &&
    [MissionRunState.ABORTED, MissionRunState.FAILED].includes(progress.state)
  )
    return {
      readiness: "BLOCKED",
      reason: "This uploaded mission has already ended.",
    };
  if (upload.status !== UploadStatus.ACKNOWLEDGED)
    return {
      readiness: "BLOCKED",
      reason: upload.reason || `Upload is ${UploadStatus[upload.status]}.`,
    };
  const reason = missionStartBlock(state, robotId, upload);
  return reason
    ? { readiness: "BLOCKED", reason }
    : { readiness: "READY", reason: "" };
}
