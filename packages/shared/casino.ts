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
