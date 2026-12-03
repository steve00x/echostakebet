// Provably fair maths for the casino games, shared by the server and the
// browser's fairness checker. Randomness comes from
//   HMAC_SHA256(key = serverSeed, message = `${clientSeed}:${nonce}:${cursor}`)
// read 4 bytes at a time as a number in [0, 1).
export const CASINO_LIMITS = { minStakeKes: 10, maxStakeKes: 20_000, tiles: 25, minMines: 1, maxMines: 24, minChance: 1, maxChance: 95 };

export const hmacMessage = (clientSeed: string, nonce: number, cursor: number) => `${clientSeed}:${nonce}:${cursor}`;

/** 32 HMAC bytes -> 8 floats in [0, 1). */
export function floatsFromBytes(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i + 4 <= bytes.length; i += 4) {
    out.push(bytes[i]! / 256 + bytes[i + 1]! / 256 ** 2 + bytes[i + 2]! / 256 ** 3 + bytes[i + 3]! / 256 ** 4);
  }
  return out;
}

const r4 = (n: number) => Math.floor(n * 10_000) / 10_000;

/** Dice roll 0.00 - 100.00 from the first float. */
export const diceRoll = (f: number) => Math.floor(f * 10_001) / 100;

/** Win chance in % for a dice bet. "under T" wins below T; "over T" wins above T. */
export const diceChance = (target: number, over: boolean) => (over ? 100 - target : target);

export function diceMultiplier(target: number, over: boolean, edge: number): number {
  return r4((1 - edge) * (100 / diceChance(target, over)));
}

export const diceWins = (roll: number, target: number, over: boolean) => (over ? roll > target : roll < target);

/** Mine positions: a Fisher-Yates shuffle of the 25 tiles driven by the floats; the first `mines` are mines. */
export function minePositions(floats: number[], mines: number, tiles = 25): number[] {
  const deck = Array.from({ length: tiles }, (_, i) => i);
  for (let i = 0; i < tiles - 1; i++) {
    const j = i + Math.floor(floats[i]! * (tiles - i));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck.slice(0, mines).sort((a, b) => a - b);
}

/** Multiplier after `safe` safe tiles with `mines` mines on a 25-tile board. */
export function minesMultiplier(safe: number, mines: number, edge: number, tiles = 25): number {
  if (safe <= 0) return 1;
  let m = 1;
  for (let i = 0; i < safe; i++) m *= (tiles - i) / (tiles - mines - i);
  return r4((1 - edge) * m);
}

// ---- Two dice (real six-sided dice) ----
export type TwoDiceBet = 'under' | 'seven' | 'over' | 'doubles' | 'sum';
export const dieFace = (f: number) => Math.floor(f * 6) + 1;

/** Ways (out of 36) that each bet wins. */
export function twoDiceWays(bet: TwoDiceBet, sum?: number): number {
  if (bet === 'under' || bet === 'over') return 15; // 2-6 or 8-12
  if (bet === 'seven' || bet === 'doubles') return 6;
  const n = sum ?? 0;
  return n >= 2 && n <= 12 ? 6 - Math.abs(7 - n) : 0;
}

export function twoDiceWins(bet: TwoDiceBet, a: number, b: number, sum?: number): boolean {
  const s = a + b;
  if (bet === 'under') return s < 7;
  if (bet === 'over') return s > 7;
  if (bet === 'seven') return s === 7;
  if (bet === 'doubles') return a === b;
  return s === sum;
}

/** Fair odds (36 / ways) less the house edge, to 2 decimals (rounded down). */
export function twoDiceMultiplier(bet: TwoDiceBet, edge: number, sum?: number): number {
  const ways = twoDiceWays(bet, sum);
  return ways ? Math.floor((1 - edge) * (36 / ways) * 100) / 100 : 0;
}

// ---- Spin & Win (a 20-segment wheel) ----
// Each layout's base multipliers add up to exactly 20, so the wheel pays back
// the stake on average before the house edge. The edge is then taken off every
// segment (rounded down), the same way as the other games. Nothing is weighted:
// every segment is equally likely, so what the player sees is the real chance.
export type WheelRisk = 'low' | 'medium' | 'high';
export const WHEEL_SEGMENTS = 20;
export const WHEEL_BASE: Record<WheelRisk, number[]> = {
  low: [1.2, 1.4, 1.2, 0, 1.2, 1.2, 1.4, 1.2, 0, 1.2, 1.2, 1.4, 1.2, 0, 1.2, 1.2, 1.4, 1.2, 0, 1.2],
  medium: [0, 1.5, 0, 2, 0, 1.5, 0, 4.5, 0, 1.5, 0, 2, 0, 1.5, 0, 2, 0, 1.5, 0, 2],
  high: [0, 0, 0, 2.5, 0, 0, 0, 0, 5, 0, 0, 0, 0, 2.5, 0, 0, 0, 0, 10, 0],
};

/** The wheel's segments after the house edge, to 2 decimals (rounded down). */
export function wheelSegments(risk: WheelRisk, edge: number): number[] {
  return WHEEL_BASE[risk].map((m) => Math.floor((1 - edge) * m * 100 + 1e-9) / 100);
}

/** Which segment the pointer stops on, from the first float. */
export const wheelIndex = (f: number) => Math.floor(f * WHEEL_SEGMENTS);
