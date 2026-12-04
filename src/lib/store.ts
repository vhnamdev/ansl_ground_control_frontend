// UI state (zustand): selected robot, page, waypoints, map layer, preferences.
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import {
  robots as initialRobots,
  type Robot,
  initialWaypoints,
  initialEvents,
  type Waypoint,
  type EventEntry,
} from "./fleet";
export type SupportedLanguage = "en" | "ko" | "vi";

export type Section =
  | "overview"
  | "operations"
  | "missions"
  | "team"
  | "robots"
  | "alerts"
  | "users"
  | "settings"
  | "replay";
export type MissionDraftDefaults = {
  speedMps: number;
  acceptanceRadiusM: number;
};
export type MissionDraft = {
  waypoints: Waypoint[];
  defaults: MissionDraftDefaults | undefined;
  name: string;
};
type Store = {
  robotDialog: string | null;
  openRobotDialog: (id?: string) => void;
  closeRobotDialog: () => void;
  robots: Robot[];
  theme: "dark" | "light";
  /** The user picked the theme; until then it follows the OS setting. */
  themeChosen: boolean;
  language: SupportedLanguage;
  waypointHistory: Waypoint[][];
  missionDefaults: MissionDraftDefaults | undefined;
  missionDefaultsHistory: (MissionDraftDefaults | undefined)[];
  /** Backend mission drafts are isolated by robot; mock mode keeps its shared demo. */
  missionDrafts: Record<string, MissionDraft>;
  isolateMissionDrafts: boolean;
  setTheme: (theme: "dark" | "light") => void;
  setLanguage: (language: SupportedLanguage) => void;
  addRobot: (robot: Robot) => string | null;
  updateRobot: (id: string, patch: Partial<Robot>) => void;
  undoWaypoints: () => void;
  section: Section;
  selectedId: string;
  waypoints: Waypoint[];
  events: EventEntry[];
  missionName: string;
  missionState: "draft" | "validated" | "running" | "paused" | "completed";
  tick: number;
  simulation: boolean;
  acknowledged: string[];
  /** Mock map: terrain | blueprint. Backend map: street | satellite. */
  mapLayer: "terrain" | "blueprint" | "street" | "satellite";
  settings: {
    workspace: string;
    units: "metric" | "imperial";
    refresh: number;
  };
  setSection: (s: Section) => void;
  selectRobot: (id: string) => void;
  setWaypoints: (p: Waypoint[], defaults?: MissionDraftDefaults) => void;
  setMissionName: (name: string) => void;
  setMissionState: (s: Store["missionState"]) => void;
  setMissionDraftIsolation: (isolated: boolean) => void;
  step: () => void;
  setSimulation: (v: boolean) => void;
  addEvent: (
    message: string,
    robot?: string,
    severity?: EventEntry["severity"],
  ) => void;
  acknowledge: (id: string) => void;
  setMapLayer: (v: Store["mapLayer"]) => void;
  /** Show simulated robots (fleet list, map, team picker). Off: only real robots. */
  /** Live operations map: outdoor (MapLibre) or indoor (SLAM tiles). */
  mapType: "outdoor" | "indoor";
  setMapType: (v: Store["mapType"]) => void;
  showSimulated: boolean;
  setShowSimulated: (v: boolean) => void;
  saveSettings: (s: Store["settings"]) => void;
};
export const useGcs = create<Store>()(
  persist(
    (set, get) => ({
      robotDialog: null,
      openRobotDialog: (id) => set({ robotDialog: id ?? "new" }),
      closeRobotDialog: () => set({ robotDialog: null }),
      robots: initialRobots,
      theme: "dark",
      themeChosen: false,
      language: "en",
      waypointHistory: [],
      missionDefaults: undefined,
      missionDefaultsHistory: [],
      missionDrafts: {},
      isolateMissionDrafts: false,
      setTheme: (theme) => set({ theme, themeChosen: true }),
      setLanguage: (language) => set({ language }),
      addRobot: (robot) => {
        if (get().robots.some((r) => r.id === robot.id))
          return "Robot ID already exists.";
        set((s) => ({ robots: [...s.robots, robot], selectedId: robot.id }));
        return null;
      },
      updateRobot: (id, patch) =>
        set((s) => ({
          robots: s.robots.map((r) =>
            r.id === id ? { ...r, ...patch, id: r.id } : r,
          ),
        })),
      undoWaypoints: () =>
        set((s) =>
          s.waypointHistory.length &&
          !["running", "paused"].includes(s.missionState)
            ? {
                waypoints: s.waypointHistory.at(-1)!,
                waypointHistory: s.waypointHistory.slice(0, -1),
                missionDefaults: s.missionDefaultsHistory.at(-1),
                missionDefaultsHistory: s.missionDefaultsHistory.slice(0, -1),
                missionState: "draft",
              }
            : {},
        ),
      section: "operations",
      selectedId: "ugv-001",
      waypoints: initialWaypoints,
      events: initialEvents,
      missionName: "Campus perimeter",
      missionState: "draft",
      tick: 0,
      simulation: true,
      acknowledged: [],
      mapLayer: "terrain",
      showSimulated: false,
      mapType: "outdoor",
      settings: { workspace: "ANSL Research Lab", units: "metric", refresh: 1 },
      setSection: (section) => set({ section }),
      selectRobot: (selectedId) =>
        set((s) => {
          if (!s.isolateMissionDrafts || selectedId === s.selectedId)
            return { selectedId };
          const missionDrafts = {
            ...s.missionDrafts,
            [s.selectedId]: {
              waypoints: s.waypoints,
              defaults: s.missionDefaults,
              name: s.missionName,
            },
          };
          const next = missionDrafts[selectedId];
          return {
            selectedId,
            missionDrafts,
            waypoints: next?.waypoints ?? [],
            missionDefaults: next?.defaults,
            missionName: next?.name ?? "",
            waypointHistory: [],
            missionDefaultsHistory: [],
            missionState: "draft",
          };
        }),
      setWaypoints: (waypoints, defaults) =>
        set((s) =>
          ["running", "paused"].includes(s.missionState)
            ? {}
            : {
                waypoints,
                missionDefaults: waypoints.length
                  ? (defaults ?? s.missionDefaults)
                  : undefined,
                missionDefaultsHistory: [
                  ...s.missionDefaultsHistory.slice(-49),
                  s.missionDefaults,
                ],
                waypointHistory: [...s.waypointHistory.slice(-49), s.waypoints],
                missionState: "draft",
              },
        ),
      setMissionName: (missionName) =>
        set({ missionName, missionState: "draft" }),
      setMissionState: (missionState) => set({ missionState }),
      setMissionDraftIsolation: (isolateMissionDrafts) =>
        set((s) => {
          const draft = isolateMissionDrafts
            ? s.missionDrafts[s.selectedId]
            : undefined;
          return {
            isolateMissionDrafts,
            ...(draft
              ? {
                  waypoints: draft.waypoints,
                  missionDefaults: draft.defaults,
                  missionName: draft.name,
                  waypointHistory: [],
                  missionDefaultsHistory: [],
                  missionState: "draft" as const,
                }
              : {}),
          };
        }),
      step: () => set((s) => ({ tick: s.simulation ? s.tick + 1 : s.tick })),
      setSimulation: (simulation) => set({ simulation }),
      addEvent: (message, robot = "SYSTEM", severity = "info") =>
        set((s) => ({
          events: [
            {
              id: crypto.randomUUID(),
              time: new Date().toLocaleTimeString("en-GB"),
              severity,
              robot,
              message,
            },
            ...s.events,
          ].slice(0, 100),
        })),
      acknowledge: (id) =>
        set((s) => ({ acknowledged: [...s.acknowledged, id] })),
      setMapLayer: (mapLayer) => set({ mapLayer }),
      setShowSimulated: (showSimulated) => set({ showSimulated }),
      setMapType: (mapType) => set({ mapType }),
      saveSettings: (settings) => set({ settings }),
    }),
    {
      name: "ansl-gcs-v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        robots: s.robots.map((r) =>
          r.connection
            ? {
                ...r,
                status: "offline",
                mode: "OFFLINE",
                lastSeen: "Not connected",
              }
            : r,
        ),
        theme: s.theme,
        themeChosen: s.themeChosen,
        // Server preferences override this after login; this retained value is
        // the offline/demo fallback.
        language: s.language,
        waypoints: s.waypoints,
        missionDefaults: s.missionDefaults,
        missionName: s.missionName,
        missionDrafts: s.missionDrafts,
        settings: s.settings,
        acknowledged: s.acknowledged,
        showSimulated: s.showSimulated,
        mapType: s.mapType,
      }),
    },
  ),
);
