// Ludo rules shared by the server (which runs every game) and the browser
// (which draws the board). Two players: you (red) against the computer
// (yellow, opposite corner).
//
// A token's position is its progress from its own start square:
//   -1        in the yard (needs a 6 to come out)
//   0 .. 50   on the main track (52 squares, shared with the opponent)
//   51 .. 56  in its own home column (safe)
//   57        home (finished)
// Rules: a 6 brings a token out and gives another roll; three 6s in a row
// lose the turn. Landing on an opponent outside a safe square sends it back
// to the yard and gives another roll, as does bringing a token home. You
// need the exact number to reach home.

export type Side = 'you' | 'cpu';
export const HOME = 57;
export const LAST_TRACK = 50;
export const START: Record<Side, number> = { you: 0, cpu: 26 };
/** Start squares and star squares (absolute track index): no captures here. */
export const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
export const TOKENS_TO_WIN = { quick: 2, classic: 4 } as const;
export type LudoMode = keyof typeof TOKENS_TO_WIN;

export const other = (s: Side): Side => (s === 'you' ? 'cpu' : 'you');

/** Absolute track square (0-51) for a token on the main track, else null. */
export function trackIndex(side: Side, pos: number): number | null {
  return pos >= 0 && pos <= LAST_TRACK ? (START[side] + pos) % 52 : null;
}

export interface LudoBoard { you: number[]; cpu: number[] }

/** Tokens that can move with this roll. */
export function legalMoves(board: LudoBoard, side: Side, roll: number): number[] {
  return board[side].flatMap((pos, i) => {
    if (pos === HOME) return [];
    if (pos === -1) return roll === 6 ? [i] : [];
    return pos + roll <= HOME ? [i] : [];
  });
}

export interface MoveResult { board: LudoBoard; from: number; to: number; captured: number[]; finished: boolean }

/** Applies a legal move; returns the new board and what happened. */
export function applyMove(board: LudoBoard, side: Side, token: number, roll: number): MoveResult {
  const next: LudoBoard = { you: [...board.you], cpu: [...board.cpu] };
  const from = next[side][token]!;
  const to = from === -1 ? 0 : from + roll;
  next[side][token] = to;
  const captured: number[] = [];
  const sq = trackIndex(side, to);
  if (sq != null && !SAFE.has(sq)) {
    const opp = other(side);
    next[opp].forEach((p, i) => {
      if (trackIndex(opp, p) === sq) {
        next[opp][i] = -1;
        captured.push(i);
      }
    });
  }
  return { board: next, from, to, captured, finished: to === HOME };
}

/** Squares (absolute) an opponent token could reach with one roll of 1-6. */
function threatened(board: LudoBoard, side: Side): Set<number> {
  const opp = other(side);
  const out = new Set<number>();
  for (const p of board[opp]) {
    if (p === -1) {
      out.add(START[opp]); // a 6 brings a token out onto its start square
      continue;
    }
    for (let r = 1; r <= 6; r++) {
      const sq = trackIndex(opp, p + r);
      if (sq != null) out.add(sq);
    }
  }
  return out;
}

/**
 * The computer's strategy, fixed and published: it scores every legal move
 * and plays the best (ties go to the lowest token number). It never looks at
 * future dice.
 */
export function chooseMove(board: LudoBoard, side: Side, roll: number): number {
  const moves = legalMoves(board, side, roll);
  const danger = threatened(board, side);
  let best = moves[0]!;
  let bestScore = -Infinity;
  for (const t of moves) {
    const r = applyMove(board, side, t, roll);
    const fromSq = trackIndex(side, r.from);
    const toSq = trackIndex(side, r.to);
    let score = r.to * 0.4; // prefer advancing
    if (r.finished) score += 100;
    if (r.captured.length) score += 60;
    if (r.from === -1) score += 40;
    if (r.to > LAST_TRACK && r.from <= LAST_TRACK) score += 30; // reaches the safe home column
    if (toSq != null && SAFE.has(toSq)) score += 20;
    if (toSq != null && !SAFE.has(toSq) && threatened(r.board, side).has(toSq)) score -= 45;
    if (fromSq != null && !SAFE.has(fromSq) && danger.has(fromSq)) score += 25; // escape
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

export const finishedCount = (board: LudoBoard, side: Side) => board[side].filter((p) => p === HOME).length;

// ---- Board layout (15 x 15 grid) for drawing ----
/** The 52 main-track squares as [row, col], clockwise from red's start. */
export const TRACK: [number, number][] = (() => {
  const p: [number, number][] = [];
  for (let c = 1; c <= 5; c++) p.push([6, c]);
  for (let r = 5; r >= 0; r--) p.push([r, 6]);
  p.push([0, 7]);
  for (let r = 0; r <= 5; r++) p.push([r, 8]);
  for (let c = 9; c <= 14; c++) p.push([6, c]);
  p.push([7, 14]);
  for (let c = 14; c >= 9; c--) p.push([8, c]);
  for (let r = 9; r <= 14; r++) p.push([r, 8]);
  p.push([14, 7]);
  for (let r = 14; r >= 9; r--) p.push([r, 6]);
  for (let c = 5; c >= 0; c--) p.push([8, c]);
  p.push([7, 0]);
  p.push([6, 0]);
  return p;
})();

/** Home columns (positions 51-56) per side. */
export const HOME_COLUMN: Record<Side, [number, number][]> = {
  you: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5], [7, 6]],
  cpu: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9], [7, 8]],
};
/** Yard spots for the four tokens. */
export const YARD: Record<Side, [number, number][]> = {
  you: [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]],
  cpu: [[10.5, 10.5], [10.5, 12.5], [12.5, 10.5], [12.5, 12.5]],
};
/** Finished tokens gather in each side's triangle in the centre. */
const FINISHED: Record<Side, [number, number][]> = {
  you: [[6.55, 6.2], [7.45, 6.2], [6.55, 6.75], [7.45, 6.75]],
  cpu: [[6.55, 7.8], [7.45, 7.8], [6.55, 7.25], [7.45, 7.25]],
};
/** Grid cell for a token: [row, col] (fractional for yard spots and home). */
export function cellOf(side: Side, pos: number, token: number): [number, number] {
  if (pos === -1) return YARD[side][token]!;
  if (pos === HOME) return FINISHED[side][token]!;
  if (pos > LAST_TRACK) return HOME_COLUMN[side][pos - 51]!;
  return TRACK[trackIndex(side, pos)!]!;
}
