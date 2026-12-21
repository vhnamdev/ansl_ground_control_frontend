"use client";
// GUI review Q: link row of a robot card: type, signal bars, delay, video bit rate.
import { Cable, Signal, Smartphone, Wifi } from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { formatDelay } from "@/lib/backend/link-age";
import { linkBars, linkLevel, linkTypeLabel } from "@/lib/backend/link-quality";
import { useVideoRate } from "@/lib/backend/video-rate";

export function LinkStatus({
  robotId,
  ageMs,
  freshness,
}: {
  robotId: string;
  ageMs: number | undefined;
  freshness: string;
}) {
  const tr = useI18n();
  const link = useBackend((s) => s.health[robotId]?.health?.link);
  const kbps = useVideoRate((s) => s.kbps[robotId]);
  const bars = linkBars(ageMs);
  const level = linkLevel(ageMs, freshness);
  return (
    <span
      className={`link-status level-${level}`}
      title={tr(
        "Link quality from the message delay: amber from 2 s, red from 5 s",
      )}
    >
      <span className="link-type" title={link?.interfaceName || undefined}>
        <LinkIcon type={link?.linkType} />
        {linkTypeLabel(link, tr)}
      </span>
      <span className="link-bars" role="img" aria-label={`${bars}/4`}>
        {[1, 2, 3, 4].map((i) => (
          <i
            key={i}
            className={i <= bars ? "on" : ""}
            style={{ height: 3 + i * 2 }}
          />
        ))}
      </span>
      <span className="link-delay">
        {freshness === "OFFLINE" ? `${tr("offline")} ` : ""}
        {formatDelay(ageMs)}
      </span>
      {kbps !== undefined && (
        <span className="link-video" title={tr("Video bit rate")}>
          {kbps >= 1000
            ? `${(kbps / 1000).toFixed(1)} Mb/s`
            : `${Math.round(kbps)} kb/s`}
        </span>
      )}
    </span>
  );
}

function LinkIcon({ type }: { type: string | undefined }) {
  const props = { size: 11, "aria-hidden": true };
  return type === "wifi" ? (
    <Wifi {...props} />
  ) : type === "ethernet" ? (
    <Cable {...props} />
  ) : type === "lte" ? (
    <Signal {...props} />
  ) : type === "lte_tether" ? (
    <Smartphone {...props} />
  ) : null;
}
