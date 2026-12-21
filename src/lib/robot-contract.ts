// Robot declarations describe support; permissions, leases and live safety
// conditions are separate requirements. No support is inferred from UGV/USV/UAV.
import type { Robot } from "@/gen/orgcs/api/v1/fleet_service_pb";
import {
  CommandKind,
  MissionItemKind,
  type CapabilitySet,
} from "@/gen/orgcs/urp/v1/identity_pb";
import { Frame } from "@/gen/orgcs/urp/v1/common_pb";

const duplicate = (values: (string | number)[]) =>
  new Set(values).size !== values.length;
const validName = (name: string) => name.length > 0 && name.trim() === name;

/** Mirrors server announcement validation; positive unknown enums are retained. */
export function capabilityProblems(c?: CapabilitySet): string[] {
  if (!c) return ["Capabilities not announced"];
  const issues: string[] = [];
  if (duplicate(c.modes) || c.modes.some((m) => !validName(m)))
    issues.push("Invalid mode declaration");
  if (duplicate(c.controls.map((x) => x.kind)))
    issues.push("Duplicate command declaration");
  for (const control of c.controls) {
    if (
      control.kind <= 0 ||
      duplicate(control.allowedModes) ||
      control.allowedModes.some((m) => !c.modes.includes(m))
    )
      issues.push("Invalid command declaration");
    if (
      control.limits &&
      Object.values(control.limits).some(
        (v) => typeof v === "number" && !Number.isFinite(v),
      )
    )
      issues.push("Invalid velocity limits");
    if (control.kind === CommandKind.VELOCITY_SETPOINT) {
      const l = control.limits;
      const limits = l
        ? [
            l.maxLinearXMps,
            l.maxLinearYMps,
            l.maxLinearZMps,
            l.maxAngularZRadps,
          ]
        : [];
      if (
        ![Frame.ENU, Frame.NED, Frame.BODY_FLU, Frame.BODY_FRD].includes(
          control.frame,
        ) ||
        !l ||
        limits.some((v) => !Number.isFinite(v) || v < 0) ||
        (l?.minTurnRadiusM ?? 0) < 0 ||
        (!!l &&
          (l.forwardOnly || l.minTurnRadiusM > 0) &&
          ![Frame.BODY_FLU, Frame.BODY_FRD].includes(control.frame)) ||
        (!!l &&
          l.minTurnRadiusM > 0 &&
          (l.maxLinearYMps !== 0 || l.maxLinearZMps !== 0)) ||
        !limits.some((v) => v > 0) ||
        control.setpointTimeoutMs <= 0
      )
        issues.push("Invalid velocity declaration");
    }
  }
  if (
    duplicate(c.telemetry.map((x) => x.kind)) ||
    c.telemetry.some(
      (x) =>
        x.kind <= 0 || !Number.isFinite(x.nominalRateHz) || x.nominalRateHz < 0,
    )
  )
    issues.push("Invalid telemetry declaration");
  if (
    duplicate(c.sensors.map((x) => x.sensorId)) ||
    c.sensors.some(
      (x) =>
        !validName(x.sensorId) ||
        x.kind <= 0 ||
        !Number.isFinite(x.nominalRateHz) ||
        x.nominalRateHz < 0,
    )
  )
    issues.push("Invalid sensor declaration");
  if (
    duplicate(c.cameras.map((x) => x.cameraId)) ||
    c.cameras.some((x) => !validName(x.cameraId))
  )
    issues.push("Invalid camera declaration");
  const m = c.missions;
  if (
    m &&
    ((m.supported && !m.itemKinds.length) ||
      duplicate(m.itemKinds) ||
      m.itemKinds.some((k) => k <= 0))
  )
    issues.push("Invalid mission declaration");
  return [...new Set(issues)];
}

export function commandCapability(robot: Robot | undefined, kind: CommandKind) {
  if (
    kind === CommandKind.UNSPECIFIED ||
    !CommandKind[kind] ||
    capabilityProblems(robot?.capabilities).length
  )
    return undefined;
  return robot?.capabilities?.controls.find((c) => c.kind === kind);
}
export function supportsCommand(robot: Robot | undefined, kind: CommandKind) {
  return !!commandCapability(robot, kind);
}
export function supportsMissions(robot?: Robot) {
  return (
    !capabilityProblems(robot?.capabilities).length &&
    !!robot?.capabilities?.missions?.supported &&
    robot.capabilities.missions.itemKinds.some(
      (k) => k > 0 && !!MissionItemKind[k],
    )
  );
}
export function commandAllowedInMode(
  robot: Robot | undefined,
  kind: CommandKind,
  mode: string,
) {
  const c = commandCapability(robot, kind);
  return !!c && (!c.allowedModes.length || c.allowedModes.includes(mode));
}

/** Known API command cases only; a future enum never enables an old UI action. */
export const commandKinds: Readonly<Record<string, CommandKind>> = {
  hold: CommandKind.HOLD,
  stopMotion: CommandKind.STOP_MOTION,
  setMode: CommandKind.SET_MODE,
  arm: CommandKind.ARM,
  disarm: CommandKind.DISARM,
  missionStart: CommandKind.MISSION_START,
  missionPause: CommandKind.MISSION_PAUSE,
  missionResume: CommandKind.MISSION_RESUME,
  missionAbort: CommandKind.MISSION_ABORT,
  returnHome: CommandKind.RETURN_HOME,
  takeoff: CommandKind.TAKEOFF,
  land: CommandKind.LAND,
  setOperatingMode: CommandKind.SET_OPERATING_MODE,
  setParameter: CommandKind.SET_PARAMETER,
  compassCalibration: CommandKind.COMPASS_CALIBRATION,
  setFrameAlignment: CommandKind.SET_FRAME_ALIGNMENT,
  resetLocalMap: CommandKind.RESET_LOCAL_MAP,
  navTask: CommandKind.NAV_TASK,
};

export function missionItemKinds(robot?: Robot) {
  return supportsMissions(robot)
    ? robot!.capabilities!.missions!.itemKinds.filter(
        (k) => k > 0 && !!MissionItemKind[k],
      )
    : [];
}
