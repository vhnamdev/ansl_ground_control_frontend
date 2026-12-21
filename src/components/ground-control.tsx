"use client";
import { useFleet, useBackend, useVisibleAlerts } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  LayoutDashboard,
  Navigation,
  Users,
  Route,
  CarFront,
  Bell,
  Settings,
  HelpCircle,
  ChevronRight,
  Command,
  Search,
  Radio,
  ArrowUpRight,
  ShieldCheck,
  Clock3,
  Play,
  Pause,
  Menu,
  Map as MapIcon,
  Satellite,
  Info,
  Signal,
  Expand,
  Database,
  RotateCcw,
  UserCog,
} from "lucide-react";
import { useGcs, pathSection, SECTION_PATH, type Section } from "@/lib/store";
import { SwarmIndoorMap } from "./swarm-indoor-map";
import { useSwarm } from "@/lib/swarm-store";
import { useTeam } from "@/lib/team-store";
import { SwarmStopButton, TeamStopButton } from "./backend/stop-buttons";
import { PlanSheet } from "./plan-sheet";
import { GlobalStop } from "./backend/global-stop";
import { RobotStatusStrip } from "./backend/robot-status-strip";
import { ViewSwitch } from "./backend/view-switch";
import { StageStrip } from "./backend/stage-strip";
import { useViewMode } from "@/lib/view-mode";
import { routeDistance } from "@/lib/fleet";
import { FleetPanel } from "./fleet-panel";
import { EventsPanel } from "./events-panel";
import { BackendRuntime } from "./backend/runtime";
import { oidc } from "@/lib/backend/auth";
import { BackendConnection } from "./backend/connection";
import {
  BackendAlerts,
  BackendEvents,
  BackendOverview,
  BackendControl,
} from "./backend/panels";
import { AppearanceControls } from "./preferences";
import { Badge, VehicleIcon, Modal } from "./ui";
import { Toaster } from "./toaster";
import { notify, toast } from "@/lib/toast";

// Section-only views load when their section opens; the shell, map and safety stop buttons stay eager.
const UsersView = dynamic(() =>
  import("./backend/users").then((m) => m.UsersView),
);
const MissionPlanner = dynamic(() =>
  import("./mission-planner").then((m) => m.MissionPlanner),
);
const Overview = dynamic(() =>
  import("./workspace-views").then((m) => m.Overview),
);
const RobotRegistry = dynamic(() =>
  import("./workspace-views").then((m) => m.RobotRegistry),
);
const AlertsView = dynamic(() =>
  import("./workspace-views").then((m) => m.AlertsView),
);
const SettingsView = dynamic(() =>
  import("./workspace-views").then((m) => m.SettingsView),
);
const BackendMissionPlanner = dynamic(() =>
  import("./backend/missions").then((m) => m.BackendMissionPlanner),
);
const FleetMissions = dynamic(() =>
  import("./backend/fleet-missions").then((m) => m.FleetMissions),
);
const RobotConnectionDialog = dynamic(() =>
  import("./robot-connection").then((m) => m.RobotConnectionDialog),
);
const ReplayPage = dynamic(() =>
  import("./replay-page").then((m) => m.ReplayPage),
);
const SwarmPanel = dynamic(() =>
  import("./backend/swarm").then((m) => m.SwarmPanel),
);
const TeamPanel = dynamic(() =>
  import("./backend/team").then((m) => m.TeamPanel),
);
const Onboarding = dynamic(() =>
  import("./onboarding").then((m) => m.Onboarding),
);

const OperationsMap = dynamic(() => import("./operations-map"), {
  ssr: false,
  loading: () => (
    <div className="map-loading">
      <MapIcon size={24} />
      <span>Preparing your workspace…</span>
    </div>
  ),
});

const navigation = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "operations", label: "Single robot", icon: Navigation },
  { id: "missions", label: "Missions", icon: Route },
  { id: "team", label: "Multi-robot", icon: Users },
  { id: "robots", label: "Robots", icon: CarFront },
  { id: "alerts", label: "Alerts & audit", icon: Bell },
  { id: "users", label: "Users", icon: Users },
  { id: "replay", label: "Replay", icon: Database },
] as const;

const railLabel: Partial<Record<string, string>> = {
  alerts: "Alerts",
  replay: "Replay",
};

const titles: Record<
  Section,
  { eyebrow: string; title: string; description: string }
