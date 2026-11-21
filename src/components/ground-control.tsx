"use client";
import { useFleet, useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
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
  ChevronDown,
  Command,
  Search,
  Radio,
  ArrowUpRight,
  ShieldCheck,
  Clock3,
  Check,
  X,
  Play,
  Pause,
  Menu,
  Map as MapIcon,
  Satellite,
  Signal,
  Expand,
} from "lucide-react";
import { useGcs, type Section } from "@/lib/store";
import { UsersView } from "./backend/users";
import { routeDistance } from "@/lib/fleet";
import { FleetPanel } from "./fleet-panel";
import { TelemetryPanel } from "./telemetry-panel";
import { EventsPanel } from "./events-panel";
import { MissionPlanner } from "./mission-planner";
import {
  Overview,
  RobotRegistry,
  AlertsView,
  SettingsView,
} from "./workspace-views";
import { BackendRuntime } from "./backend/runtime";
import { oidc } from "@/lib/backend/auth";
import { BackendConnection } from "./backend/connection";
import {
  BackendTelemetryPanel,
  BackendAlerts,
  BackendEvents,
  BackendOverview,
} from "./backend/panels";
import { BackendMissionPlanner } from "./backend/missions";
import { RobotConnectionDialog } from "./robot-connection";
import { AppearanceControls } from "./preferences";
import { Badge, VehicleIcon, Modal } from "./ui";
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
  { id: "operations", label: "Live operations", icon: Navigation },
  { id: "missions", label: "Missions", icon: Route },
  { id: "robots", label: "Robots", icon: CarFront },
  { id: "alerts", label: "Alerts & audit", icon: Bell },
  { id: "users", label: "Users", icon: Users },
] as const;
// Short labels shown under the rail icons (the full name stays in aria-label).
const railLabel: Partial<Record<string, string>> = {
  operations: "Control",
  alerts: "Alerts",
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
    title: "Live operations",
    description:
      "Pick a robot on the map or in the list to see it and take control.",
  },
  missions: {
    eyebrow: "MISSION WORKSPACE",
    title: "Mission planning",
    description:
      "Draw the route, check it, upload it to the robot, then start it.",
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
  settings: {
    eyebrow: "ADMINISTRATION",
    title: "Workspace settings",
    description: "Language, theme and display preferences.",
  },
};
export function GroundControl() {
  const tr = useI18n();
  const robots = useFleet();
  const backendMode = useBackend((s) => s.mode) === "backend";
  const backendAlerts = useBackend((s) => s.alerts);
  const backendError = useBackend((s) => s.error);
  const snapshots = useBackend((s) => s.snapshots);
  const principal = useBackend((s) => s.principal);
  const sessionExpired = useBackend((s) => s.sessionExpired);
  // Admin accounts only, and only against a real backend.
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
        .then((r) => live && setPendingResets(r.requests.length))
        .catch(() => {});
    void poll();
    const t = setInterval(poll, 30_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [canManageUsers, api]);
  const section = useGcs((s) => s.section);
  const setSection = useGcs((s) => s.setSection);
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
  const [clock, setClock] = useState("—:—:—");
  const [toast, setToast] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [help, setHelp] = useState(false);
  const [mobileFleet, setMobileFleet] = useState(false);
  const [fullMap, setFullMap] = useState(false);
  const [missionSeconds, setMissionSeconds] = useState(0);
  const notify = useCallback((message: string) => setToast(message), []);
  const robot = robots.find((r) => r.id === selectedId) ?? robots[0];
  const mockAttention = events.filter(
    (e) => e.severity === "warning" && !acknowledged.includes(e.id),
  ).length;
  const attention = backendMode
    ? Object.values(backendAlerts).filter((a) => a.state === 1).length
    : mockAttention;
  useEffect(() => {
    const update = () =>
      setClock(new Date().toLocaleTimeString("en-GB", { timeZone: "UTC" }));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (backendMode) return;
    const id = setInterval(() => useGcs.getState().step(), refresh * 1000);
    return () => clearInterval(id);
  }, [refresh, backendMode]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(id);
  }, [toast]);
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
        setFullMap(false);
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
  const isMap = section === "operations" || section === "missions";
  return (
    <div className="app-shell">
      <BackendRuntime />
      <header className="topbar">
        <Link
          href="/"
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
        <div className="breadcrumb">
          {tr("Workspace")}
          <ChevronRight size={12} />
          <strong>{tr("Research Lab")}</strong>
          <ChevronDown size={12} />
        </div>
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
            {clock}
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
          <button
            className="user-avatar"
            onClick={() => setSection("settings")}
            title={tr("Workspace preferences")}
            aria-label={tr("Open workspace preferences")}
          >
            {principal
              ? principal.username.slice(0, 2).toUpperCase()
              : tr("HN")}
          </button>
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
                aria-current={section === id ? "page" : undefined}
                className={section === id ? "selected" : ""}
                onClick={() => setSection(id)}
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
                  notify(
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
                onClick={() => setSection("missions")}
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
            className={`operations-layout ${section === "missions" ? "planning-layout" : ""} ${fullMap ? "map-expanded" : ""}`}
          >
            <div className="operations-center">
              <div className="map-section-header">
                <div>
                  <MapIcon size={15} />
                  <strong>
                    {section === "missions"
                      ? tr("Mission canvas")
                      : tr("Operational map")}
                  </strong>
                  <span className="map-header-divider" />
                  <span>
                    {section === "missions"
                      ? tr(`${waypoints.length} waypoints`)
                      : tr(`${robots.length} robots in workspace`)}
                  </span>
                </div>
                <div>
                  <span className="map-health">
                    <Satellite size={12} />
                    {tr("WGS84")}
                  </span>
                  <button
                    className="icon-button"
                    onClick={() => setFullMap(!fullMap)}
                    aria-label={tr(
                      fullMap ? "Exit expanded map" : "Expand map",
                    )}
                  >
                    <Expand size={14} />
                  </button>
                </div>
              </div>
              <OperationsMap
                key={backendMode ? "backend" : "mock"}
                expanded={fullMap}
                planning={
                  section === "missions" &&
                  missionState !== "running" &&
                  missionState !== "paused"
                }
              />
              {backendMode ? (
                <div className="mission-progress">
                  <Route size={17} />
                  <div>
                    <span className="mini-label">
                      {tr("Robot mission state")}
                    </span>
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
                    onClick={() => setSection("missions")}
                  >
                    <ArrowUpRight size={16} />
                  </button>
                </div>
              )}
              {backendMode ? <BackendEvents /> : <EventsPanel />}
            </div>
            {section === "missions" ? (
              backendMode ? (
                <BackendMissionPlanner robot={robot!} notify={notify} />
              ) : (
                <MissionPlanner notify={notify} />
              )
            ) : backendMode ? (
              <BackendTelemetryPanel key={robot!.id} robot={robot!} />
            ) : (
              <TelemetryPanel key={robot!.id} robot={robot!} notify={notify} />
            )}
          </div>
        ) : section === "overview" ? (
          backendMode ? (
            <BackendOverview />
          ) : (
            <Overview />
          )
        ) : section === "robots" ? (
          <RobotRegistry />
        ) : section === "users" && canManageUsers ? (
          <UsersView />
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
      {toast && (
        <div className="toast" role="status">
          <span className="toast-icon">
            <Check size={15} />
          </span>
          {tr(toast)}
          <button
            className="icon-button"
            aria-label={tr("Dismiss notification")}
            onClick={() => setToast("")}
          >
            <X size={14} />
          </button>
        </div>
      )}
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
