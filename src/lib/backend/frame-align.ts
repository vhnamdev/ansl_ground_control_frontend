// Shared SLAM frame from a map merge (or clear it), so Swarm can run indoors. Disarmed robots only:
// PX4 position jumps to the new frame. Restored from the removed merged-map panel (alignFrames).
import { Code, ConnectError } from "@connectrpc/connect";
import type { MergeLocalMapsResponse } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { CommandStatus } from "@/gen/orgcs/api/v1/control_service_pb";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { supportsCommand } from "@/lib/robot-contract";
import { canDriveRobot, newRequestId, useBackend } from "./store";
import {
  fleetLease,
  releaseFleetLease,
  retainFleetLease,
} from "./fleet-mission-session";

/** Why the frames cannot be changed now, or "" when they can. */
export function frameBlock(ids: string[]): string {
  const s = useBackend.getState();
  if (!s.api) return "Backend is not connected.";
  if (ids.length !== 2 || ids[0] === ids[1]) return "Pick two robots first.";
  const canCommand =
    s.mode === "mock" || !!s.principal?.permissions.includes("control.command");
  for (const id of ids) {
    const raw = s.registry[id];
    if (!supportsCommand(raw, CommandKind.SET_FRAME_ALIGNMENT))
      return "Both robots must support frame alignment.";
    if (!raw || !canDriveRobot(raw, s.principal) || !canCommand)
      return "You need permission to control both robots.";
    if (s.snapshots[id]?.state?.mode?.armed) return "Disarm both robots first.";
  }
  return "";
}

/** Why this merge cannot become the shared frame, or "". */
export function mergeAlignBlock(
  res: MergeLocalMapsResponse,
  ids: string[],
): string {
  if (!res.accepted) return "The maps do not agree enough to share a frame.";
  if (
    !ids.every((id) =>
      res.robots.some(
        (r) => r.robotId === id && r.slamSession > 0 && r.transform,
      ),
    )
  )
    return "Both robots need SLAM sessions and transforms. Merge again.";
  return frameBlock(ids);
}

/** Align every robot of the merge to robot_ids[0]'s frame, or clear the alignment (`res` undefined). */
export async function alignFrames(ids: string[], res?: MergeLocalMapsResponse) {
  const block = res ? mergeAlignBlock(res, ids) : frameBlock(ids);
  if (block) throw new Error(block);
  const api = useBackend.getState().api!;
  const acquired: { robotId: string; leaseId: string }[] = [];
  const leaseFor = (id: string) => {
    const s = useBackend.getState();
    return (
      fleetLease(id) ??
      (s.lease?.robotId === id && s.lease.operatorId === s.principal?.subject
        ? s.lease
        : undefined)
    );
  };
  try {
    for (const robotId of ids)
      if (!leaseFor(robotId)) {
        const lease = await retainFleetLease(robotId);
        acquired.push({ robotId, leaseId: lease.leaseId });
      }
    for (const robotId of ids) {
      const block2 = frameBlock(ids);
      if (block2) throw new Error(block2);
      const lease = leaseFor(robotId);
      if (!lease) throw new Error(`${robotId}: Control lease lost.`);
      const robot = res?.robots.find((r) => r.robotId === robotId);
      const request = {
        robotId,
        leaseId: lease.leaseId,
        requestId: newRequestId(),
        confirmed: true,
        command: {
          case: "setFrameAlignment" as const,
          value: robot
            ? {
                xM: robot.transform!.xM,
                yM: robot.transform!.yM,
                yawRad: robot.transform!.yawRad,
                referenceRobotId: res!.robots[0].robotId,
                slamSession: robot.slamSession,
                clear: false,
              }
            : { clear: true },
        },
      };
      const response = await api.control
        .issueCommand(request)
        .catch((e: unknown) => {
          const code = ConnectError.from(e).code;
          if (code === Code.Unavailable || code === Code.DeadlineExceeded)
            return api.control.issueCommand(request);
          throw e;
        });
      const status = response.command?.status ?? CommandStatus.UNSPECIFIED;
      if (status !== CommandStatus.APPLIED && status !== CommandStatus.ACCEPTED)
        throw new Error(
          `${robotId}: ${CommandStatus[status]}${response.command?.message ? `: ${response.command.message}` : ""}`,
        );
    }
  } finally {
    await Promise.all(
      acquired.map(({ robotId, leaseId }) =>
        fleetLease(robotId)?.leaseId === leaseId
          ? releaseFleetLease(robotId)
          : undefined,
      ),
    );
  }
}
