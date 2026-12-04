"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Copy,
  KeyRound,
  RefreshCw,
  Wifi,
} from "lucide-react";
import { useBackend, putRobot } from "@/lib/backend/store";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import { capabilityProblems } from "@/lib/robot-contract";
import { apiError } from "@/lib/backend/api";
import {
  effectiveFreshness,
  snapshotAgeMs,
} from "@/lib/backend/telemetry-freshness";
import { Connectivity } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { Availability, DataQuality } from "@/gen/orgcs/urp/v1/common_pb";
import { SensorKind, TelemetryKind } from "@/gen/orgcs/urp/v1/identity_pb";
import {
  emptyDrive,
  evaluateDirection,
  foldDrive,
  type DirectionResult,
  type Drive,
  type Sample,
} from "@/lib/setup-checks";
import { BackendRobotForm } from "./robot-form";
import { CompassCalibration } from "./compass-calibration";
import { RobotConfigurationPanel } from "./robot-configuration";

type CheckState = "ok" | "problem" | "missing";
type CheckItem = { label: string; state: CheckState; detail: string };

const baseSteps = [
  { stage: 0, label: "Register robot" },
  { stage: 1, label: "Connect Edge" },
  { stage: 2, label: "Check live data" },
  { stage: 3, label: "Review setup" },
];

function setupSteps(vehicleType: number) {
  if (vehicleType !== 1) return baseSteps;
  return [
    ...baseSteps.slice(0, 3),
    { stage: 4, label: "Direction check" },
    { stage: 6, label: "Compass calibration" },
    { stage: 5, label: "Test drive" },
    baseSteps[3],
  ];
}

// UGV walk order; 4 = Direction check, 6 = Compass calibration, 5 = Test drive (all skippable).
const ugvOrder = [0, 1, 2, 4, 6, 5, 3];
function neighbour(step: number, type: number, delta: 1 | -1) {
  const order = type === 1 ? ugvOrder : [0, 1, 2, 3];
  return order[order.indexOf(step) + delta] ?? step;
}

function timestampMs(timestamp?: { seconds: bigint; nanos: number }) {
  if (!timestamp) return 0;
  return Number(timestamp.seconds) * 1000 + Math.floor(timestamp.nanos / 1e6);
}

