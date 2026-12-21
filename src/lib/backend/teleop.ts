// Teleop owns one lease and explicit input session. Release renews zero;
// interruptions retire the session without replaying held input.
import { Code, ConnectError } from "@connectrpc/connect";
import type { BackendApi } from "./api";
import type { Lease } from "@/gen/orgcs/api/v1/control_service_pb";
import {
  OperatingModePolicy,
  type ControlCapability,
} from "@/gen/orgcs/urp/v1/identity_pb";
import { commandCapability } from "../robot-contract";
import {
  GAMEPAD_SAMPLE_TTL_MS,
  type ManualSource,
  type ManualVelocity,
} from "../manual-input";
import { ControlSource } from "@/gen/orgcs/urp/v1/state_pb";
import { Frame } from "@/gen/orgcs/urp/v1/common_pb";
import { manualAuthorityReason } from "../manual-authority";

export function newInputSessionId() {
  // getRandomValues also works on the existing HTTP LAN development endpoint.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
/** One active dead-man input; no command queue, replay, or setpoint retry. */
export class TeleopSession {
  private source: ManualSource = "pointer";
  private authorityEpoch = 0n;
  private endedEpoch = 0n;
  private serverClock?: { unixNs: bigint; receivedAt: number };
  private bindServerClock(unixNs: bigint | undefined) {
    if (
      !unixNs ||
      unixNs <= 0n ||
      (this.serverClock && unixNs < this.serverClock.unixNs)
    ) {
      this.serverClock = undefined;
      return;
    }
    this.serverClock = { unixNs, receivedAt: performance.now() };
  }
  private inputExpiresAt() {
    if (!this.serverClock) return 0n;
    const elapsed = performance.now() - this.serverClock.receivedAt;
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= 10_000)
      return 0n;
    // Response travel time stays subtracted, with a 2ms drift margin between renewals.
    return (
      this.serverClock.unixNs +
      BigInt(Math.floor(elapsed * 1_000_000)) +
      248_000_000n
    );
  }
  get inputEnableReady() {
    const epoch = this.readAuthorityEpoch?.() ?? 0n;
    return (
      this.inputExpiresAt() !== 0n &&
      (!this.readAuthorityEpoch || (epoch !== 0n && epoch !== this.endedEpoch))
    );
  }
  private motion?: {
    capability: ControlCapability;
    velocity: ManualVelocity;
    sampledAt: number;
    sent: boolean;
    inputSessionId: string;
    authorityEpoch: bigint;
    inputSequence: bigint;
  };
  get inputSource() {
    return this.source;
  }
  selectInput(source: ManualSource) {
    this.stop(true);
    if (source !== "none" && !this.inputEnableReady) source = "none";
    this.authorityEpoch =
      source === "none" ? 0n : (this.readAuthorityEpoch?.() ?? 0n);
    if (this.source !== source) {
      this.source = source;
      this.onSource?.(source);
    }
  }
  interrupt() {
    this.selectInput("none");
  }
  stopInput(source: ManualSource) {
    if (this.source !== source) return;
    if ((source === "keyboard" || source === "gamepad") && this.motion) {
      const moving = Object.values(this.motion.velocity).some(
        (value) => value !== 0,
      );
      this.motion.velocity = { x: 0, yaw: 0 };
      this.motion.sampledAt = performance.now();
      if (moving) this.sendCurrent?.();
    } else this.stop(true);
  }
  private lease?: Lease;
  // Fleet missions own their retained lease; a selected teleop session may
  // borrow it but must not renew or release it independently.
  private externalLease = false;
  get hasLease() {
    return !!this.lease && !this.disposed;
  }
  private renewTimer?: ReturnType<typeof setTimeout>;
  private motionTimer?: ReturnType<typeof setInterval>;
  private sendCurrent?: () => void;
  private pending?: AbortController;
  private renewing = false;
  private disposed = false;
  private generation = 0;
  constructor(
    private control: BackendApi["control"],
    private robotId: string,
    private safe: (capability?: ControlCapability) => boolean,
    private onError: (error: unknown) => void,
    private onSource?: (source: ManualSource) => void,
    private readAuthorityEpoch?: () => bigint,
    private onReversing?: (reversing: boolean) => void,
  ) {}
  async acquire() {
    if (this.lease && !this.disposed) {
      // A lease response without a usable server clock cannot authorize Web
      // input. Refresh that anchor without acquiring a second lease.
      if (!this.serverClock && !this.externalLease) await this.renew();
      return this.lease;
    }
    const generation = ++this.generation;
    const { lease, serverTimeUnixNs } = await this.control.acquireLease({
      robotId: this.robotId,
      ttlS: 10,
    });
    if (!lease) throw new Error("No control lease returned.");
    if (this.disposed || generation !== this.generation) {
      await this.control.releaseLease({ leaseId: lease.leaseId });
      return;
    }
    this.lease = lease;
    this.externalLease = false;
    this.bindServerClock(serverTimeUnixNs);
    this.scheduleRenew();
    return lease;
  }
  private scheduleRenew() {
    if (!this.lease || this.disposed) return;
    clearTimeout(this.renewTimer);
    this.renewTimer = setTimeout(
      () => void this.renew(),
      Math.max(100, this.lease.renewIntervalMs || 1000),
    );
  }
  private async renew() {
    if (!this.lease || this.disposed || this.renewing) return;
    this.renewing = true;
    const id = this.lease.leaseId;
    try {
      const { lease, serverTimeUnixNs } = await this.control.renewLease(
        { leaseId: id, ttlS: 10 },
        { signal: AbortSignal.timeout(2000) },
      );
      if (!lease) throw new Error("Control lease lost.");
      if (!this.disposed && this.lease?.leaseId === id) {
        this.lease = lease;
        this.bindServerClock(serverTimeUnixNs);
        this.scheduleRenew();
      }
    } catch (error) {
      this.loseLease();
      this.onError(error);
    } finally {
      this.renewing = false;
    }
  }
  reconcile(lease?: Lease) {
    if (this.lease && lease?.leaseId !== this.lease.leaseId) this.loseLease();
  }
  adopt(lease: Lease) {
    if (this.disposed) return;
    this.lease = lease;
    this.externalLease = true;
    this.bindServerClock(undefined);
    clearTimeout(this.renewTimer);
  }
  retainExternally() {
    if (!this.lease || this.disposed) return;
    this.externalLease = true;
    clearTimeout(this.renewTimer);
  }
  private loseLease() {
    this.lease = undefined;
    this.serverClock = undefined;
    this.interrupt();
    clearTimeout(this.renewTimer);
    this.lease = undefined;
    this.generation++;
  }
  updateGamepad(capability: ControlCapability, velocity: ManualVelocity) {
    if (this.source !== "gamepad") return;
    if (!this.motion) {
      this.start(capability, velocity, "gamepad");
      return;
    }
    if (
      JSON.stringify(capability) !== JSON.stringify(this.motion.capability) ||
      !this.safe(capability)
    ) {
      this.interrupt();
      return;
    }
    this.motion.velocity = velocity;
    this.motion.sampledAt = performance.now();
  }
  start(
    capability: ControlCapability,
    velocity: ManualVelocity,
    source: ManualSource = "pointer",
  ) {
    if (source === "none" || this.source !== source) return;
    if (
      !this.lease ||
      this.disposed ||
      !this.safe(capability) ||
      !capability.limits ||
      capability.frame !== Frame.BODY_FLU
    )
      return;
    if (this.motion) {
      if (
        JSON.stringify(capability) !== JSON.stringify(this.motion.capability)
      ) {
        this.interrupt();
        return;
      }
      this.motion.velocity = velocity;
      this.motion.sampledAt = performance.now();
      return;
    }
    this.motion = {
      capability,
      velocity,
      sampledAt: performance.now(),
      sent: false,
      inputSessionId: newInputSessionId(),
      authorityEpoch: this.authorityEpoch,
      inputSequence: 0n,
    };
    let previousTick = performance.now();
    const send = () => {
      const now = performance.now();
      if (now - previousTick >= GAMEPAD_SAMPLE_TTL_MS) {
        this.interrupt();
        return;
      }
      previousTick = now;
      const motion = this.motion;
      if (!motion) return;
      const inputExpiresAtUnixNs = this.inputExpiresAt();
      if (
        inputExpiresAtUnixNs === 0n ||
        !this.lease ||
        !this.safe(capability) ||
        this.disposed ||
        this.source !== source ||
        (this.readAuthorityEpoch &&
          (motion.authorityEpoch === 0n ||
            this.readAuthorityEpoch() !== motion.authorityEpoch)) ||
        (source === "gamepad" &&
          performance.now() - motion.sampledAt >= GAMEPAD_SAMPLE_TTL_MS)
      ) {
        this.interrupt();
        return;
      }
      const velocity = motion.velocity;
      if (Object.values(velocity).some((value) => !Number.isFinite(value))) {
        this.interrupt();
        return;
      }
      const clamp = (v: number | undefined, limit: number) =>
        Math.max(-Math.max(0, limit), Math.min(Math.max(0, limit), v ?? 0));
      const limits = capability.limits!;
      // RC steering: left keeps positive yaw in reverse; the web never flips its sign.
      const setpoint = {
        inputSessionId: motion.inputSessionId,
        inputBegin: !motion.sent,
        authorityEpoch: motion.authorityEpoch,
        inputSequence: motion.inputSequence + 1n,
        inputExpiresAtUnixNs,
        frame: capability.frame,
        linearMps: {
          x: clamp(velocity.x, limits.maxLinearXMps),
          y: clamp(velocity.y, limits.maxLinearYMps),
          z: clamp(velocity.z, limits.maxLinearZMps),
        },
        angularRadps: {
          x: 0,
          y: 0,
          z: clamp(velocity.yaw, limits.maxAngularZRadps),
        },
      };
      const envelope = capability.limits!;
      if (
        (envelope.forwardOnly && setpoint.linearMps.x < 0) ||
        (envelope.minTurnRadiusM > 0 &&
          Math.abs(setpoint.angularRadps.z) >
            Math.abs(setpoint.linearMps.x) / envelope.minTurnRadiusM + 1e-9)
      ) {
        this.interrupt();
        return;
      }
      if (this.pending) return;
      const controller = new AbortController();
      this.pending = controller;
      const timeout = setTimeout(() => {
        if (this.pending === controller) {
          this.interrupt();
          this.onError(
            new Error("Manual input request timed out. Enable again."),
          );
        }
      }, 250);
      this.onReversing?.(setpoint.linearMps.x < 0);
      motion.sent = true;
      motion.inputSequence++;
      void this.control
        .sendSetpoint(
          { robotId: this.robotId, leaseId: this.lease.leaseId, setpoint },
          { signal: controller.signal },
        )
        .catch((error) => {
          if (this.pending === controller) {
            this.interrupt();
            if (
              [Code.Unauthenticated, Code.PermissionDenied].includes(
                ConnectError.from(error).code,
              )
            )
              this.loseLease();
            this.onError(error);
          }
        })
        .finally(() => {
          clearTimeout(timeout);
          if (this.pending === controller) this.pending = undefined;
        });
    };
    this.sendCurrent = send;
    send();
    if (this.motion) this.motionTimer = setInterval(send, 100);
  }
  stop(sendZero = false) {
    this.onReversing?.(false);
    const previous = this.motion;
    this.motion = undefined;
    clearInterval(this.motionTimer);
    this.motionTimer = undefined;
    this.sendCurrent = undefined;
    this.pending?.abort();
    this.pending = undefined;
    const inputExpiresAtUnixNs = this.inputExpiresAt();
    // Terminal END is bounded and zero; it cannot grant or resume motion.
    if (
      sendZero &&
      inputExpiresAtUnixNs !== 0n &&
      previous?.sent &&
      this.lease &&
      !this.disposed &&
      this.safe(previous.capability)
    ) {
      this.endedEpoch = previous.authorityEpoch;
      void this.control
        .sendSetpoint(
          {
            robotId: this.robotId,
            leaseId: this.lease.leaseId,
            setpoint: {
              inputSessionId: previous.inputSessionId,
              inputEnd: true,
              authorityEpoch: previous.authorityEpoch,
              inputSequence: previous.inputSequence + 1n,
              inputExpiresAtUnixNs,
              frame: previous.capability.frame,
              linearMps: { x: 0, y: 0, z: 0 },
              angularRadps: { x: 0, y: 0, z: 0 },
            },
          },
          { signal: AbortSignal.timeout(250) },
        )
        .catch(this.onError);
    }
  }
  async release() {
    const lease = this.lease;
    const releaseBackend = !this.externalLease;
    this.loseLease();
    if (lease && releaseBackend)
      await this.control.releaseLease(
        { leaseId: lease.leaseId },
        { signal: AbortSignal.timeout(2000) },
      );
  }
  /** The lease was transferred to another operator: stop renewing it, do not release it. */
  handedOver() {
    this.loseLease();
  }
  dispose() {
    this.disposed = true;
    void this.release().catch(this.onError);
  }
}