> = {
  overview: {
    eyebrow: "WORKSPACE",
    title: "Overview",
    description: "Status of every robot you can see.",
  },
  operations: {
    eyebrow: "OPERATIONS CENTER",
    title: "Single robot",
    description: "Watch one robot, drive it by hand or run its mission",
  },
  missions: {
    eyebrow: "MISSION WORKSPACE",
    title: "Mission planning",
    description:
      "Draw the route, check it, upload it to the robot, then start it.",
  },
  team: {
    eyebrow: "TEAM OPERATIONS",
    title: "Multi-robot",
    description:
      "Pick robots and roles, draw the search area and command the team.",
  },
  swarm: {
    eyebrow: "SWARM OPERATIONS",
    title: "Multi-robot",
    description: "Matching robots, one shared goal.",
  },
  robots: {
    eyebrow: "FLEET MANAGEMENT",
    title: "Robot registry",
    description: "Add a robot, share it, or open its connection settings.",
  },
  alerts: {
    eyebrow: "WORKSPACE INTELLIGENCE",
    title: "Alerts & audit",
    description: "What needs attention now, and who did what.",
  },
  users: {
    eyebrow: "ADMINISTRATION",
    title: "Accounts",
    description: "Who can see and drive which robots starts here.",
  },
  replay: {
    eyebrow: "HISTORICAL ANALYSIS",
    title: "Replay",
    description: "Review recorded telemetry and robot behavior.",
  },
  settings: {
    eyebrow: "ADMINISTRATION",
    title: "Workspace settings",
    description: "Language, theme and display preferences.",
  },
};

