/** The edge's machine-readable nav_source health line; absent on legacy agents. */
export type NavSource =
  | "gps"
  | "slam"
  | "unknown"
  | "switching to gps"
  | "switching to slam"
  | `failed: ${string}`;

type NavHealth = { adapters: { name: string; message?: string }[] };

export function parseNavSource(
  health?: NavHealth | null,
): NavSource | undefined {
  const message = health?.adapters.find(
    (a) => a.name === "nav_source",
  )?.message;
  if (message === undefined) return undefined;
  if (
    message === "gps" ||
    message === "slam" ||
    message === "unknown" ||
    message === "switching to gps" ||
    message === "switching to slam" ||
    (message.startsWith("failed: ") && message.length > 8)
  )
    return message as NavSource;
  return "unknown";
}

export function navSourceLabel(source: NavSource): string {
  return source === "gps" ? "GPS" : source === "slam" ? "SLAM" : source;
}
