"use client";
// Safety STOP buttons live apart from the Swarm/Team panels so the panels can load lazily
// while these stay in the always-loaded shell.
import { apiError } from "@/lib/backend/api";
import { stopSwarm } from "@/lib/backend/swarm/controller";
import { stopAndEndTeam } from "@/lib/backend/team-actions";
import { useTeam } from "@/lib/team-store";
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";

const msg = (e: unknown) => (e instanceof Error ? e.message : apiError(e));

export function SwarmStopButton() {
  const tr = useI18n();
  return (
    <button
      className="button team-stop swarm-stop"
      onClick={() =>
        void stopSwarm().catch((e) =>
          toast.error({ title: tr("STOP failed"), detail: String(e) }),
        )
      }
    >
      {tr("Stop swarm")}
    </button>
  );
}

export function TeamStopButton() {
  const tr = useI18n();
  const count = useTeam((s) => Object.keys(s.roles).length);
  if (!count) return null;
  return (
    <button
      className="button team-stop"
      onClick={() =>
        void stopAndEndTeam().then(
          () => toast.success(tr("STOP sent to the team")),
          (e) => toast.error({ title: tr("STOP failed"), detail: msg(e) }),
        )
      }
    >
      {tr("Stop team")}
    </button>
  );
}
