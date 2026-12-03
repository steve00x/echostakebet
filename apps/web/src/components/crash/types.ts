export type Slot = 0 | 1;
export type Phase = 'betting' | 'running' | 'crashed';

export interface MyBet {
  roundId: number;
  slot: Slot;
  stake: number;
  autoCashout: number | null;
  cashoutAt: number | null;
  payout: number;
  status: 'active' | 'cashed_out' | 'lost';
}

export interface Player { player: string; avatar?: string; stake: number; cashoutAt: number | null; payout: number; status: string }
export interface HistoryItem { roundId: number; crashPoint: number; serverSeed: string; seedHash: string }
export interface TopItem { roundId: number; player: string; avatar?: string; stake: number; cashoutAt: number; payout: number; crashPoint: number | null; at: number }
export interface MyHistoryItem { roundId: number; slot: Slot; stake: number; autoCashout: number | null; cashoutAt: number | null; payout: number; status: MyBet['status']; crashPoint: number | null; at: number }
export interface RoundInfo {
  roundId: number; seedHash: string; serverSeed: string | null; crashPoint: number | null;
  startedAt: number | null; crashedAt: number | null; bets: number; staked: number; paid: number;
  /** House edge the round was played with (e.g. 0.06). */
  houseEdge: number;
  /** Multiplier where the round payout limit cashed everyone out, if it did. */
  cappedAt: number | null;
}

/** Colour band for a crash multiplier: low (< 2x), mid (2–10x), high (10x+). */
export const band = (m: number) => (m >= 10 ? 'high' : m >= 2 ? 'mid' : 'low');
