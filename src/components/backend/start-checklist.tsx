"use client";
// GUI review J: per-robot automatic checks plus two manual ticks, shown before a start.
import { useState } from "react";
import type { MissionUpload } from "@/gen/orgcs/api/v1/mission_service_pb";
import { useBackend } from "@/lib/backend/store";
import { useHolders } from "@/lib/backend/lease-holders";
import { useI18n } from "@/lib/i18n";
import {
  MANUAL_ITEMS,
  checklistPasses,
  robotChecklist,
} from "@/lib/start-checklist";

/** `ready` is true when every automatic item passes (or is n/a) and both manual items are ticked. */
export function useStartChecklist(
  ids: string[],
  opts: {
    uploads?: Record<string, MissionUpload | undefined>;
    needsMission?: boolean;
  } = {},
) {
  const state = useBackend();
  const polled = useHolders((s) => s.polled);
  const [manual, setManual] = useState<boolean[]>(
    MANUAL_ITEMS.map(() => false),
  );
  const lists = Object.fromEntries(
    ids.map((id) => [
      id,
      robotChecklist(state, polled, id, {
        upload: opts.uploads?.[id],
        needsMission: opts.needsMission,
      }),
    ]),
  );
  const autoReady = ids.every((id) => checklistPasses(lists[id]));
  return {
    lists,
    manual,
    setManual,
    autoReady,
    ready: ids.length > 0 && autoReady && manual.every(Boolean),
  };
}

export function StartChecklist({
  ids,
  check,
}: {
  ids: string[];
  check: ReturnType<typeof useStartChecklist>;
}) {
  const tr = useI18n();
  const robots = useBackend((s) => s.robots);
  const registry = useBackend((s) => s.registry);
  return (
    <div
      className="start-checklist"
      role="group"
      aria-label={tr("Pre-start checklist")}
    >
      {ids.map((id) => {
        const color = robots.find((r) => r.id === id)?.color;
        return (
          <section
            key={id}
            style={{ "--marker": color } as React.CSSProperties}
          >
            <h4>{registry[id]?.displayName || id}</h4>
            <ul aria-label={`${tr("Checklist")} ${id}`}>
              {check.lists[id].map((i) => (
                <li key={i.key} data-status={i.status}>
                  <span aria-hidden>
                    {i.status === "pass"
                      ? "✓"
                      : i.status === "fail"
                        ? "✗"
                        : "–"}
                  </span>{" "}
                  {tr(i.label)}
                  {i.status === "fail" && i.detail ? `: ${tr(i.detail)}` : ""}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {MANUAL_ITEMS.map((label, n) => (
        <label key={label} className="small">
          <input
            type="checkbox"
            checked={check.manual[n]}
            onChange={(e) =>
              check.setManual(
                check.manual.map((v, j) => (j === n ? e.target.checked : v)),
              )
            }
          />{" "}
          {tr(label)}
        </label>
      ))}
    </div>
  );
}