function formatRemaining(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * SAFETY: setup observes the existing streams; it never operates a vehicle.
 * This file (including Direction check and Test drive) must never send any
 * command: no arm, mode, mission, setpoint or lease. The operator drives with
 * the Manual control UI or RC while we only read live telemetry.
 * The single exception is the Compass calibration step (compass-calibration.tsx):
 * it takes the control lease and sends only the calibration start/cancel
 * command, after an explicit confirmation; the edge refuses it unless the
 * vehicle is disarmed and idle.
 */
export function RobotSetupWizard({
  initialRobotId,
  notify,
}: {
  initialRobotId?: string;
  notify: (message: string) => void;
}) {
  const tr = useI18n();
  const [robotId, setRobotId] = useState(initialRobotId ?? "");
  const [vehicleType, setVehicleType] = useState(1);
  const [step, setStep] = useState(initialRobotId ? 1 : 0);
  const [now, setNow] = useState(0);
  const [wallClock, setWallClock] = useState(() => Date.now());
  const [code, setCode] = useState("");
  const [expiresAt, setExpiresAt] = useState(0);
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeError, setCodeError] = useState("");
  const [copied, setCopied] = useState(false);
  const codeRequest = useRef<AbortController | null>(null);
  const robot = useBackend((s) => s.registry[robotId]);
  const snapshot = useBackend((s) => s.snapshots[robotId]);
  const health = useBackend((s) => s.health[robotId]?.health);
  const arrival = useBackend((s) => s.arrivals[robotId]);
  const telemetryConnected = useBackend((s) => s.connected.telemetry);
  const fleetConnected = useBackend((s) => s.connected.fleet);
  const principal = useBackend((s) => s.principal);
  const api = useBackend((s) => s.api);
  const apiUrl = useBackend((s) => s.apiUrl);
  const sessionExpired = useBackend((s) => s.sessionExpired);
  const selectedType = robot?.vehicleType || vehicleType;
  const online = robot?.connectivity === Connectivity.ONLINE;
  const owner = !!robot && robot.ownerSubject === principal?.subject;

  useEffect(() => {
    if (robotId) useGcs.getState().selectRobot(robotId);
  }, [robotId]);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(performance.now());
      setWallClock(Date.now());
    }, 500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => () => codeRequest.current?.abort(), []);

  const age = snapshotAgeMs(snapshot?.ageMs, arrival, now);
  const freshness = effectiveFreshness(
    snapshot?.freshness,
    age,
    !!telemetryConnected,
  );
  const issues = capabilityProblems(robot?.capabilities);
  const known =
    !!snapshot?.state &&
    [
      DataQuality.MEASURED,
      DataQuality.ESTIMATED,
      DataQuality.SIMULATED,
    ].includes(snapshot.state.quality);
  const position = snapshot?.state?.position;
  const gps =
    known &&
    snapshot?.state?.positionValid &&
    !!position &&
    Number.isFinite(position.latitudeDeg) &&
    Number.isFinite(position.longitudeDeg) &&
    Math.abs(position.latitudeDeg) <= 90 &&
    Math.abs(position.longitudeDeg) <= 180;
  const available =
    !!api && !!principal?.permissions.includes("robot.view") && !sessionExpired;
  const ready =
    available &&
    !!fleetConnected &&
    robot?.enabled &&
    online &&
    freshness === Freshness.FRESH &&
    known &&
    !!robot.identity &&
    issues.length === 0 &&
    !!robot.identity.adapterName.trim() &&
    (robot.identity.simulated ||
      !["ros2", "ros 2"].includes(
        robot.identity.adapterName.trim().toLowerCase(),
      ));

  const checks = useMemo<CheckItem[]>(() => {
    const capabilities = robot?.capabilities;
    const state = snapshot?.state;
    const telemetry = (kind: TelemetryKind) =>
      capabilities?.telemetry.some((item) => item.kind === kind) ?? false;
    const sensorHealth = (ids: string[]) =>
      health?.sensors.find((item) =>
        ids.some((id) => item.sensorId.toLowerCase().includes(id)),
      );
    const healthState = (item?: { availability: Availability }) =>
      !item
        ? undefined
        : item.availability === Availability.AVAILABLE
          ? "ok"
          : item.availability === Availability.UNSPECIFIED ||
              item.availability === Availability.UNKNOWN
            ? undefined
            : "problem";
    const compassHealth = sensorHealth(["compass", "mag"]);
    const lidar = capabilities?.sensors.filter(
      (sensor) =>
        sensor.kind === SensorKind.LIDAR_2D ||
        sensor.kind === SensorKind.LIDAR_3D,
    );
    const lidarHealth = lidar?.length
      ? health?.sensors.find((item) =>
          lidar.some((sensor) => sensor.sensorId === item.sensorId),
        )
      : undefined;
    const cameras = capabilities?.cameras ?? [];
    const cameraHealth = cameras.length
      ? health?.sensors.find((item) =>
          cameras.some((camera) => camera.cameraId === item.sensorId),
        )
      : undefined;
    const batteryReported =
      telemetry(TelemetryKind.BATTERY) || !!state?.battery;
    const batteryOK =
      state?.battery?.availability === Availability.AVAILABLE &&
      Number.isFinite(state.battery.percent) &&
      state.battery.percent >= 15 &&
      state.battery.percent <= 100;
    const rc = state?.mode?.rc;
    const all: CheckItem[] = [
      {
        label: "Connection",
        state: !robot ? "missing" : online ? "ok" : "problem",
        detail: !robot
          ? "Not reported"
          : online
            ? "Robot is online"
            : "Robot is offline: check Edge power and network",
      },
      {
        label: "GPS fix",
        state: !telemetry(TelemetryKind.GPS)
          ? "missing"
          : gps
            ? "ok"
            : "problem",
        detail: !telemetry(TelemetryKind.GPS)
          ? "Not reported"
          : gps
            ? "Position fix is valid"
            : "No GPS fix: move outdoors with a clear view of the sky",
      },
      {
        label: "Compass",
        state: !telemetry(TelemetryKind.IMU)
          ? "missing"
          : healthState(compassHealth) === "problem"
            ? "problem"
            : known
              ? "ok"
              : "problem",
        detail: !telemetry(TelemetryKind.IMU)
          ? "Not reported"
          : healthState(compassHealth) === "problem"
            ? "Compass disturbed: move the robot away from metal"
            : known
              ? "Heading is being reported"
              : "Compass data is unavailable: check the autopilot",
      },
      {
        label: "RC",
        state: !rc ? "missing" : rc.stale ? "problem" : "ok",
        detail: !rc
          ? "Not reported"
          : rc.stale
            ? "RC data is stale: check the receiver and transmitter"
            : "RC receiver is reporting",
      },
      {
        label: "Battery",
        state: !batteryReported ? "missing" : batteryOK ? "ok" : "problem",
        detail: !batteryReported
          ? "Not reported"
          : batteryOK
            ? `Battery ${state!.battery!.percent.toFixed(0)}%`
            : "Battery unavailable or low: check power before operation",
      },
      {
        label: "LiDAR",
        state: !lidar?.length
          ? "missing"
          : healthState(lidarHealth) === "problem"
            ? "problem"
            : "ok",
        detail: !lidar?.length
          ? "Not reported"
          : healthState(lidarHealth) === "problem"
            ? "LiDAR problem: check power, cable and clear the sensor"
            : "LiDAR is declared by the robot",
      },
      {
        label: "Camera",
        state: !cameras.length
          ? "missing"
          : healthState(cameraHealth) === "problem"
            ? "problem"
            : "ok",
        detail: !cameras.length
          ? "Not reported"
          : healthState(cameraHealth) === "problem"
            ? "Camera problem: check power and the video adapter"
            : "Camera is declared by the robot",
      },
    ];
    return selectedType === 4
      ? all.filter(
          (item) => item.label === "Connection" || item.state !== "missing",
        )
      : all;
  }, [gps, health, known, online, robot, selectedType, snapshot?.state]);

  const command = `sudo orgcs-edge enroll --server ${apiUrl.replace(/\/$/, "")} --code ${code}`;
  const remaining = expiresAt - wallClock;
  const expired = !!code && remaining <= 0;

  async function generateCode() {
    if (!api || !robotId || codeRequest.current) return;
    const controller = new AbortController();
    codeRequest.current = controller;
    setCodeBusy(true);
    setCodeError("");
    setCopied(false);
    try {
      const result = await api.fleet.createEnrollmentCode(
        { robotId },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setCode(result.code);
      setExpiresAt(timestampMs(result.expiresAt));
      setWallClock(Date.now());
    } catch (error) {
      if (!controller.signal.aborted) setCodeError(apiError(error));
    } finally {
      codeRequest.current = null;
      if (!controller.signal.aborted) setCodeBusy(false);
    }
  }

  return (
    <section className="robot-setup" aria-label={tr("Robot setup wizard")}>
      <ol className="setup-steps" aria-label={tr("Setup steps")}>
        {setupSteps(selectedType).map((item, index) => (
          <li
            key={`${item.label}-${index}`}
            aria-current={step === item.stage ? "step" : undefined}
          >
            <span>{index + 1}</span>
            <b>{tr(item.label)}</b>
          </li>
        ))}
      </ol>
      {robotId && <p className="setup-robot-id mono">{robotId}</p>}
      {!available && (
        <p role="alert" className="form-error">
          {tr("Sign in with robot viewing permission to continue setup.")}
        </p>
      )}
      {step === 0 && (
        <BackendRobotForm
          notify={notify}
          onVehicleTypeChange={setVehicleType}
          onRegistered={(created) => {
            setRobotId(created.robotId);
            setVehicleType(created.vehicleType);
            setStep(1);
          }}
        />
      )}
      {step === 1 && (
        <div className="setup-content enrollment-step">
          <div>
            <h3>{tr("Connect Edge")}</h3>
            <p>
              {tr(
                "Generate a one-time code, then run the command on the robot computer.",
              )}
            </p>
          </div>
          {owner && !code && (
            <button
              type="button"
              className="button primary generate-code"
              disabled={codeBusy}
              onClick={() => void generateCode()}
            >
              <KeyRound size={15} />
              {tr(codeBusy ? "Generating code…" : "Generate connection code")}
            </button>
          )}
          {code && (
            <section
              className={`enrollment-code ${expired ? "expired" : ""}`}
              aria-live="polite"
            >
              <div className="enrollment-code-head">
                <span>
                  {tr(expired ? "Code expired" : "One-time connection code")}
                </span>
                <strong className="mono">{code}</strong>
                <span className="enrollment-countdown">
                  <Clock3 size={14} />
                  {expired ? tr("Expired") : formatRemaining(remaining)}
                </span>
              </div>
              <div className="enrollment-command">
                <code>{command}</code>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={tr("Copy enrollment command")}
                  title={tr("Copy enrollment command")}
                  onClick={async () => {
                    await navigator.clipboard.writeText(command);
                    setCopied(true);
                  }}
                >
                  {copied ? <CheckCircle2 size={16} /> : <Copy size={16} />}
                </button>
              </div>
              <div className="enrollment-code-actions">
                <span role="status">
                  {copied
                    ? tr("Command copied")
                    : tr("Run this command on the robot computer.")}
                </span>
                <button
                  type="button"
                  className="button"
                  disabled={codeBusy}
                  onClick={() => void generateCode()}
                >
                  <RefreshCw size={13} />
                  {tr("New code")}
                </button>
              </div>
            </section>
          )}
          {codeError && (
            <p className="form-error enrollment-error" role="alert">
              {codeError}
            </p>
          )}
          <div
            className={`enrollment-wait ${online ? "online" : ""}`}
            role="status"
            aria-label={tr(online ? "Robot online" : "Waiting for robot…")}
          >
            {online ? <CheckCircle2 size={18} /> : <Wifi size={18} />}
            <div>
              <strong>
                {tr(online ? "Robot online" : "Waiting for robot…")}
              </strong>
              <span>
                {tr(
                  online
                    ? "The Fleet stream reports this robot online."
                    : "This changes automatically when the robot connects.",
                )}
              </span>
            </div>
          </div>
          {owner && <AdvancedPublicKey robotId={robotId} />}
        </div>
      )}
      {step === 2 && (
        <div className="setup-content" aria-live="polite">
          <div>
            <h3>{tr("Check live data")}</h3>
            <p>
              {tr(
                "The robot reports these checks through its existing live connection.",
              )}
            </p>
          </div>
          {!gps && <p>{tr("No valid position fix")}</p>}
          <ul
            className="setup-checklist"
            aria-label={tr("Robot readiness checklist")}
          >
            {checks.map((item) => (
              <li key={item.label} data-state={item.state}>
                {item.state === "ok" ? (
                  <CheckCircle2 aria-hidden="true" />
                ) : item.state === "problem" ? (
                  <AlertTriangle aria-hidden="true" />
                ) : (
                  <CircleHelp aria-hidden="true" />
                )}
                <div>
                  <strong>{tr(item.label)}</strong>
                  <span>{tr(item.detail)}</span>
                </div>
                <b>
                  {tr(
                    item.state === "ok"
                      ? "OK"
                      : item.state === "problem"
                        ? "Problem"
                        : "Not reported",
                  )}
                </b>
              </li>
            ))}
          </ul>
        </div>
      )}
      {step === 4 && <DirectionCheck robotId={robotId} live={!!ready} />}
      {step === 6 && <CompassCalibration robotId={robotId} live={!!ready} />}
      {step === 5 && <TestDrive robotId={robotId} live={!!ready} />}
      {step === 3 && (
        <div className="setup-content">
          <h3>{tr("Review setup")}</h3>
          <p>
            {tr(
              "Configure optional GCS preferences below. Saving changes backend preferences only. Existing mission drafts and robot settings are preserved.",
            )}
          </p>
          <RobotConfigurationPanel robotId={robotId} />
          <p>
            {tr(
              "Setup review is not hardware or control validation. Keyboard/gamepad, RC priority and field tests require separate acceptance.",
            )}
          </p>
          {(robot?.identity?.simulated ||
            snapshot?.state?.quality === DataQuality.SIMULATED) && (
            <p className="form-error">
              SIM — {tr("Simulated robot; no hardware validation.")}
            </p>
          )}
        </div>
      )}
      {step > 0 && (
        <div className="robot-form-actions">
          {step > 1 && (
            <button
              type="button"
              className="button"
              onClick={() => setStep(neighbour(step, selectedType, -1))}
            >
              {tr("Back")}
            </button>
          )}
          {step === 4 || step === 5 || step === 6 ? (
            <button
              type="button"
              className="button"
              onClick={() => setStep(neighbour(step, selectedType, 1))}
            >
              {tr("Skip")}
            </button>
          ) : null}
          {step !== 3 ? (
            <button
              type="button"
              className="button primary"
              disabled={!available || (step === 2 && !ready)}
              onClick={() => setStep(neighbour(step, selectedType, 1))}
            >
              {tr("Continue")}
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={!ready}
              onClick={() => {
                useGcs.getState().closeRobotDialog();
                notify(
                  tr("Setup review completed. No drive commands were sent."),
                );
              }}
            >
              {tr("Finish setup review")}
            </button>
          )}
          <button
            type="button"
            className="button"
            onClick={() => useGcs.getState().closeRobotDialog()}
          >
            {tr("Close and resume later")}
          </button>
        </div>
      )}
      {step >= 2 && !ready && (
        <p role="status" className="small muted">
          {tr(
            "Waiting for an enabled online robot, fresh known-quality telemetry and an implemented adapter with valid capabilities.",
          )}
        </p>
      )}
    </section>
  );
}