import { useBackend, canDriveRobot } from "./store";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { apiError } from "./api";
import { toast } from "@/lib/toast";

/** Edge-equivalent client checks before any setpoint is sent. */
export function teleopSafe(robotId: string, expected?: ControlCapability) {
  const s = useBackend.getState();
  const state = s.snapshots[robotId];
  const robot = s.registry[robotId];
  const c = commandCapability(robot, CommandKind.VELOCITY_SETPOINT);
  return (
    !s.sessionExpired &&
    (!active || active.inputEnableReady) &&
    !!robot &&
    canDriveRobot(robot, s.principal) &&
    !manualAuthorityReason(
      robot,
      state?.state,
      Number(state?.ageMs ?? 0n) +
        performance.now() -
        (s.arrivals[robotId] ?? performance.now()),
    ) &&
    state?.state?.control?.source !== ControlSource.LOCAL &&
    !!s.principal?.permissions.includes("control.command") &&
    s.lease?.robotId === robotId &&
    s.lease?.operatorId === s.principal?.subject &&
    !!s.connected.control &&
    !!s.connected.telemetry &&
    !!s.connected.fleet &&
    state?.freshness === 1 &&
    Number(state.ageMs) + performance.now() - (s.arrivals[robotId] ?? 0) <
      2000 &&
    robot?.enabled === true &&
    robot.connectivity === 2 &&
    !!state.state?.mode?.armed &&
    (robot.capabilities?.operatingModePolicy !==
      OperatingModePolicy.WEB_RC_EXCLUSIVE ||
      (state.state?.control?.manualAuthorityEpoch ?? 0n) !== 0n) &&
    !state.state?.control?.watchdogTripped &&
    !state.state?.control?.estopEngaged &&
    !!c &&
    c.frame === Frame.BODY_FLU &&
    (!expected || JSON.stringify(expected) === JSON.stringify(c)) &&
    (c.allowedModes.length === 0 ||
      c.allowedModes.includes(state.state?.mode?.mode ?? ""))
  );
}

