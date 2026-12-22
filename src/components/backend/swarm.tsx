"use client";
import { HoldButton } from "@/components/hold-button";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlignHorizontalSpaceAround,
  Grid2X2,
  CircleDot,
  Footprints,
  Check,
} from "lucide-react";
import { useBackend, useFleet, visibleRegistry } from "@/lib/backend/store";
import { useGcs } from "@/lib/store";
import { teleopSafe } from "@/lib/backend/teleop";
import { runMission, sendStop, SURVEY_ALT_M } from "@/lib/backend/team-actions";
import { positionOf } from "@/lib/backend/swarm/plan";
import { Connectivity } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { scoutAltitude, scoutPoint } from "@/lib/swarm-scout";
import {
  minSeparation,
  pairDistances,
  separationLevel,
} from "@/lib/swarm-separation";
import { toast } from "@/lib/toast";
import { StartChecklist, useStartChecklist } from "./start-checklist";
import { classifyFleetMission } from "@/lib/backend/mission-readiness";
import type { MissionUpload } from "@/gen/orgcs/api/v1/mission_service_pb";
import { TeleopPanel } from "./teleop-panel";
import { DrivePad } from "./drive-pad";
import {
  useSwarm,
  meetWaypoints,
  dropSwarmWaypoint,
  type Behaviour,
  type SwarmConfig,
} from "@/lib/swarm-store";
import {
  planSwarm,
  robotBlock,
  type SwarmPlan,
} from "@/lib/backend/swarm/plan";
import { startSwarm } from "@/lib/backend/swarm/controller";
import { parseNavSource, navSourceLabel } from "@/lib/nav-source";
import { useI18n } from "@/lib/i18n";
import { Modal, Badge } from "../ui";
import { useViewMode } from "@/lib/view-mode";
import { RobotPicker } from "@/components/robot-picker";
import type { PickerRobot } from "@/lib/robot-filter";

export const behaviours = [
  {
    id: "formation",
    label: "Formation",
    icon: AlignHorizontalSpaceAround,
    guide: "Formation guide",
    steps: [
      "Select matching robots in a shared frame. Formation requires mission pause and resume support.",
      "Click a target on the map. Choose line-abreast or column, spacing and speed.",
      "Review the slots and distances, then Start. Each robot visits its form-up slot, then its target slot. A robot ahead by more than one spacing pauses until its partners catch up.",
    ],
  },
  {
    id: "coverage",
    label: "Area coverage",
    icon: Grid2X2,
    guide: "Area coverage guide",
    steps: [
      "Select matching robots in a shared frame and an open, simple polygon with room for car-like turns.",
      "Choose Draw search area, click at least three polygon vertices, then Finish area. Set lane spacing and return to start. A small area gives few lanes: the review lists the lane legs per robot, so reduce lane spacing for a denser sweep.",
      "Review the coloured paths, then Start. Robots survey separate strips concurrently. Return to start sends each robot a final waypoint mission to its recorded start.",
      "Crossing or closely spaced coverage paths are blocked. Reposition robots beside their strips or adjust the area and lane spacing.",
    ],
  },
  {
    id: "rendezvous",
    label: "Rendezvous / Surround",
    icon: CircleDot,
    guide: "Rendezvous guide",
    steps: [
      "Select matching robots in a shared frame with clear approaches to the target.",
      "Click a point on the map. Choose Meet with side-by-side spacing, or Surround with a circle radius of at least 2 m.",
      "Review each assigned slot, then Start. Each robot runs one waypoint mission. Meet slots are arranged across the approach heading; vehicle orientation at arrival is controlled by PX4.",
    ],
  },
  {
    id: "follow",
    label: "Follow the leader",
    icon: Footprints,
    guide: "Follow guide",
    steps: [
      "Select two matching robots in a shared frame. Choose the leader and place the follower behind it, at least 2 m away.",
      "Set follow distance (at least 2 m), review the approach, then Start. Only the follower receives Swarm missions.",
      "Pick the leader option. Manual: after Start a control pad for the leader appears here; arm the leader, enable keyboard or gamepad and drive it. Mission: the leader starts the mission already uploaded to it (Single robot → Missions) and the follower only moves once the leader has moved 0.5 m. Keep the leader's speed at or below the follower speed. Stop any other fleet controller first.",
      "Every 2 s the follower replans behind the leader using motion course, or heading while stationary. It stops and waits within 2 m; missing or stale leader position for more than 2 s stops following.",
    ],
  },
] as const;