type Live = Sample & { armed: boolean; speed: number };

/** Calls onSample for each new telemetry snapshot that has a valid GPS fix. */
function useSampleStream(
  robotId: string,
  live: boolean,
  onSample: (sample: Live) => void,
) {
  const handler = useRef(onSample);
  useEffect(() => {
    handler.current = onSample;
  });
  useEffect(() => {
    if (!live) return;
    let seen = useBackend.getState().snapshots[robotId]?.state;
    return useBackend.subscribe((s) => {
      const state = s.snapshots[robotId]?.state;
      if (state === seen) return;
      seen = state;
      const p = state?.position;
      if (
        !state?.positionValid ||
        !p ||
        !Number.isFinite(p.latitudeDeg) ||
        !Number.isFinite(p.longitudeDeg)
      )
        return;
      handler.current({
        lat: p.latitudeDeg,
        lon: p.longitudeDeg,
        headingDeg: state.headingDeg,
        forwardMps: state.linearVelocityBodyMps?.x,
        armed: !!state.mode?.armed,
        speed: Math.abs(state.groundSpeedMps ?? 0),
      });
    });
  }, [robotId, live]);
}

const reasonText = (r: DirectionResult) =>
  r.reason === "mismatch"
    ? r.verdict === "warn"
      ? "Heading differs from the travel direction by more than 20°: check compass calibration and mounting."
      : "Heading differs from the travel direction by more than 45°: the heading source or compass orientation is likely wrong."
    : {
        ok: "Heading matches the direction of travel.",
        "no-fix":
          "No GPS fix or no movement recorded: arm the robot, get a GPS fix and drive forward.",
        short: "Moved less than 2 m: drive further forward and check again.",
        reversing:
          "The robot appears to be reversing: drive forward, not backward.",
      }[r.reason];

