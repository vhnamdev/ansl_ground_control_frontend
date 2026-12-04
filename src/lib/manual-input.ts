/** Browser input only; both keyboard and gamepad use the existing REMOTE lease. */
export type ManualSource = "none" | "pointer" | "keyboard" | "gamepad";
export type ManualVelocity = {
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
};
export type GamepadReading = {
  connected: boolean;
  mapping: string;
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value: number }[];
};
export const GAMEPAD_DEADZONE = 0.15;
export const GAMEPAD_SAMPLE_TTL_MS = 250;

/** Forward-only keeps up = forward; reverse-capable uses negative Y = reverse. LB is dead-man. */
export function gamepadReading(
  pad: GamepadReading | null | undefined,
  reverseSupported = false,
) {
  if (
    !pad?.connected ||
    pad.mapping !== "standard" ||
    pad.axes.length < 2 ||
    pad.buttons.length < 5
  )
    return null;
  const [turn, forward] = pad.axes;
  const button = pad.buttons[4];
  if (!button) return null;
  if (
    ![turn, forward, button.value].every(Number.isFinite) ||
    Math.abs(turn) > 1 ||
    Math.abs(forward) > 1 ||
    button.value < 0 ||
    button.value > 1 ||
    typeof button.pressed !== "boolean"
  )
    return null;
  const axis = (v: number) =>
    Math.abs(v) <= GAMEPAD_DEADZONE
      ? 0
      : (Math.sign(v) * (Math.abs(v) - GAMEPAD_DEADZONE)) /
        (1 - GAMEPAD_DEADZONE);
  return {
    x: reverseSupported ? axis(forward) : -axis(forward),
    yaw: -axis(turn),
    neutral:
      Math.abs(turn) <= GAMEPAD_DEADZONE &&
      Math.abs(forward) <= GAMEPAD_DEADZONE,
    deadman: button.pressed && button.value > 0.5,
  };
}

export type MotionLimits = {
  maxLinearXMps: number;
  maxAngularZRadps: number;
  forwardOnly?: boolean;
  minTurnRadiusM?: number;
};
/** UI shaping only; server and Edge independently reject unsupported geometry. */
export function constrainManualVelocity(
  limits: MotionLimits,
  velocity: ManualVelocity,
): ManualVelocity {
  const maxX = Math.min(0.25, limits.maxLinearXMps);
  const x = Math.max(
    limits.forwardOnly ? 0 : -maxX,
    Math.min(maxX, velocity.x ?? 0),
  );
  const maxYaw = Math.min(
    0.3,
    limits.maxAngularZRadps,
    (limits.minTurnRadiusM ?? 0) > 0
      ? Math.abs(x) / limits.minTurnRadiusM!
      : Infinity,
  );
  const yaw = Math.max(-maxYaw, Math.min(maxYaw, velocity.yaw ?? 0));
  return { ...velocity, x, yaw };
}
export function manualKey(key: string) {
  const normalized = key.toLowerCase();
  return (
    (
      {
        arrowup: "w",
        arrowdown: "s",
        arrowleft: "a",
        arrowright: "d",
      } as Record<string, string>
    )[normalized] ?? normalized
  );
}
export function keyboardVelocity(
  limits: MotionLimits,
  keys: ReadonlySet<string>,
) {
  keys = new Set([...keys].map(manualKey));
  const x = (keys.has("w") ? 1 : 0) - (keys.has("s") ? 1 : 0);
  const yaw = (keys.has("a") ? 1 : 0) - (keys.has("d") ? 1 : 0);
  return constrainManualVelocity(limits, {
    x: limits.forwardOnly && keys.has("s") ? 0 : x * 0.25,
    yaw: yaw * 0.3,
  });
}
