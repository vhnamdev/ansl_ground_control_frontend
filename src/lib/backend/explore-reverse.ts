// Shared, bounded manual-v2 reverse used by both exploration modes.
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { OperatingMode } from "@/gen/orgcs/urp/v1/state_pb";
import { commandCapability } from "@/lib/robot-contract";
import { fleetLease } from "./fleet-mission-session";
import { newInputSessionId } from "./teleop";
import { issue } from "./team-actions";
import { useBackend } from "./store";
// Same command as the web reverse button, which moves the robots: firmware reverse is open loop
// (throttle = speed/0.25 * 50%), and 0.15 m/s gave ~30% throttle, too little to move (2026-12-06).
// Real speed is below the command, so 0.4 m nominal backs off roughly 0.25-0.4 m.
const BACK_M = 0.4;
const BACK_MPS = 0.25;
const b = () => useBackend.getState();
function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
/**
 * Back up 0.4 m (or `metres`). `steer` +1/-1 turns the wheels full left/right while reversing
 * (web sign: positive yaw = wheels left, never flipped in reverse), so the nose swings to the
 * opposite side: a 3-point turn toward open space. 0 = straight.
 */
export async function driveExploreBack(
  id: string,
  signal: AbortSignal,
  check: () => void,
  steer: -1 | 0 | 1 = 0,
  metres = BACK_M,
  /** Metres actually travelled (SLAM). With it, reverse until `metres` or 8 s, not by time. */
  moved?: () => number,
) {
  const api = b().api;
  const lease = fleetLease(id);
  const cap = commandCapability(
    b().registry[id],
    CommandKind.VELOCITY_SETPOINT,
  );
  if (!api || !lease) throw new Error("Control was lost.");
  if (!cap?.limits || cap.limits.forwardOnly)
    throw new Error("Cannot reverse: manual reverse is off on its edge.");
  const live = () => b().snapshots[id]?.state;
  check();
  // PX4 can answer TEMPORARILY_REJECTED right after HOLD (ugv-202, 2026-12-06): retry briefly.
  for (let attempt = 0; ; attempt++) {
    try {
      await issue(
        id,
        { case: "setOperatingMode", value: { mode: OperatingMode.MANUAL } },
        signal,
      );
      break;
    } catch (e) {
      if (attempt >= 3 || !/TEMPORARILY_REJECTED/.test(String(e))) throw e;
      check();
      await pause(500, signal);
    }
  }
  for (
    let t = 0;
    !(
      live()?.mode?.mode === "MANUAL" &&
      (live()?.control?.manualAuthorityEpoch ?? 0n) !== 0n
    );
    t++
  ) {
    check();
    if (t > 30) throw new Error("Did not enter MANUAL to back up.");
    await pause(100, signal);
  }
  check();
  const epoch = live()!.control!.manualAuthorityEpoch;
  const { serverTimeUnixNs } = await api.control.renewLease({
    leaseId: lease.leaseId,
    ttlS: 10,
  });
  check();
  const t0 = performance.now();
  const deadline = () =>
    serverTimeUnixNs +
    BigInt(Math.floor((performance.now() - t0) * 1e6)) +
    200_000_000n;
  const sid = newInputSessionId();
  let seq = 0n;
  // Firmware maps yaw rate to steering as rate/0.29 (full lock at 0.29 rad/s).
  const yaw = steer * Math.min(0.29, cap.limits.maxAngularZRadps || 0.29);
  const send = (x: number, end = false) => {
    seq++;
    return api.control.sendSetpoint(
      {
        robotId: id,
        leaseId: lease.leaseId,
        setpoint: {
          inputSessionId: sid,
          inputBegin: seq === 1n,
          inputEnd: end,
          authorityEpoch: epoch,
          inputSequence: seq,
          inputExpiresAtUnixNs: deadline(),
          frame: cap.frame,
          linearMps: { x, y: 0, z: 0 },
          angularRadps: { x: 0, y: 0, z: x === 0 ? 0 : yaw },
        },
      },
      { signal: AbortSignal.timeout(250) },
    );
  };
  try {
    // Open-loop reverse is far slower than commanded (0.03-0.09 m/s measured on ugv-202,
    // 2026-12-06): with a travelled-distance source, keep going until the real distance.
    const steps = moved ? 80 : Math.ceil(metres / BACK_MPS / 0.1);
    for (let k = 0; k < steps && !(moved && moved() >= metres); k++) {
      check();
      if (!live()?.mode?.armed || live()?.mode?.mode !== "MANUAL")
        throw new Error("Left MANUAL while backing up.");
      await send(-BACK_MPS);
      await pause(100, signal);
    }
  } finally {
    await send(0, true).catch(() => undefined);
  }
  check();
  // Back to MISSION (in MANUAL PX4 never starts the next nav mission), THEN hold: switching to
  // MISSION resumed PX4's old stored mission and drove straight back into the wall (ugv-202,
  // 2026-12-06). The robot now waits in HOLD until nav uploads and starts a fresh mission.
  await issue(
    id,
    { case: "setOperatingMode", value: { mode: OperatingMode.MISSION } },
    signal,
  );
  await issue(id, { case: "hold", value: {} }, signal);
}