function DirectionCheck({ robotId, live }: { robotId: string; live: boolean }) {
  const tr = useI18n();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [result, setResult] = useState<DirectionResult | null>(null);
  useSampleStream(robotId, live, (sample) => {
    // Record only while armed with a fix; skip near-duplicate positions.
    if (!sample.armed) return;
    setSamples((all) => {
      const last = all[all.length - 1];
      if (
        last &&
        Math.abs(last.lat - sample.lat) + Math.abs(last.lon - sample.lon) < 1e-6
      )
        return all;
      return [...all.slice(-599), sample];
    });
  });
  const verdict = result?.verdict;
  return (
    <div className="setup-content" aria-live="polite">
      <div>
        <h3>{tr("Direction check")}</h3>
        <p>
          {tr(
            "Drive straight forward about 3 m using Manual control with the wheels on the ground, then press Check. This step only reads telemetry and never sends commands to the robot. It is optional.",
          )}
        </p>
      </div>
      {!live && (
        <p role="status" className="form-error">
          {tr(
            "Robot offline or no telemetry: connect the robot to run this check.",
          )}
        </p>
      )}
      <p className="small muted">
        {tr("Samples collected")}: {samples.length}
      </p>
      <div className="robot-form-actions">
        <button
          type="button"
          className="button primary"
          disabled={!live}
          onClick={() => setResult(evaluateDirection(samples))}
        >
          {tr("Check")}
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            setSamples([]);
            setResult(null);
          }}
        >
          {tr("Reset")}
        </button>
      </div>
      {result && (
        <ul
          className="setup-checklist"
          aria-label={tr("Direction check result")}
        >
          <li data-state={verdict === "pass" ? "ok" : "problem"}>
            {verdict === "pass" ? (
              <CheckCircle2 aria-hidden="true" />
            ) : (
              <AlertTriangle aria-hidden="true" />
            )}
            <div>
              <strong>
                {tr(
                  verdict === "pass"
                    ? "Pass"
                    : verdict === "warn"
                      ? "Warning"
                      : "Fail",
                )}
              </strong>
              <span>{tr(reasonText(result))}</span>
              <span className="mono">
                {tr("Distance")} {result.distanceM.toFixed(1)} m ·{" "}
                {tr("Track bearing")} {result.trackDeg.toFixed(0)}° ·{" "}
                {tr("Heading")} {result.headingDeg.toFixed(0)}° ·{" "}
                {tr("Difference")} {result.diffDeg.toFixed(0)}°
              </span>
            </div>
          </li>
        </ul>
      )}
    </div>
  );
}

