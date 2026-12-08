export type OutcomeStatus = 'active' | 'suspended' | 'won' | 'lost' | 'void';
export type MatchStatus = 'upcoming' | 'live' | 'finished';

export interface OutcomeDTO { id: number; code: string; label: string; odds: number; status: OutcomeStatus }
export interface MarketDTO { id: number; code: string; name: string; line: number | null; outcomes: OutcomeDTO[] }

export interface MatchDTO {
  id: number;
  sport: string;
  sportName: string;
  competition: { slug: string; name: string; category: string };
  home: string;
  away: string;
  homeSlug: string | null;
  awaySlug: string | null;
  startTime: number;
  status: MatchStatus;
  minute: number;
  duration: number;
  homeScore: number;
  awayScore: number;
  suspended: boolean;
  voided: boolean;
  /** True for real fixtures (data feed or admin-run league): minute is approximate, no timeline. */
  real: boolean;
  /** Admin-run league: no live score, the score shows once the result is confirmed. */
  noLiveScore?: boolean;
  /** A provider stream is attached (players with a funded account can watch). */
  hasStream?: boolean;
  marketCount: number;
  /** Open selections across all markets. */
  selectionCount?: number;
  mainMarket: MarketDTO | null;
}

export interface MatchDetailDTO extends MatchDTO { markets: MarketDTO[] }

export interface OddsUpdate { id: number; odds: number; status: OutcomeStatus }
export interface MatchUpdate {
  id: number; status: MatchStatus; minute: number; homeScore: number; awayScore: number; suspended: boolean;
}

export interface CrashStateDTO {
  roundId: number;
  phase: 'betting' | 'running' | 'crashed';
  seedHash: string;
  bettingEndsAt: number;
  startedAt: number | null;
  crashPoint: number | null;
  serverSeed: string | null;
  serverNow: number;
  /** House edge this round is played with (e.g. 0.06). */
  houseEdge: number;
  /** Most one bet can win, and most a whole round can pay (cents; null = no limit). */
  maxWin: number | null;
  maxRoundPayout: number | null;
}