/** Own state so the 1 Hz tick re-renders only this span, not the shell. */
function UtcClock() {
  const [clock, setClock] = useState("—:—:—");
  useEffect(() => {
    const update = () =>
      setClock(new Date().toLocaleTimeString("en-GB", { timeZone: "UTC" }));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, []);
  return <>{clock}</>;
}
export function GroundControl() {
  const tr = useI18n();
  const robots = useFleet();
  const backendMode = useBackend((s) => s.mode) === "backend";
  const backendAlerts = useVisibleAlerts();
  const backendError = useBackend((s) => s.error);
  const snapshots = useBackend((s) => s.snapshots);
  const principal = useBackend((s) => s.principal);
  const sessionExpired = useBackend((s) => s.sessionExpired);
  const canManageUsers =
    backendMode && !!principal?.permissions.includes("user.manage");
  const api = useBackend((s) => s.api);
  const [pendingResets, setPendingResets] = useState(0);
  useEffect(() => {
    if (!canManageUsers || !api) return;
    let live = true;
    const poll = () =>
      api.users
        .listPasswordResetRequests({})
        .then((result) => {
          if (live) setPendingResets(result.requests.length);
        })
        .catch(() => {});
    void poll();
    const timer = setInterval(poll, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [canManageUsers, api]);

  const swarmRunning = useSwarm((s) => s.running);
  const teamStarted = useTeam((s) => s.started);
  const swarmView = useSwarm((s) => s.view);
  const router = useRouter();
  const pathname = usePathname();
  // URL wins: the section is derived from the path and mirrored into the store.
  const section = pathSection(pathname) ?? "operations";
  const setSection = useGcs((s) => s.setSection);
  useEffect(() => {
    useGcs.setState({ navigate: (path) => router.push(path) });
    return () => {
      useGcs.setState({ navigate: null });
    };
  }, [router]);
  // No users permission (once the principal is known): leave the Users URL.
  const usersDenied =
    section === "users" && !canManageUsers && !(backendMode && !principal);
  useEffect(() => {
    if (usersDenied) router.replace(SECTION_PATH.operations);
  }, [usersDenied, router]);
  // Tab lock on direct URL/Back/Forward: follow the running mode.
  useEffect(() => {
    if (section === "team" && swarmRunning) router.replace(SECTION_PATH.swarm);
    else if (section === "swarm" && teamStarted && !swarmRunning)
      router.replace(SECTION_PATH.team);
  }, [section, swarmRunning, teamStarted, router]);
  useEffect(() => {
    useGcs.getState().syncSection(section);
  }, [section]);
  const [view] = useViewMode();
  const selectedId = useGcs((s) => s.selectedId);
  const selectRobot = useGcs((s) => s.selectRobot);
  const simulation = useGcs((s) => s.simulation);
  const setSimulation = useGcs((s) => s.setSimulation);
  const tick = useGcs((s) => s.tick);
  const refresh = useGcs((s) => s.settings.refresh);
  const events = useGcs((s) => s.events);
  const acknowledged = useGcs((s) => s.acknowledged);
  const missionState = useGcs((s) => s.missionState);
  const missionName = useGcs((s) => s.missionName);
  const waypoints = useGcs((s) => s.waypoints);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [help, setHelp] = useState(false);
  const [mobileFleet, setMobileFleet] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [missionSeconds, setMissionSeconds] = useState(0);
  const [userMenu, setUserMenu] = useState(false);
  const [tourReplay, setTourReplay] = useState(0);
  const robot = robots.find((r) => r.id === selectedId) ?? robots[0];
  const mockAttention = events.filter(
    (e) => e.severity === "warning" && !acknowledged.includes(e.id),
  ).length;
  const attention = backendMode
    ? backendAlerts.filter((a) => a.state === 1).length
    : mockAttention;
  useEffect(() => {
    if (backendMode) return;
    const id = setInterval(() => useGcs.getState().step(), refresh * 1000);
    return () => clearInterval(id);
  }, [refresh, backendMode]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing =
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
        target.isContentEditable;
      if (
        ((e.metaKey || e.ctrlKey) && e.key === "k") ||
        (e.key === "/" && !typing)
      ) {
        e.preventDefault();
        setSearchOpen(true);
      }
      if (e.key === "Escape") {
        setSearchOpen(false);
        setHelp(false);
        setMobileFleet(false);
        setFullscreen(false);
        setUserMenu(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (missionState !== "running" || !simulation) return;
    const timer = setInterval(() => setMissionSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [missionState, simulation]);
  const missionDuration = Math.max(20, waypoints.length * 12);
  const progress = Math.min(
    100,
    Math.round((missionSeconds / missionDuration) * 100),
  );
  useEffect(() => {
    if (missionState === "running" && progress >= 100) {
      useGcs.getState().setMissionState("completed");
      useGcs
        .getState()
        .addEvent("Simulated mission completed", "ATLAS", "success");
    }
  }, [progress, missionState]);
  useEffect(() => {
    if (missionState === "draft" || missionState === "validated") {
      const id = setTimeout(() => setMissionSeconds(0), 0);
      return () => clearTimeout(id);
    }
  }, [missionState]);
  const title = titles[section];
  const multi = section === "team" || section === "swarm";
  const onRail = (id: string) =>
    section === id || (id === "team" && section === "swarm");
  const isMap =
    section === "operations" ||
    section === "missions" ||
    section === "team" ||
    section === "swarm";
  const planMap =
    section === "missions" || section === "team" || section === "swarm";
  const missionExtras = (
    <>
      {section === "missions" &&
        (backendMode ? (
          <div className="mission-progress">
            <Route size={17} />
            <div>
              <span className="mini-label">{tr("Robot mission state")}</span>
              <p className="small">
                {snapshots[robot!.id]?.state?.mission?.missionId
                  ? `${snapshots[robot!.id].state!.mission!.missionId} · ${snapshots[robot!.id].state!.mission!.currentIndex} / ${snapshots[robot!.id].state!.mission!.totalItems}`
                  : tr("No robot mission reported")}
              </p>
            </div>
          </div>
        ) : (
          <div className="mission-progress">
            <span className="mission-icon">
              <Route size={17} />
            </span>
            <div className="mission-progress-name">
              <span>
                {missionState === "running" || missionState === "paused"
                  ? tr("SIMULATED MISSION")
                  : tr("SELECTED MISSION")}
              </span>
              <strong>
                {missionName || "Untitled mission"}
                <Badge>
                  {missionState === "running"
                    ? tr("RUNNING")
                    : missionState === "paused"
                      ? tr("PAUSED")
                      : missionState === "completed"
                        ? tr("COMPLETED")
                        : tr("PREVIEW")}
                </Badge>
              </strong>
            </div>
            <div className="progress-track">
              <div>
                <span>
                  {missionState === "running" ||
                  missionState === "paused" ||
                  missionState === "completed"
                    ? tr(
                        `${Math.min(waypoints.length, Math.floor((progress / 100) * waypoints.length))} / ${waypoints.length} waypoints`,
                      )
                    : tr(`${waypoints.length} waypoints`)}
                </span>
                <b>
                  {missionState === "running" ||
                  missionState === "paused" ||
                  missionState === "completed"
                    ? tr(`${progress}%`)
                    : tr("Draft")}
                </b>
              </div>
              <div className="progress-bar">
                <span
                  style={{
                    width: `${missionState === "running" || missionState === "paused" || missionState === "completed" ? progress : 0}%`,
                  }}
                />
              </div>
            </div>
            <span className="mission-distance">
              {Math.round(routeDistance(waypoints))}
              {tr("m")}
              <small>{tr("total distance")}</small>
            </span>
            <button
              className="icon-button"
              aria-label={tr("Edit mission")}
              onClick={() => {
                setFullscreen(false);
                setSection("missions");
              }}
            >
              <ArrowUpRight size={16} />
            </button>
          </div>
        ))}
      {section === "missions" &&
        (backendMode ? <BackendEvents /> : <EventsPanel />)}
    </>
  );
  return (
    <div
      className={`app-shell ${section === "operations" ? "live-operations" : ""} ${planMap ? "plan-map" : ""} ${fullscreen ? "workspace-fullscreen" : ""}`}
    >
      <BackendRuntime />
      <header className="topbar">
        <Link
          href="/single-robot"
          className="brand"
          aria-label={tr("ANSL Ground Control home")}
        >
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <path d="m3 25 11-21h5l10 21h-8l-5-11-6 11Z" fill="currentColor" />
            <path d="M13 23h7v4h-7z" fill="currentColor" />
          </svg>
          <strong>
            {tr("ANSL")}
            <span>{tr("GROUND CONTROL")}</span>
          </strong>
        </Link>
        <span className="top-divider" />
        <GlobalStop />
        <ViewSwitch />
        <StageStrip />
        <RobotStatusStrip />
        <div className="topbar-right">
          <AppearanceControls />
          <button
            aria-label={tr("Search robots and pages")}
            className="global-search"
            onClick={() => setSearchOpen(true)}
          >
            <Search size={14} />
            <span>{tr("Search anything…")}</span>
            <kbd>
              <Command size={10} />
              {tr("K")}
            </kbd>
          </button>
          <BackendConnection />
          <span className="clock mono">
            <UtcClock />
            <small>{tr("UTC")}</small>
          </span>
          <span className="top-divider" />
          <button
            className="notification-button"
            aria-label={tr("Open alerts")}
            onClick={() => setSection("alerts")}
          >
            <Bell size={17} />
            {attention > 0 && <i />}
          </button>
          <div className="user-menu-wrap">
            <button
              className="user-avatar"
              onClick={() => setUserMenu((value) => !value)}
              title={tr("User menu")}
              aria-label={tr("Open user menu")}
              aria-expanded={userMenu}
              aria-haspopup="menu"
            >
              {principal
                ? principal.username.slice(0, 2).toUpperCase()
                : tr("HN")}
            </button>
            {userMenu && (
              <div className="user-menu" role="menu">
                <button
                  role="menuitem"
                  onClick={() => {
                    setSection("settings");
                    setUserMenu(false);
                  }}
                >
                  <UserCog size={14} />
                  {tr("Workspace preferences")}
                </button>
                {principal && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      setTourReplay((value) => value + 1);
                      setUserMenu(false);
                    }}
                  >
                    <RotateCcw size={14} />
                    {tr("Show tour again")}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>
      <nav className="nav-rail" aria-label={tr("Main navigation")}>
        <div className="rail-main">
          {navigation
            .filter(({ id }) => id !== "users" || canManageUsers)
            .map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                title={tr(label)}
                aria-label={tr(label)}
                aria-current={onRail(id) ? "page" : undefined}
                className={onRail(id) ? "selected" : ""}
                data-tour={id === "missions" ? "missions" : undefined}
                onClick={() =>
                  setSection(
                    id === "team" && (section === "swarm" || swarmRunning)
                      ? "swarm"
                      : id,
                  )
                }
              >
                <Icon size={21} />
                {((id === "alerts" && attention > 0) ||
                  (id === "users" && pendingResets > 0)) && (
                  <span className="rail-notification" />
                )}
                <span className="rail-label">{tr(railLabel[id] ?? label)}</span>
              </button>
            ))}
        </div>
        <div className="rail-bottom">
          <button
            aria-label={tr("Help and shortcuts")}
            title={tr("Help and shortcuts")}
            onClick={() => setHelp(true)}
          >
            <HelpCircle size={20} />
          </button>
          <button
            aria-label={tr("Settings")}
            title={tr("Settings")}
            className={section === "settings" ? "selected" : ""}
            onClick={() => setSection("settings")}
          >
            <Settings size={20} />
          </button>
          <span className="rail-avatar">{tr("A")}</span>
        </div>
      </nav>
      <div className={`fleet-wrapper ${mobileFleet ? "open" : ""}`}>
        <FleetPanel />
      </div>
      {mobileFleet && (
        <button
          className="mobile-scrim"
          aria-label={tr("Close fleet")}
          onClick={() => setMobileFleet(false)}
        />
      )}
      <main className="main-workspace">
        <div className="page-heading">
          <div>
            <span className="eyebrow">
              {tr(title.eyebrow)}
              <span className="eyebrow-line" />
            </span>
            <h1>{tr(title.title)}</h1>
            {title.description && <p>{tr(title.description)}</p>}
          </div>
          <div className="heading-actions">
            <button
              className="button fleet-mobile-toggle"
              onClick={() => setMobileFleet(true)}
            >
              <Menu size={15} />
              {tr("Fleet")}
            </button>
            {!backendMode && (
              <span className="workspace-live">
                <span className={`dot ${simulation ? "green" : "amber"}`} />
                {simulation
                  ? tr("Simulation running")
                  : tr("Simulation paused")}
              </span>
            )}
            {!backendMode && (
              <button
                className="button"
                onClick={() => {
                  setSimulation(!simulation);
                  toast.info(
                    simulation
                      ? "Mock telemetry paused."
                      : "Mock telemetry resumed.",
                  );
                }}
              >
                {simulation ? <Pause size={13} /> : <Play size={13} />}
                <span>{simulation ? tr("Pause") : tr("Resume")}</span>
              </button>
            )}
            {section === "operations" && (
              <button
                className="button primary"
                onClick={() => {
                  setFullscreen(false);
                  setSection("missions");
                }}
              >
                <Route size={14} />
                {tr("Plan mission")}
                <ArrowUpRight size={13} />
              </button>
            )}
          </div>
        </div>
        {backendMode && sessionExpired && (
          <div className="backend-error" role="alert">
            {tr("Your session expired. Live data has stopped.")}{" "}
            <button
              className="button"
              onClick={() => {
                sessionStorage.setItem(
                  "ansl-pending-api-url",
                  useBackend.getState().apiUrl,
                );
                void oidc().signinRedirect();
              }}
            >
              {tr("Sign in again")}
            </button>
          </div>
        )}
        {backendMode && backendError && !sessionExpired && (
          <div className="backend-error" role="alert">
            {backendError}
          </div>
        )}
        {section === "overview" && (
          <div className="stats-strip">
            <div className="stat-card">
              <div>
                <span>{tr("Robots online")}</span>
                <Radio size={15} />
              </div>
              <strong>
                {String(
                  robots.filter((r) => r.status === "online").length,
                ).padStart(2, "0")}
                <span>/ {String(robots.length).padStart(2, "0")}</span>
                <Badge tone="green">
                  {robots.filter((r) => r.status === "online").length}
                  {tr("CONNECTED")}
                </Badge>
              </strong>
              <footer>
                <span className="dot green" />
                {tr("UGV, USV, and UAV platforms")}
              </footer>
            </div>
            <div className="stat-card">
              <div>
                <span>{tr("Active missions")}</span>
                <Route size={15} />
              </div>
              <strong>
                {backendMode
                  ? Object.values(snapshots)
                      .filter((s) => s.state?.mission?.state === 3)
                      .length.toString()
                      .padStart(2, "0")
                  : missionState === "running"
                    ? "03"
                    : "02"}
                <span>{tr("missions")}</span>
                <span className="stat-mini-route">⌁⌁⌁</span>
              </strong>
              <footer>
                {backendMode
                  ? tr("Robot-reported mission progress")
                  : missionState === "running"
                    ? missionName
                    : tr("Campus patrol · Water quality survey")}
              </footer>
            </div>
            <div className="stat-card">
              <div>
                <span>
                  {tr(backendMode ? "Fleet connectivity" : "Fleet health")}
                </span>
                <ShieldCheck size={15} />
              </div>
              <strong>
                {backendMode
                  ? robots.length
                    ? (
                        (robots.filter((r) => r.status === "online").length /
                          robots.length) *
                        100
                      ).toFixed(1)
                    : "—"
                  : "98.2"}
                <span>%</span>
                {!backendMode && (
                  <svg className="stat-spark" viewBox="0 0 100 28">
                    <path
                      d="m0 24 9-4 8 2 9-9 9 3 9-5 9 2 9-9 8 3 10-5 10 1"
                      fill="none"
                      stroke="#b5ed75"
                      strokeWidth="1.6"
                    />
                  </svg>
                )}
              </strong>
              <footer>
                {tr(backendMode ? "Online / total" : "Nominal")}
                <span className="stat-positive">
                  {tr(backendMode ? "Live data" : "Simulated metrics")}
                </span>
              </footer>
            </div>
            <div className="stat-card">
              <div>
                <span>{tr("Needs attention")}</span>
                <Bell size={15} />
              </div>
              <strong className={attention ? "warning-text" : ""}>
                {attention.toString().padStart(2, "0")}
                <span>{attention === 1 ? tr("alert") : tr("alerts")}</span>
                <button
                  className="stat-link"
                  aria-label={tr("Review alerts")}
                  onClick={() => setSection("alerts")}
                >
                  <ArrowUpRight size={17} />
                </button>
              </strong>
              <footer>
                <span className={`dot ${attention ? "amber" : "green"}`} />
                {attention
                  ? tr(
                      backendMode
                        ? "Active backend alerts"
                        : "Telemetry freshness warning",
                    )
                  : tr("No pending warnings")}
              </footer>
            </div>
          </div>
        )}
        {isMap && backendMode && !robot ? (
          <div className="empty-state">
            <Radio />
            <h2>{tr("No visible robots")}</h2>
            <p>
              {tr(
                "Connect a backend or check your account groups and robot registry.",
              )}
            </p>
          </div>
        ) : isMap ? (
          <div
            className={`operations-layout ${multi ? "multi-layout" : ""} ${section === "missions" || section === "team" || section === "swarm" ? "planning-layout" : "live-map-layout"} ${fullscreen ? "map-expanded" : ""}`}
          >
            <div className="operations-center" data-tour="map">
              <div className="map-section-header">
                <div>
                  <MapIcon size={15} />
                  {multi ? (
                    <strong>{tr("Multi-robot")}</strong>
                  ) : section === "missions" ? (
                    <strong>{tr("Mission canvas")}</strong>
                  ) : (
                    <h1 className="live-map-title">{tr("Single robot")}</h1>
                  )}
                  {planMap && (
                    <span
                      className="map-help"
                      tabIndex={0}
                      role="img"
                      aria-label={tr(title.description)}
                      title={`${tr(title.title)}: ${tr(title.description)}`}
                    >
                      <Info size={14} />
                    </span>
                  )}
                  <span className="map-header-divider" />
                  <span>
                    {section === "missions"
                      ? `${tr(`${waypoints.length} waypoints`)}`
                      : `${tr(`${robots.length} robots in workspace`)}`}
                  </span>
                </div>
                <div>
                  {section === "swarm" && backendMode && <SwarmMapSwitch />}
                  {section === "team" && backendMode && (
                    <MapTypeSwitch types={["outdoor", "slam", "indoor"]} />
                  )}
                  {section === "operations" && (
                    <>
                      {backendMode && (
                        <MapTypeSwitch types={["outdoor", "indoor", "draw"]} />
                      )}
                      {!backendMode && (
                        <button
                          className="button"
                          onClick={() => setSimulation(!simulation)}
                        >
                          {simulation ? tr("Pause") : tr("Resume")}
                        </button>
                      )}
                      <button
                        className="button"
                        onClick={() => {
                          setFullscreen(false);
                          setSection("missions");
                        }}
                      >
                        {tr("Plan mission")}
                      </button>
                    </>
                  )}
                  <span className="map-health">
                    <Satellite size={12} />
                    {tr("WGS84")}
                  </span>
                  <button
                    className="icon-button"
                    onClick={() => setFullscreen(!fullscreen)}
                    aria-label={tr(
                      fullscreen ? "Exit fullscreen" : "Fullscreen map",
                    )}
                  >
                    <Expand size={14} />
                  </button>
                </div>
              </div>
              {section === "swarm" && swarmView === "indoor" ? (
                <SwarmIndoorMap />
              ) : (
                <OperationsMap
                  key={`${backendMode ? "backend" : "mock"}-${section === "swarm" ? "swarm" : "main"}`}
                  fullscreen={fullscreen}
                  workspace={section === "operations"}
                  team={section === "team"}
                  swarm={section === "swarm"}
                  planning={
                    section === "missions" &&
                    missionState !== "running" &&
                    missionState !== "paused"
                  }
                />
              )}
            </div>
            {planMap ? (
              <PlanSheet>
                {missionExtras}
                {multi ? (
                  <div className="mission-sidebar multi-sidebar">
                    <div className="multi-tabs" role="tablist">
                      {(["team", "swarm"] as const).map((id) => {
                        const blocked =
                          section !== id &&
                          (id === "swarm" ? teamStarted : swarmRunning);
                        return (
                          <button
                            key={id}
                            type="button"
                            role="tab"
                            id={`multi-tab-${id}`}
                            aria-controls="multi-panel"
                            aria-selected={section === id}
                            disabled={blocked}
                            title={
                              blocked
                                ? tr(
                                    id === "swarm"
                                      ? "Stop the running team first"
                                      : "Stop the running swarm first",
                                  )
                                : undefined
                            }
                            onClick={() => setSection(id)}
                          >
                            {tr(id === "team" ? "Team" : "Swarm")}
                          </button>
                        );
                      })}
                    </div>
                    <div
                      id="multi-panel"
                      role="tabpanel"
                      aria-labelledby={`multi-tab-${section}`}
                    >
                      {section === "swarm" ? (
                        <SwarmPanel />
                      ) : backendMode ? (
                        <TeamPanel />
                      ) : (
                        <p className="team-panel">
                          {tr("The Team page needs a connected backend.")}
                        </p>
                      )}
                    </div>
                  </div>
                ) : section === "missions" ? (
                  backendMode ? (
                    <div className="mission-sidebar">
                      {view === "operator" && (
                        <BackendControl
                          robotId={robot!.id}
                          missionControls={false}
                        />
                      )}
                      <FleetMissions />
                      <BackendMissionPlanner
                        key={robot!.id}
                        robot={robot!}
                        notify={notify}
                      />
                    </div>
                  ) : (
                    <MissionPlanner notify={notify} />
                  )
                ) : null}
              </PlanSheet>
            ) : null}
          </div>
        ) : section === "overview" ? (
          backendMode ? (
            <BackendOverview />
          ) : (
            <Overview />
          )
        ) : section === "robots" ? (
          <RobotRegistry />
        ) : section === "users" ? (
          canManageUsers ? (
            <UsersView />
          ) : null
        ) : section === "replay" ? (
          <ReplayPage />
        ) : section === "alerts" ? (
          backendMode ? (
            <BackendAlerts />
          ) : (
            <AlertsView />
          )
        ) : (
          <SettingsView notify={notify} />
        )}
        <footer className="workspace-footer">
          <span>
            <ShieldCheck size={12} />
            {tr("Self-host ready")}
            <span className="footer-dot">·</span>
            {tr(backendMode ? "Signed in" : "Demo data")}
          </span>
          <span>
            <Signal size={12} />
            {backendMode
              ? (principal?.username ?? tr("Sign in required"))
              : tr("Local simulator")}
            <span className="footer-dot">·</span>
            <Clock3 size={12} />
            {backendMode
              ? tr("Live data")
              : simulation
                ? tr(`${tick} frames sampled`)
                : tr("Updates paused")}
            <span className="footer-dot">·</span>
            <span className="footer-brand">{tr("ANSL GROUND CONTROL")}</span>
          </span>
        </footer>
      </main>
      <RobotConnectionDialog notify={notify} />
      <Onboarding replayKey={tourReplay} />
      <Toaster />
      {backendMode && <TeamStopButton />}
      {(section === "swarm" || swarmRunning) && <SwarmStopButton />}
      {searchOpen && (
        <Modal
          title={tr("Find your next destination")}
          onClose={() => setSearchOpen(false)}
        >
          <label className="search command-search">
            <Search size={17} />
            <input
              autoFocus
              placeholder={tr("Search robots or pages…")}
              aria-label={tr("Global search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <kbd>{tr("ESC")}</kbd>
          </label>
          <div className="command-results">
            <span className="mini-label">{tr("ROBOTS")}</span>
            {robots
              .filter((r) =>
                `${r.name} ${r.id}`
                  .toLowerCase()
                  .includes(search.toLowerCase()),
              )
              .map((r) => (
                <button
                  key={r.id}
                  onClick={() => {
                    selectRobot(r.id);
                    setSection("operations");
                    setSearchOpen(false);
                    setSearch("");
                  }}
                >
                  <VehicleIcon type={r.type} />
                  <b>{r.name}</b>
                  <span>{r.id}</span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            <span className="mini-label">{tr("PAGES")}</span>
            {navigation
              .filter(
                (n) =>
                  (n.id !== "users" || canManageUsers) &&
                  tr(n.label).toLowerCase().includes(search.toLowerCase()),
              )
              .map((n) => (
                <button
                  key={n.id}
                  onClick={() => {
                    setSection(n.id);
                    setSearchOpen(false);
                    setSearch("");
                  }}
                >
                  <n.icon size={17} />
                  <b>{tr(n.label)}</b>
                  <ChevronRight size={14} />
                </button>
              ))}
          </div>
        </Modal>
      )}
      {help && (
        <Modal
          title={tr("Welcome to ANSL Ground Control")}
          onClose={() => setHelp(false)}
        >
          <div className="modal-notice">
            <Radio />
            <div>
              <strong>{tr("Your multi-robot workspace")}</strong>
              <p>
                {tr(
                  "This frontend preview runs entirely on local mock data. Select a robot, explore the map, or plan a simulated mission.",
                )}
              </p>
            </div>
          </div>
          <div className="detail-row">
            <span>{tr("Search robots & pages")}</span>
            <kbd>{tr("Ctrl / ⌘ + K")}</kbd>
          </div>
          <div className="detail-row">
            <span>{tr("Quick search")}</span>
            <kbd>/</kbd>
          </div>
          <div className="detail-row">
            <span>{tr("Close a dialog")}</span>
            <kbd>{tr("Esc")}</kbd>
          </div>
          <div className="detail-row">
            <span>{tr("Move & zoom map")}</span>
            <span>{tr("Drag · scroll")}</span>
          </div>
          <p className="muted small">
            {tr(
              "Mission drafts and workspace settings are saved locally. Map geometry and camera scenes are synthetic fixtures. No physical robot is connected.",
            )}
          </p>
          <button
            className="button primary full"
            onClick={() => setHelp(false)}
          >
            {tr("Ready to explore")}
            <ArrowUpRight size={14} />
          </button>
        </Modal>
      )}
    </div>
  );
}

/** Outdoor / indoor switch for the live operations map. */
function SwarmMapSwitch() {
  const tr = useI18n();
  const view = useSwarm((s) => s.view);
  const running = useSwarm((s) => s.running);
  return (
    <div
      className="map-type-switch"
      role="radiogroup"
      aria-label={tr("Map type")}
    >
      {(["outdoor", "indoor"] as const).map((type) => (
        <button
          key={type}
          type="button"
          role="radio"
          aria-checked={view === type}
          disabled={running}
          onClick={() =>
            // Targets and areas are positions in one map's frame: switching clears them.
            useSwarm.getState().patch({
              view: type,
              target: undefined,
              area: [],
              drawing: false,
            })
          }
        >
          {tr(type === "outdoor" ? "Outdoor map" : "Indoor map")}
        </button>
      ))}
    </div>
  );
}

function MapTypeSwitch({
  types,
}: {
  types: readonly ("outdoor" | "slam" | "indoor" | "draw")[];
}) {
  const tr = useI18n();
  const mapType = useGcs((s) => s.mapType);
  const setMapType = useGcs((s) => s.setMapType);
  // A persisted "draw" has no tab here: show the satellite map as selected.
  const shown = types.includes(mapType) ? mapType : "outdoor";
  return (
    <div
      className="map-type-switch"
      role="radiogroup"
      aria-label={tr("Map type")}
    >
      {types.map((type) => (
        <button
          key={type}
          type="button"
          role="radio"
          aria-checked={shown === type}
          onClick={() => setMapType(type)}
        >
          {tr(
            type === "outdoor"
              ? "Outdoor map"
              : type === "slam"
                ? "SLAM"
                : type === "indoor"
                  ? "Indoor map"
                  : "Draw map",
          )}
        </button>
      ))}
    </div>
  );
}