/**
 * The lease session of the selected robot. It lives as long as the robot
 * stays selected (owned by BackendRuntime), not as long as a panel is
 * mounted: switching to the mission page must not release control.
 */
let active: TeleopSession | null = null;
let activeRobotId = "";
export function currentTeleop(robotId?: string) {
  return !robotId || robotId === activeRobotId ? active : null;
}
export function openTeleop(control: BackendApi["control"], robotId: string) {
  active?.dispose();
  const session = new TeleopSession(
    control,
    robotId,
    (capability) => teleopSafe(robotId, capability),
    (e) => {
      if (active !== session) return;
      const message = apiError(e);
      useBackend.setState({
        error: message,
        ...(!session.hasLease ? { lease: undefined } : {}),
      });
      const robotName =
        useBackend.getState().registry[robotId]?.displayName || robotId;
      toast.error(
        {
          title: "Manual control failed",
          detail: `${robotName}: ${message}`,
        },
        `teleop-${robotId}`,
      );
    },
    (source) => {
      if (active === session) useBackend.setState({ manualSource: source });
    },
    () =>
      useBackend.getState().snapshots[robotId]?.state?.control
        ?.manualAuthorityEpoch ?? 0n,
    (reversing) => {
      if (
        active === session &&
        useBackend.getState().manualReversing !== reversing
      )
        useBackend.setState({ manualReversing: reversing });
    },
  );
  active = session;
  activeRobotId = robotId;
  const retained = useBackend.getState().fleetLeases[robotId];
  if (retained) session.adopt(retained);
  session.selectInput("none");
  return session;
}
export function closeTeleop(session: TeleopSession) {
  session.dispose();
  if (active === session) {
    active = null;
    activeRobotId = "";
  }
}