const driveItems = [
  { key: "forward", label: "Drive forward", auto: (d: Drive) => d.fwdM >= 1 },
  {
    key: "reverse",
    label: "Drive in reverse (if supported)",
    auto: (d: Drive) => d.revM >= 1,
    optional: true,
  },
  { key: "left", label: "Turn left", auto: (d: Drive) => d.leftDeg >= 30 },
  { key: "right", label: "Turn right", auto: (d: Drive) => d.rightDeg >= 30 },
  { key: "stop", label: "Stop / Hold", auto: (d: Drive) => d.stopped },
  { key: "idle", label: "Back to Idle", auto: (d: Drive) => d.idle },
];

function TestDrive({ robotId, live }: { robotId: string; live: boolean }) {
  const tr = useI18n();
  const [drive, setDrive] = useState<Drive>(emptyDrive);
  const [manual, setManual] = useState<Record<string, boolean>>({});
  useSampleStream(robotId, live, (sample) =>
    setDrive((d) => foldDrive(d, sample)),
  );
  const rows = driveItems.map((item) => ({
    ...item,
    detected: item.auto(drive),
    done: item.auto(drive) || !!manual[item.key],
  }));
  const required = rows.filter((row) => !row.optional);
  const doneCount = required.filter((row) => row.done).length;
  const passed = doneCount === required.length;
  return (
    <div className="setup-content" aria-live="polite">
      <div>
        <h3>{tr("Test drive")}</h3>
        <p>
          {tr(
            "Drive the robot with Manual control or RC and tick each item. Items marked Auto are detected from telemetry; confirm the others yourself. This step never sends commands to the robot. It is optional.",
          )}
        </p>
      </div>
      {!live && (
        <p role="status" className="form-error">
          {tr(
            "Robot offline or no telemetry: connect the robot to run this check.",
          )}
        </p>
      )}
      <ul className="setup-checklist" aria-label={tr("Test drive checklist")}>
        {rows.map((row) => (
          <li key={row.key} data-state={row.done ? "ok" : "missing"}>
            <input
              type="checkbox"
              checked={row.done}
              disabled={row.detected}
              aria-label={tr(row.label)}
              onChange={(event) =>
                setManual((m) => ({ ...m, [row.key]: event.target.checked }))
              }
            />
            <div>
              <strong>{tr(row.label)}</strong>
            </div>
            {row.detected && <b>{tr("Auto")}</b>}
          </li>
        ))}
      </ul>
      <p role="status">
        <strong>
          {tr(passed ? "Test drive complete" : "Test drive incomplete")}
        </strong>{" "}
        · {tr("Required items done")}: {doneCount}/{required.length}
      </p>
    </div>
  );
}

function AdvancedPublicKey({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((state) => state.api);
  const [publicKey, setPublicKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const valid = /^U[A-Z2-7]{55}$/.test(publicKey);
  return (
    <details className="setup-advanced">
      <summary>{tr("Advanced: paste a public key")}</summary>
      <p className="small muted">
        {tr(
          "Use the legacy key workflow only when one-time enrollment is unavailable. The private seed never leaves the robot.",
        )}
      </p>
      <label className="field-label">
        {tr("Public key")}
        <input
          value={publicKey}
          spellCheck={false}
          aria-label={tr("Public key")}
          onChange={(event) => setPublicKey(event.target.value.trim())}
        />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="button"
        disabled={!valid || busy || !api}
        onClick={async () => {
          if (!api) return;
          setBusy(true);
          setError("");
          try {
            const result = await api.fleet.setRobotKey({
              robotId,
              publicNkey: publicKey,
            });
            if (result.robot) putRobot(result.robot);
            setPublicKey("");
          } catch (reason) {
            setError(apiError(reason));
          } finally {
            setBusy(false);
          }
        }}
      >
        {tr(busy ? "Saving…" : "Save public key")}
      </button>
    </details>
  );
}
