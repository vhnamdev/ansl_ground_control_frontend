// GUI review Q: link quality from the message delay (snapshot age), shared by the robot cards and
// the top-bar strip so both colour at the same limits.
//
//   delay      bars  level
//   < 0.5 s     4    ok
//   < 1 s       3    ok
//   < 2 s       2    ok
//   < 5 s       1    amber (warning, 2 s and over)
//   >= 5 s      0    red   (danger, 5 s and over)
//   no data     0    red   (offline)
export const LINK_AMBER_MS = 2000;
export const LINK_RED_MS = 5000;

export type LinkLevel = 0 | 1 | 2;

export function linkBars(ageMs: number | undefined): 0 | 1 | 2 | 3 | 4 {
  if (ageMs === undefined) return 0;
  return ageMs < 500
    ? 4
    : ageMs < 1000
      ? 3
      : ageMs < LINK_AMBER_MS
        ? 2
        : ageMs < LINK_RED_MS
          ? 1
          : 0;
}

/** 0 fine, 1 amber, 2 red. OFFLINE is always red; STALE at least amber. */
export function linkLevel(
  ageMs: number | undefined,
  freshness: string | undefined,
): LinkLevel {
  if (freshness === "OFFLINE" || ageMs === undefined) return 2;
  if (ageMs >= LINK_RED_MS) return 2;
  if (freshness === "STALE" || ageMs >= LINK_AMBER_MS) return 1;
  return 0;
}

type Tr = (key: string) => string;
type Link = {
  linkType?: string;
  networkName?: string;
  lostLink?: {
    edgeAction: string;
    edgeTimeoutMs: number;
    px4Params: { name: string; value: number; label: string }[];
  };
};

/** Link type the edge reports as a label: "Wi-Fi · SSID", "Ethernet", "LTE", "LTE tether"; "—" when unknown. */
export function linkTypeLabel(link: Link | undefined, tr: Tr = (k) => k) {
  const t = (link?.linkType ?? "").trim().toLowerCase();
  if (!t || t === "unknown") return "—";
  if (t === "wifi")
    return link?.networkName ? `Wi-Fi · ${link.networkName}` : "Wi-Fi";
  if (t === "ethernet") return tr("Ethernet");
  if (t === "lte_tether") return tr("LTE tether");
  return t.toUpperCase();
}

/** What the data says happens when a link is lost; a missing value reads "unknown", never a guess. */
export function lostLinkLines(link: Link | undefined, tr: Tr): string[] {
  const l = link?.lostLink;
  if (!l) return [`${tr("Lost-link action")}: ${tr("unknown")}`];
  const p = (name: string) => l.px4Params.find((x) => x.name === name);
  const show = (x: ReturnType<typeof p>) =>
    x ? `${x.label} (${x.name}=${x.value})` : tr("unknown");
  const timeout =
    l.edgeTimeoutMs > 0
      ? `${tr("after")} ${l.edgeTimeoutMs / 1000} s`
      : tr("immediately");
  const edge = l.edgeAction === "hold" ? tr("edge holds") : l.edgeAction;
  const rcl = p("NAV_RCL_ACT");
  const dll = p("NAV_DLL_ACT");
  const wait = p("COM_DL_LOSS_T");
  return [
    `${tr("Web link lost")}: ${edge || tr("unknown")} (${timeout})`,
    `${tr("RC lost")}: ${rcl ? `PX4 ${show(rcl)}, ${tr("except in")} ${show(p("COM_RCL_EXCEPT"))}` : tr("unknown")}`,
    `${tr("Data link lost")}: ${dll ? `PX4 ${show(dll)}${wait ? `, ${tr("after")} ${wait.value} s (COM_DL_LOSS_T)` : ""}` : tr("unknown")}`,
  ];
}
