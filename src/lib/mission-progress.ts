/** Robot-reported state is authoritative; an item in progress is not completed. */
export function calculateProgressPercent(
  state: string,
  totalItems: number,
  currentIndex: number,
): number {
  if (!Number.isFinite(totalItems) || totalItems <= 0) return 0;
  switch (state.toLowerCase()) {
    case "completed":
      return 100;
    case "active":
    case "paused":
    case "aborted":
    case "failed":
      return Number.isFinite(currentIndex)
        ? Math.max(0, Math.min((currentIndex / totalItems) * 100, 99.9))
        : 0;
    default:
      return 0;
  }
}
