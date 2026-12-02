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

/** Default house edge; each round stores the edge it was played with. */
export const CRASH_HOUSE_EDGE = 0.03;
/** Message HMAC'd with the round seed as key. */
export const CRASH_HMAC_MESSAGE = 'echostake-crash';

/** Crash point from the hex HMAC-SHA256(seed, CRASH_HMAC_MESSAGE). Shared so the browser can verify rounds. */
export function crashPointFromHmacHex(hex: string, edge: number = CRASH_HOUSE_EDGE): number {
  const r = parseInt(hex.slice(0, 13), 16) / 2 ** 52; // uniform [0, 1)
  // Rounded to 4 decimals so server and browser agree exactly (e.g. 94 for a 6% edge).
  const keep = Math.round((100 * (1 - edge)) * 10_000) / 10_000;
  const point = Math.floor(keep / (1 - r)) / 100;
  return Math.min(CRASH_MAX, Math.max(1, point));
}
