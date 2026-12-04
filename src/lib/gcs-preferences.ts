import type { RobotConfiguration } from "@/gen/orgcs/api/v1/configuration_pb";
import type { Robot } from "@/gen/orgcs/api/v1/fleet_service_pb";
import {
  commandCapability,
  supportsMissions,
  capabilityProblems,
} from "./robot-contract";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";

/** Stored preferences never create robot capabilities or bypass command safety. */
export function gcsPreferences(
  robot?: Robot,
  configuration?: RobotConfiguration,
) {
  const modules =
    configuration?.robotId === robot?.robotId &&
    configuration?.modules?.schemaVersion === 1
      ? configuration.modules
      : undefined;
  const valid = !!robot && capabilityProblems(robot.capabilities).length === 0;
  const t =
    valid && robot.capabilities?.telemetry.length
      ? modules?.telemetry
      : undefined;
  const rate =
    t && Number.isFinite(t.maxRateHz) && t.maxRateHz > 0 && t.maxRateHz <= 50
      ? t.maxRateHz
      : 10;
  const minutes =
    t &&
    Number.isInteger(t.historyWindowMinutes) &&
    t.historyWindowMinutes >= 1 &&
    t.historyWindowMinutes <= 1440
      ? t.historyWindowMinutes
      : 15;
  const velocity = commandCapability(robot, CommandKind.VELOCITY_SETPOINT)
    ?.limits?.maxLinearXMps;
  const maximum = Math.min(
    ({ 1: 3, 2: 5, 3: 15 } as Record<number, number>)[
      robot?.vehicleType ?? 0
    ] ?? 0,
    velocity && velocity > 0 ? velocity : Infinity,
  );
  const m = supportsMissions(robot) ? modules?.mission : undefined;
  const mission =
    m &&
    Number.isFinite(m.defaultSpeedMps) &&
    m.defaultSpeedMps > 0 &&
    m.defaultSpeedMps <= maximum &&
    Number.isFinite(m.acceptanceRadiusM) &&
    m.acceptanceRadiusM > 0 &&
    m.acceptanceRadiusM <= 100
      ? { speedMps: m.defaultSpeedMps, acceptanceRadiusM: m.acceptanceRadiusM }
      : {
          speedMps: Math.min(1.2, maximum > 0 ? maximum : 1.2),
          acceptanceRadiusM: 2,
        };
  const camera =
    valid &&
    robot.capabilities?.cameras.some(
      (c) => c.cameraId === modules?.camera?.preferredCameraId,
    )
      ? modules?.camera
      : undefined;
  return {
    rate,
    minutes,
    mission,
    preferredCameraId: camera?.preferredCameraId ?? "",
    showOverlay: camera?.showOverlay ?? true,
  };
}
