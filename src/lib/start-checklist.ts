// GUI review J: pre-start checklist per robot. Automatic items come from live data; the two
// manual items are ticked by the operator (once per start, they are about the site, not a robot).
import { Freshness } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { UploadStatus } from "@/gen/orgcs/api/v1/mission_service_pb";
import type { MissionUpload } from "@/gen/orgcs/api/v1/mission_service_pb";
import { checksBlock } from "@/lib/robot-checks";
import type { BackendState } from "@/lib/backend/store";
import type { Lease } from "@/gen/orgcs/api/v1/control_service_pb";

export const MIN_BATTERY_PCT = 25;
export const MANUAL_ITEMS = ["Area clear of people", "E-stop at hand"] as const;

export type CheckItem = {
  key: string;
  label: string;
  /** na = not applicable (does not block). */
  status: "pass" | "fail" | "na";
  detail: string;
};

export function robotChecklist(
  state: BackendState,
  polled: Record<string, Lease | null | undefined>,
  robotId: string,
  opts: { upload?: MissionUpload; needsMission?: boolean } = {},
): CheckItem[] {
  const snap = state.snapshots[robotId];
  const st = snap?.state;
  const elapsed = performance.now() - (state.arrivals[robotId] ?? 0);
  const age = Number(snap?.ageMs ?? 0n) + elapsed;
  const fresh = snap?.freshness === Freshness.FRESH && age < 2000;
  const battery =
    st?.battery?.availability === 1 ? st.battery.percent : undefined;
  const lease =
    state.fleetLeases[robotId] ??
    (state.lease?.robotId === robotId ? state.lease : polled[robotId]);
  const mine = lease?.operatorId === state.principal?.subject;
  const rc = st?.mode?.rc;
  const checks = checksBlock([robotId], state.health);
  const item = (
    key: string,
    label: string,
    ok: boolean | undefined,
    detail = "",
  ): CheckItem => ({
    key,
    label,
    status: ok === undefined ? "na" : ok ? "pass" : "fail",
    detail,
  });
  return [
    item("link", "Link fresh", fresh, fresh ? "" : "No fresh telemetry"),
    item(
      "position",
      "Positioning valid",
      !!st?.positionValid || !!st?.navProgress,
      "No valid position",
    ),
    item(
      "battery",
      "Battery above 25 %",
      battery === undefined ? false : battery >= MIN_BATTERY_PCT,
      battery === undefined ? "Battery unknown" : `${Math.round(battery)} %`,
    ),
    item(
      "checks",
      "Robot self-checks",
      checks ? false : true,
      checks?.split("\n").slice(1).join("; ") ?? "",
    ),
    item(
      "mission",
      "Mission uploaded",
      opts.needsMission
        ? opts.upload?.status === UploadStatus.ACKNOWLEDGED
        : undefined,
      "Upload the route first",
    ),
    item(
      "lease",
      lease && mine ? "Control held" : "Control will be acquired",
      lease && !mine ? false : true,
      lease && !mine
        ? `Held by ${lease.operatorName || "another operator"}`
        : "",
    ),
    item(
      "rc",
      "RC link",
      rc?.present ? !rc.stale && rc.linkStateFresh : undefined,
      "RC link state is stale",
    ),
  ];
}

export const checklistPasses = (items: CheckItem[]) =>
  items.every((i) => i.status !== "fail");
