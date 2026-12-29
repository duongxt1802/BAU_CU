export function percentage(part: number, total: number) {
  return total > 0 ? Number(((part / total) * 100).toFixed(2)) : 0;
}

export function remainingCount(total: number, used: number) {
  return Math.max(total - used, 0);
}

export function resolveEligibleCount(snapshot: number | null | undefined, eligibilityCount: number) {
  return snapshot ?? eligibilityCount;
}
