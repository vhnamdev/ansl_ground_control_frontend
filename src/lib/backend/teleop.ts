import { Code, ConnectError } from "@connectrpc/connect";
import type { BackendApi } from "./api";
import type { Lease } from "@/gen/orgcs/api/v1/control_service_pb";
import type { ControlCapability } from "@/gen/orgcs/urp/v1/identity_pb";
import { Frame } from "@/gen/orgcs/urp/v1/common_pb";
/** One active dead-man input; no command queue, replay, or setpoint retry. */
export class TeleopSession {
  private lease?: Lease;
  private renewTimer?: ReturnType<typeof setTimeout>;
  private motionTimer?: ReturnType<typeof setInterval>;
  private pending?: AbortController;
  private renewing = false;
  private disposed = false;
  private generation = 0;
  constructor(
    private control: BackendApi["control"],
    private robotId: string,
    private safe: () => boolean,
    private onError: (error: unknown) => void,
  ) {}
  async acquire() {
    const generation = ++this.generation;
    const { lease } = await this.control.acquireLease({
      robotId: this.robotId,
      ttlS: 10,
    });
    if (!lease) throw new Error("No control lease returned.");
    if (this.disposed || generation !== this.generation) {
      await this.control.releaseLease({ leaseId: lease.leaseId });
      return;
    }
    this.lease = lease;
    this.scheduleRenew();
    return lease;
  }
  private scheduleRenew() {
    if (!this.lease || this.disposed) return;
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
      const { lease } = await this.control.renewLease(
        { leaseId: id, ttlS: 10 },
        { signal: AbortSignal.timeout(2000) },
      );
      if (!lease) throw new Error("Control lease lost.");
      if (!this.disposed && this.lease?.leaseId === id) {
        this.lease = lease;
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
  private loseLease() {
    this.stop();
    clearTimeout(this.renewTimer);
    this.lease = undefined;
    this.generation++;
  }
  start(
    capability: ControlCapability,
    velocity: { x?: number; y?: number; z?: number; yaw?: number },
  ) {
    this.stop();
    if (
      !this.lease ||
      this.disposed ||
      !this.safe() ||
      !capability.limits ||
      capability.frame !== Frame.BODY_FLU
    )
      return;
    const clamp = (v: number | undefined, limit: number) =>
      Math.max(-Math.max(0, limit), Math.min(Math.max(0, limit), v ?? 0));
    const limits = capability.limits;
    const setpoint = {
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
    const send = () => {
      if (!this.lease || !this.safe() || this.disposed) {
        this.stop();
        return;
      }
      if (this.pending) return;
      const controller = new AbortController();
      this.pending = controller;
      const timeout = setTimeout(() => controller.abort(), 250);
      void this.control
        .sendSetpoint(
          { robotId: this.robotId, leaseId: this.lease.leaseId, setpoint },
          { signal: controller.signal },
        )
        .catch((error) => {
          if (!controller.signal.aborted) {
            if (
              [
                Code.Unauthenticated,
                Code.PermissionDenied,
                Code.FailedPrecondition,
                Code.InvalidArgument,
              ].includes(ConnectError.from(error).code)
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
    send();
    this.motionTimer = setInterval(send, 100);
  }
  stop() {
    clearInterval(this.motionTimer);
    this.motionTimer = undefined;
    this.pending?.abort();
    this.pending = undefined;
  }
  async release() {
    const lease = this.lease;
    this.loseLease();
    if (lease)
      await this.control.releaseLease(
        { leaseId: lease.leaseId },
        { signal: AbortSignal.timeout(2000) },
      );
  }
  dispose() {
    this.disposed = true;
    void this.release().catch(this.onError);
  }
}

import { useBackend } from "./store";
import { CommandKind } from "@/gen/orgcs/urp/v1/identity_pb";
import { apiError } from "./api";

/** Edge-equivalent client checks before any setpoint is sent. */
export function teleopSafe(robotId: string) {
  const s = useBackend.getState();
  const state = s.snapshots[robotId];
  const robot = s.registry[robotId];
  const c = robot?.capabilities?.controls.find(
    (c) => c.kind === CommandKind.VELOCITY_SETPOINT,
  );
  return (
    !!s.principal?.permissions.includes("control.command") &&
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
    !state.state?.control?.watchdogTripped &&
    !state.state?.control?.estopEngaged &&
    !!c &&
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
export function currentTeleop() {
  return active;
}
export function openTeleop(control: BackendApi["control"], robotId: string) {
  active?.dispose();
  active = new TeleopSession(
    control,
    robotId,
    () => teleopSafe(robotId),
    (e) => useBackend.setState({ error: apiError(e) }),
  );
  return active;
}
export function closeTeleop(session: TeleopSession) {
  session.dispose();
  if (active === session) active = null;
}