export { SwarmStopButton } from "./stop-buttons";

/** The UAV scouts fly over the swarm's goal or area centre, one altitude each (ground slots are never given to a UAV). */
async function startScout(c: SwarmConfig) {
  const at = scoutPoint(c, (id) => positionOf(id));
  if (!at) return;
  const [lat, lon] = at;
  await Promise.all(
    c.scoutIds.map((id, i) => {
      const altM = scoutAltitude(SURVEY_ALT_M, i);
      return runMission(id, "Swarm scout", [
        { kind: "takeoff", lat, lon, altM },
        { kind: "waypoint", lat, lon, altM },
        { kind: "loiter", lat, lon, altM },
      ]);
    }),
  );
}

/** Live distance of every pair of swarm robots; amber near the minimum, red toast below it. */
function SeparationPanel() {
  const tr = useI18n();
  const ids = useSwarm((s) => s.ids);
  const behaviour = useSwarm((s) => s.behaviour);
  const spacing = useSwarm((s) => s.spacing);
  const registry = useBackend((s) => s.registry);
  const snapshots = useBackend((s) => s.snapshots);
  const min = minSeparation(behaviour, spacing);
  const pairs = pairDistances(ids, (id) => {
    const p = snapshots[id]?.state?.position;
    return p ? [p.latitudeDeg, p.longitudeDeg] : undefined;
  });
  const lowest = pairs.length ? Math.min(...pairs.map((p) => p.m)) : undefined;
  const level = lowest === undefined ? "ok" : separationLevel(lowest, min);
  const warned = useRef(false);
  useEffect(() => {
    if (level !== "bad") {
      warned.current = false;
      return;
    }
    if (warned.current) return;
    warned.current = true;
    toast.error({
      title: tr("Robots too close"),
      detail: `${lowest?.toFixed(1)} m < ${min} m`,
    });
  }, [level, lowest, min, tr]);
  const name = (id: string) => registry[id]?.displayName || id;
  return (
    <section
      className={`panel-card swarm-separation level-${level}`}
      aria-label={tr("Robot separation")}
    >
      <h3>
        {tr("Minimum distance")}:{" "}
        {lowest === undefined ? "—" : `${lowest.toFixed(1)} m`} / {min} m
      </h3>
      {level !== "ok" && (
        <p role="status" className="small">
          {tr(
            level === "bad"
              ? "Robots are closer than the minimum separation."
              : "Robots are close to the minimum separation.",
          )}
        </p>
      )}
      <ul className="small">
        {pairs.map((p) => (
          <li key={`${p.a}-${p.b}`} data-level={separationLevel(p.m, min)}>
            {name(p.a)} ↔ {name(p.b)}: {p.m.toFixed(1)} m
          </li>
        ))}
      </ul>
    </section>
  );
}
export function SwarmPanel() {
  const tr = useI18n(),
    t = useSwarm(),
    backend = useBackend();
  const [pending, setConfirm] = useState<SwarmPlan>();
  // The confirm snapshot must match the map: moving a point asks for a new review.
  const confirm =
    pending &&
    JSON.stringify([
      pending.config.area,
      pending.config.target,
      pending.config.waypoints,
    ]) === JSON.stringify([t.area, t.target, t.waypoints])
      ? pending
      : undefined;
  const [error, setError] = useState("");
  // Keep the plan stable on status/event updates. Live positions refresh the preview.
  const config = useMemo<SwarmConfig>(
    () => ({
      ids: t.ids,
      behaviour: t.behaviour,
      target: t.target,
      area: t.area,
      shape: t.shape,
      spacing: t.spacing,
      speed: t.speed,
      laneSpacing: t.laneSpacing,
      returnHome: t.returnHome,
      meetMode: t.meetMode,
      waypoints: t.waypoints,
      radius: t.radius,
      leaderId: t.leaderId,
      scoutIds: t.scoutIds,
      leaderMode: t.leaderMode,
      followDistance: t.followDistance,
    }),
    [
      t.ids,
      t.behaviour,
      t.target,
      t.area,
      t.shape,
      t.spacing,
      t.speed,
      t.laneSpacing,
      t.returnHome,
      t.meetMode,
      t.waypoints,
      t.radius,
      t.leaderId,
      t.scoutIds,
      t.leaderMode,
      t.followDistance,
    ],
  );
  const preview = useMemo(() => {
    try {
      return { plan: planSwarm(config, backend), reason: "" };
    } catch (e) {
      return {
        plan: undefined,
        reason: e instanceof Error ? e.message : String(e),
      };
    }
    // State subscriptions deliberately refresh preflight on each telemetry update.
  }, [config, backend]);
  const check = useStartChecklist([...t.ids, ...t.scoutIds]);
  const selected = behaviours.find((b) => b.id === t.behaviour)!;
  const disabled = t.running || !!confirm;
  const patchConfig = (p: Partial<SwarmConfig>) =>
    t.patch({ ...p, routes: [] });
  function number(
    label: string,
    key: "spacing" | "speed" | "laneSpacing" | "radius" | "followDistance",
    min: number,
    max?: number,
  ) {
    return (
      <label className="swarm-field">
        {tr(label)}
        <input
          type="number"
          min={min}
          max={max}
          step={key === "speed" ? 0.05 : 0.1}
          value={t[key]}
          disabled={disabled}
          onChange={(e) => patchConfig({ [key]: e.target.valueAsNumber })}
        />
      </label>
    );
  }
  const fleet = useFleet();
  // Ground robots take the behaviour slots; a selected UAV is the scout ("S"), never a slot.
  const pickerRobots: PickerRobot[] = visibleRegistry(backend.registry)
    .filter((r) => [1, 3, 4].includes(r.vehicleType))
    .map((r) => {
      const f = fleet.find((x) => x.id === r.robotId);
      const uav = r.vehicleType === 3;
      const reason = uav
        ? r.connectivity !== Connectivity.ONLINE
          ? "Robot is offline."
          : undefined
        : robotBlock(r.robotId, backend);
      return {
        id: r.robotId,
        name: r.displayName || r.robotId,
        type: f?.type ?? (r.vehicleType === 4 ? "QUADRUPED" : "UGV"),
        status: f?.status ?? "offline",
        reason: reason && tr(reason),
        ...(uav
          ? {
              tag: t.scoutIds.includes(r.robotId)
                ? `S${t.scoutIds.indexOf(r.robotId) + 1}`
                : "S",
            }
          : {}),
      };
    });
  const isUav = (id: string) => backend.registry[id]?.vehicleType === 3;
  // Mission leader: the newest upload on that robot must be startable (Single robot → Missions).
  const missionLeader = t.behaviour === "follow" && t.leaderMode === "mission";
  const [uploads, setUploads] = useState<MissionUpload[]>([]);
  useEffect(() => {
    if (!missionLeader || !t.leaderId || t.running || !backend.api) return;
    const api = backend.api,
      robotId = t.leaderId;
    let live = true;
    const load = () =>
      api.mission
        .listUploads({ robotId, limit: 10 })
        .then((r) => live && setUploads(r.uploads))
        .catch(() => live && setUploads([]));
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [missionLeader, t.leaderId, t.running, backend.api]);
  const leaderState = missionLeader
    ? classifyFleetMission(backend, t.leaderId, uploads[0])
    : undefined;
  const leaderBlock =
    !leaderState || leaderState.readiness === "READY" || !t.leaderId
      ? ""
      : leaderState.readiness === "NO MISSION"
        ? "Upload a mission to the leader in Single robot → Missions first."
        : leaderState.readiness === "BLOCKED"
          ? leaderState.reason
          : "The leader's uploaded mission already ran: upload it again in Single robot → Missions.";
  // Manual leader: the Control page's pad, driven through the lease the swarm retains.
  const selectedId = useGcs((g) => g.selectedId);
  const leaderLease = backend.fleetLeases[t.leaderId];
  const commander = useViewMode()[0] === "commander";
  const pad =
    t.running &&
    t.behaviour === "follow" &&
    t.leaderMode === "manual" &&
    !!leaderLease;
  useEffect(() => {
    if (pad && selectedId !== t.leaderId)
      useGcs.getState().selectRobot(t.leaderId);
  }, [pad, selectedId, t.leaderId]);
  const shown = t.running ? t.routes : (preview.plan?.routes ?? []);
  return (
    <div className="team-panel swarm-panel">
      <section className="panel-card" aria-label={tr("Robots")}>
        <h3>{tr("Robots")}</h3>
        <p className="small muted">
          {tr("2–8 ground robots of one type, plus optional UAV scouts.")}
        </p>
        <RobotPicker
          label={tr("Swarm robots")}
          robots={pickerRobots}
          selected={[...t.ids, ...t.scoutIds]}
          disabled={disabled}
          onChange={(picked) => {
            const ids = picked.filter((id) => !isUav(id));
            patchConfig({
              ids,
              scoutIds: picked.filter(isUav),
              leaderId: ids.includes(t.leaderId) ? t.leaderId : (ids[0] ?? ""),
            });
          }}
        />
        {t.ids.map((id) => (
          <div className="swarm-robot" key={id}>
            <span>{backend.registry[id]?.displayName || id}</span>
            <Badge>
              {tr(
                navSourceLabel(
                  parseNavSource(backend.health[id]?.health) ?? "unknown",
                ),
              )}
            </Badge>
          </div>
        ))}
        {t.scoutIds.length > 0 && (
          <p className="small muted">
            {tr(
              "Each UAV flies over the goal or area centre, one altitude each (30 m, 35 m, ...). It takes no ground slot.",
            )}
          </p>
        )}
      </section>
      <section className="panel-card">
        <h3>{tr("Behaviour")}</h3>
        <div
          className="swarm-behaviours"
          role="group"
          aria-label={tr("Behaviour")}
        >
          {behaviours.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className="button"
              aria-pressed={t.behaviour === id}
              disabled={disabled}
              onClick={() => {
                patchConfig({ behaviour: id as Behaviour });
                t.patch({ drawing: false });
              }}
            >
              <Icon size={19} />
              <span>{tr(label)}</span>
            </button>
          ))}
        </div>
      </section>
      <section
        className="swarm-guide panel-card"
        aria-label={tr(selected.guide)}
      >
        <h3>{tr(selected.guide)}</h3>
        <ol>
          {selected.steps.map((step) => (
            <li key={step}>{tr(step)}</li>
          ))}
        </ol>
        <p>
          {tr(
            "Stop swarm cancels the controller and sends STOP to every selected robot, including the leader.",
          )}
        </p>
        <p>
          {tr(
            "Keep people and obstacles at least 3 m clear. Stay near Stop swarm. Mission collision avoidance is active onboard. Use at most 0.25 m/s and leave room for wide turns; cars cannot turn in place.",
          )}
        </p>
        <p>
          {tr(
            "Keep this browser connected and awake. These are waypoint plans, not guaranteed vehicle trajectories; GPS error and turning radius require an open-site trial.",
          )}
        </p>
      </section>
      <section
        className="swarm-parameters panel-card"
        aria-label={tr("Parameters")}
      >
        <h3>{tr("Parameters")}</h3>
        {t.behaviour === "formation" && (
          <label className="swarm-field">
            {tr("Shape")}
            <select
              disabled={disabled}
              value={t.shape}
              onChange={(e) =>
                patchConfig({ shape: e.target.value as "line" | "column" })
              }
            >
              <option value="line">{tr("Line-abreast")}</option>
              <option value="column">{tr("Column")}</option>
            </select>
          </label>
        )}
        {(t.behaviour === "formation" || t.behaviour === "rendezvous") &&
          number("Spacing (m)", "spacing", 1.5)}
        {t.behaviour === "coverage" && (
          <>
            <div className="team-area">
              <button
                className="button"
                disabled={disabled}
                aria-pressed={t.drawing}
                onClick={() => t.patch({ drawing: !t.drawing })}
              >
                {tr(t.drawing ? "Finish area" : "Draw search area")}
              </button>
              <button
                className="button"
                disabled={disabled}
                onClick={() => patchConfig({ area: [] })}
              >
                {tr("Clear area")}
              </button>
            </div>
            <span className="small">
              {t.area.length} {tr("points")}
            </span>
            {number("Lane spacing (m)", "laneSpacing", 1.5)}
            <label>
              <input
                type="checkbox"
                checked={t.returnHome}
                disabled={disabled}
                onChange={(e) => patchConfig({ returnHome: e.target.checked })}
              />{" "}
              {tr("Return to start")}
            </label>
          </>
        )}
        {t.behaviour === "rendezvous" && (
          <>
            <label className="swarm-field">
              {tr("Mode")}
              <select
                value={t.meetMode}
                disabled={disabled}
                onChange={(e) =>
                  patchConfig({
                    meetMode: e.target.value as "meet" | "surround",
                  })
                }
              >
                <option value="meet">{tr("Meet")}</option>
                <option value="surround">{tr("Surround")}</option>
              </select>
            </label>
            {t.meetMode === "surround" && number("Radius (m)", "radius", 2)}
            {t.meetMode === "meet" && (
              <>
                <p className="small muted">
                  {tr(
                    "Click waypoints in order. The robots pass each one side by side and stop at the last.",
                  )}
                </p>
                <div className="team-area">
                  <span className="small">
                    {meetWaypoints(t).length} {tr("waypoints")}
                  </span>
                  <button
                    className="button"
                    disabled={disabled || !t.target}
                    onClick={() => {
                      dropSwarmWaypoint();
                      t.patch({ routes: [] });
                    }}
                  >
                    {tr("Remove last waypoint")}
                  </button>
                  <button
                    className="button"
                    disabled={disabled || !t.target}
                    onClick={() =>
                      patchConfig({ waypoints: [], target: undefined })
                    }
                  >
                    {tr("Clear waypoints")}
                  </button>
                </div>
              </>
            )}
          </>
        )}
        {t.behaviour === "follow" && (
          <>
            <label className="swarm-field">
              {tr("Leader")}
              <select
                disabled={disabled}
                value={t.leaderId}
                onChange={(e) => patchConfig({ leaderId: e.target.value })}
              >
                <option value="">{tr("Choose leader")}</option>
                {t.ids.map((id) => (
                  <option key={id} value={id}>
                    {backend.registry[id]?.displayName || id}
                  </option>
                ))}
              </select>
            </label>
            <div
              className="swarm-behaviours"
              role="radiogroup"
              aria-label={tr("Leader option")}
            >
              {(
                [
                  ["manual", "Manual"],
                  ["mission", "Mission"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  className="button"
                  role="radio"
                  aria-checked={t.leaderMode === mode}
                  disabled={disabled}
                  onClick={() => patchConfig({ leaderMode: mode })}
                >
                  {t.leaderMode === mode && <Check size={16} aria-hidden />}
                  {tr(label)}
                </button>
              ))}
            </div>
            {t.leaderMode === "manual" && !t.running && (
              <p className="small muted">
                {tr(
                  "After Start swarm, the leader's control pad appears below. Arm the leader first (RC or Control).",
                )}
              </p>
            )}
            {number("Follow distance (m)", "followDistance", 2)}
          </>
        )}
        {number("Speed (m/s)", "speed", 0.05, 0.25)}
        {(t.behaviour === "formation" || t.behaviour === "rendezvous") && (
          <p className="small">
            {tr("Click a target on the map.")}{" "}
            {t.target?.map((p) => p.toFixed(6)).join(", ")}
          </p>
        )}
      </section>
      <section className="panel-card">
        {!t.running && leaderBlock && (
          <p className="backend-error" role="status">
            {tr(leaderBlock)}
          </p>
        )}
        {!t.running && preview.reason && (
          <p className="backend-error" role="status">
            {tr(preview.reason)}
          </p>
        )}
        {error && (
          <p className="backend-error" role="alert">
            {tr(error)}
          </p>
        )}
        <button
          className="button primary"
          disabled={disabled || !preview.plan || t.drawing || !!leaderBlock}
          onClick={() => {
            setError("");
            check.setManual([false, false]);
            const up = uploads[0];
            setConfirm(
              preview.plan &&
                (missionLeader && up
                  ? {
                      ...preview.plan,
                      config: {
                        ...preview.plan.config,
                        leaderMission: {
                          missionId: up.missionId,
                          version: up.version,
                        },
                      },
                    }
                  : preview.plan),
            );
          }}
        >
          {tr("Start swarm")}
        </button>
      </section>
      {pad && !commander && selectedId === t.leaderId && (
        <section className="panel-card" aria-label={tr("Leader control")}>
          <h3>
            {tr("Leader control")}:{" "}
            {backend.registry[t.leaderId]?.displayName || t.leaderId}
          </h3>
          <TeleopPanel
            robotId={t.leaderId}
            permitted={teleopSafe(t.leaderId)}
            canStop
            onStop={() => void sendStop([t.leaderId]).catch(() => undefined)}
          />
          <DrivePad robotId={t.leaderId} />
        </section>
      )}
      {t.running && <SeparationPanel />}
      <section aria-label={tr("Robot status")} aria-live="polite">
        {t.ids.map((id) => (
          <div className="team-card" key={id}>
            <strong>{backend.registry[id]?.displayName || id}</strong>
            <span>{tr(t.statuses[id] ?? "Ready")}</span>
            {shown.find((r) => r.id === id) && (
              <small>
                {shown.find((r) => r.id === id)!.distanceM.toFixed(1)} m
              </small>
            )}
          </div>
        ))}
      </section>
      <details open>
        <summary>{tr("Swarm events")}</summary>
        <ol className="swarm-events">
          {t.events.slice(-10).map((e, i) => (
            <li key={`${e.at}-${i}`}>
              <time>{new Date(e.at).toLocaleTimeString()}</time>{" "}
              {backend.registry[e.id]?.displayName || e.id}: {tr(e.step)}
              {e.detail &&
                !["Plan accepted", "Mission started"].includes(e.step) && (
                  <small>{tr(e.detail)}</small>
                )}
            </li>
          ))}
        </ol>
      </details>
      {confirm && (
        <Modal
          title={tr("Confirm swarm plan")}
          onClose={() => setConfirm(undefined)}
        >
          <p>
            {tr(selected.label)} · {confirm.config.speed.toFixed(2)} m/s
          </p>
          <p>
            {tr("Spacing (m)")}: {confirm.config.spacing} ·{" "}
            {tr("Lane spacing (m)")}: {confirm.config.laneSpacing} ·{" "}
            {tr("Radius (m)")}: {confirm.config.radius} ·{" "}
            {tr("Follow distance (m)")}: {confirm.config.followDistance}
          </p>
          {confirm.config.target && (
            <p>
              {tr("Goal")}:{" "}
              {confirm.config.target.map((p) => p.toFixed(6)).join(", ")}
            </p>
          )}
          {confirm.config.behaviour === "coverage" && (
            <p>
              {tr("Return to start")}:{" "}
              {tr(confirm.config.returnHome ? "Yes" : "No")} ·{" "}
              {confirm.config.area.length} {tr("points")}
            </p>
          )}
          {confirm.config.behaviour === "follow" && (
            <p>
              {tr("Leader")}:{" "}
              {backend.registry[confirm.config.leaderId]?.displayName ||
                confirm.config.leaderId}{" "}
              ·{" "}
              {tr(
                confirm.config.leaderMode === "mission" ? "Mission" : "Manual",
              )}
              {confirm.config.leaderMission &&
                ` ${confirm.config.leaderMission.missionId} v${confirm.config.leaderMission.version}`}
            </p>
          )}
          <ul>
            {confirm.routes.map((r) => (
              <li key={r.id}>
                {backend.registry[r.id]?.displayName || r.id}:{" "}
                {r.distanceM.toFixed(1)} m ·{" "}
                {r.lanes !== undefined && (
                  <>
                    {r.lanes} {tr("lane legs")} ·{" "}
                  </>
                )}
                {tr("Goal")}:{" "}
                {r.path
                  .at(-1)
                  ?.map((p) => p.toFixed(6))
                  .join(", ")}
              </li>
            ))}
          </ul>
          <p>
            {tr(
              "Starting may arm the robots and begin motion. Confirm only when the area is clear.",
            )}
          </p>
          <StartChecklist ids={[...t.ids, ...t.scoutIds]} check={check} />
          <footer>
            <button className="button" onClick={() => setConfirm(undefined)}>
              {tr("Cancel")}
            </button>
            <HoldButton
              disabled={!check.ready}
              onConfirm={() => {
                const plan = confirm;
                setConfirm(undefined);
                const fail = (e: unknown) =>
                  setError(String(e instanceof Error ? e.message : e));
                const run = startSwarm(plan);
                // The swarm promise ends with the run: scouts take off alongside it, only if it started.
                if (useSwarm.getState().running)
                  void startScout(plan.config).catch(fail);
                void run.catch(fail);
              }}
            >
              {tr("Confirm start swarm")}
            </HoldButton>
          </footer>
        </Modal>
      )}
    </div>
  );
}
