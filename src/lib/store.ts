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
export type Section =
  | "overview"
  | "operations"
  | "missions"
  | "robots"
  | "alerts"
  | "users"
  | "settings";
type Store = {
  robotDialog: string | null;
  openRobotDialog: (id?: string) => void;
  closeRobotDialog: () => void;
  robots: Robot[];
  theme: "dark" | "light";
  /** The user picked the theme; until then it follows the OS setting. */
  themeChosen: boolean;
  language: "en" | "ko";
  waypointHistory: Waypoint[][];
  setTheme: (theme: "dark" | "light") => void;
  setLanguage: (language: "en" | "ko") => void;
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
  setWaypoints: (p: Waypoint[]) => void;
  setMissionName: (name: string) => void;
  setMissionState: (s: Store["missionState"]) => void;
  step: () => void;
  setSimulation: (v: boolean) => void;
  addEvent: (
    message: string,
    robot?: string,
    severity?: EventEntry["severity"],
  ) => void;
  acknowledge: (id: string) => void;
  setMapLayer: (v: Store["mapLayer"]) => void;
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
      settings: { workspace: "ANSL Research Lab", units: "metric", refresh: 1 },
      setSection: (section) => set({ section }),
      selectRobot: (selectedId) => set({ selectedId }),
      setWaypoints: (waypoints) =>
        set((s) =>
          ["running", "paused"].includes(s.missionState)
            ? {}
            : {
                waypoints,
                waypointHistory: [...s.waypointHistory.slice(-49), s.waypoints],
                missionState: "draft",
              },
        ),
      setMissionName: (missionName) =>
        set({ missionName, missionState: "draft" }),
      setMissionState: (missionState) => set({ missionState }),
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
        language: s.language,
        waypoints: s.waypoints,
        missionName: s.missionName,
        settings: s.settings,
        acknowledged: s.acknowledged,
      }),
    },
  ),
);
