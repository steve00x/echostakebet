// Crash game curve shared by server (authoritative) and client (rendering).
export const CRASH_GROWTH = 0.00006; // per ms; doubles roughly every 11.5s
export const CRASH_MAX = 1000;

export function multiplierAt(elapsedMs: number): number {
  if (elapsedMs <= 0) return 1;
  return Math.floor(100 * Math.exp(CRASH_GROWTH * elapsedMs)) / 100;
}

export function msForMultiplier(m: number): number {
  return Math.log(m) / CRASH_GROWTH;
}
