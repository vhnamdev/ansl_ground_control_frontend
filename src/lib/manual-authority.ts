import type { Robot } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { OperatingModePolicy } from "@/gen/orgcs/urp/v1/identity_pb";
import {
  OperatingMode,
  RcLinkState,
  type RobotState,
} from "@/gen/orgcs/urp/v1/state_pb";

export function webSelectableModes(robot?: Robot) {
  return (
    robot?.capabilities?.operatingModePolicy ===
    OperatingModePolicy.WEB_RC_EXCLUSIVE
  );
}

export function manualAuthorityReason(
  robot: Robot | undefined,
  state: RobotState | undefined,
  elapsedMs = 0,
): string {
  if (!webSelectableModes(robot))
    return "Robot firmware does not declare independent Manual control.";
  if (state?.mode?.operatingMode !== OperatingMode.MANUAL)
    return "Select Manual mode to use keyboard/gamepad control.";
  const rc = state.mode.rc;
  if (
    !rc?.linkStateFresh ||
    elapsedMs < 0 ||
    rc.linkStateAgeMs + elapsedMs >= 1000
  )
    return "RC on/off status is unknown or stale. Keyboard control is disabled.";
  if (rc.linkState !== RcLinkState.OFF)
    return "RC is on. Keyboard/gamepad control is disabled.";
  return "";
}
