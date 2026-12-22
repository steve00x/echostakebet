export type { MatchDTO, MatchDetailDTO, MarketDTO, OutcomeDTO, OddsUpdate, MatchUpdate, CrashStateDTO } from '@shared/types';

export interface User {
  id: number;
  phone: string;
  role: 'user' | 'admin';
  /** CEO, Director, Finance, Support or Trader (admins only). */
  adminRole?: import('@shared/roles').AdminRole | null;
  permissions?: import('@shared/roles').Permission[];
  /** Two-step login (authenticator app) is on. */
  twoStep?: boolean;
  /** The country of the account's phone number. */
  country?: { code: string; name: string };
  /** Betting, games and payments: Kenyan accounts only. */
  canBet?: boolean;
  /** Shown to other players instead of the masked number (null until chosen). */
  username?: string | null;
  /** When the username can next be changed (null = now). */
  usernameChangeAt?: number | null;
  /** Built-in avatar key: what other players see. */
  avatar?: string;
  /** When the player last uploaded a private photo (null = none). */
  photoAt?: number | null;
  balance: number;
  excludedUntil: number | null;
  dailyDepositLimit: number | null;
  createdAt: number;
}

export interface SportNode {
  slug: string;
  name: string;
  liveCount: number;
  upcomingCount: number;
  topCompetitions: { slug: string; name: string; count: number }[];
  /** Leagues with games, most popular first. */
  popularCompetitions?: { slug: string; name: string; count: number }[];
  categories: { name: string; competitions: { slug: string; name: string; count: number }[] }[];
}

export interface BetSelectionView {
  id: number;
  matchId: number;
  home: string;
  away: string;
  startTime: number;
  matchStatus: string;
  minute: number;
  homeScore: number;
  awayScore: number;
  market: string;
  pick: string;
  odds: number;
  status: string;
  outcomeId?: number;
  currentOdds?: number;
  available?: boolean;
}

export interface Bet {
  id: number;
  kind: 'sports' | 'jackpot';
  stake: number;
  excise: number;
  totalOdds: number;
  potentialWin: number;
  status: 'open' | 'won' | 'lost' | 'void' | 'cashed_out';
  payout: number;
  wht: number;
  createdAt: number;
  settledAt: number | null;
  selectionCount?: number;
  selections?: BetSelectionView[];
  jackpot?: {
    id: number;
    name: string;
    picks: { matchId: number; home: string; away: string; pick: string; correct: number | null; matchStatus: string; homeScore: number; awayScore: number; startTime: number }[];
  } | null;
  cashout?: { gross: number; wht: number; payout: number } | null;
  freeBet?: boolean;
  /** Code others can use to load the same selections (made on first share). */
  shareCode?: string | null;
  builder?: boolean;
  cashedOutPart?: number;
  /** Placed by the player's Auto Bet rule. */
  autoBet?: boolean;
}

export interface FreeBet {
  id: number; amount: number; minOdds: number; reason: string; status: 'active' | 'used' | 'expired' | 'revoked';
  expiresAt: number; createdAt: number; usedBetId: number | null;
}

export interface Payment {
  id: number;
  direction: 'deposit' | 'withdrawal';
  amount: number;
  phone: string;
  status: 'pending' | 'completed' | 'failed';
  receipt: string | null;
  failureReason: string | null;
  createdAt: number;
  completedAt: number | null;
  checkoutRequestId?: string;
  /** Held by the safety checks until an admin approves it. */
  inReview?: boolean;
}

export interface Promotion {
  slug: string;
  title: string;
  summary: string;
  body: string;
  ctaLabel: string;
  ctaLink: string;
  hue: number;
  /** Optional banner artwork (a path under the site, e.g. /crash-hero.jpg). */
  image?: string | null;
}

export interface JackpotView {
  id: number;
  name: string;
  stake: number;
  prize: number;
  closesAt: number;
  status: string;
  settledAt: number | null;
  entries: number;
  bonuses: { correct: number; amount: number }[];
  matches: {
    id: number; home: string; away: string; startTime: number; status: string; competition: string;
    homeScore: number; awayScore: number; result: '1' | 'X' | '2' | null;
  }[];
}

export interface UserStats {
  totals: {
    bets: number;
    openBets: number;
    staked: number;
    returned: number;
    net: number;
    winRate: number | null;
    biggestWin: number;
    crashRounds: number;
    bestCrash: number | null;
  };
  daily: { day: string; staked: number; returned: number }[];
}

export interface PublicConfig {
  tax: { excise: number; wht: number };
  stake: { min: number; max: number; maxSelections: number; maxPayout: number };
  payments: { depositMinKes: number; depositMaxKes: number; withdrawMinKes: number; withdrawMaxKes: number; simulated: boolean; simulatorLocked?: boolean; paybill?: string | null;
    /** False when Daraja is switched off: no STK prompt, players send money to sendTo instead. */
    daraja?: boolean;
    sendTo?: { type: 'phone' | 'till' | 'paybill'; number: string; name: string | null } | null };
  crash: { minStakeKes: number; maxStakeKes: number; minAuto: number; maxAuto: number };
  features: { sportsbook?: boolean; bot?: boolean; betting: boolean; crash: boolean; registrations: boolean; builder?: boolean; partialCashout?: boolean; virtuals?: boolean; casino?: boolean; admin2fa?: boolean };
  bonuses?: {
    welcome: { enabled: boolean; pct: number; maxKes: number; minDepositKes: number };
    firstBetRefund: { enabled: boolean; maxKes: number };
    referral: { enabled: boolean; rewardKes: number; minDepositKes: number };
    freeBetMinOdds: number;
    freeBetDays: number;
  };
  dataSource?: 'simulated' | 'oddsapi';
  testMode?: { payments: boolean; sms: boolean };
  brand?: { company: string; licence: string; supportPhone: string; supportEmail: string; whatsapp: string; address: string };
  announcement: { text: string; level: 'info' | 'warning' } | null;
}

export type FormResult = 'W' | 'D' | 'L';

export interface FormEntry { matchId: number; result: FormResult; opponent: string; home: boolean; score: string; date: number }

export interface StandingRow {
  pos: number; team: string; slug: string | null; played: number; won: number; drawn: number; lost: number;
  gf: number; ga: number; gd: number; pts: number; form: FormResult[];
}

export interface FootballSeason { possession: number; shots: number; onTarget: number; corners: number; fouls: number; yellow: number; red: number }

export interface TeamSeason {
  played: number; won: number; drawn: number; lost: number; gf: number; ga: number; cleanSheets: number;
  winPct: number; goalsFor: number; goalsAgainst: number; football: FootballSeason | null;
}

export interface MatchStats {
  possession: number; shots: [number, number]; onTarget: [number, number]; corners: [number, number];
  fouls: [number, number]; yellow: [number, number]; red: [number, number];
}

export interface MatchEvent {
  id: number; minute: number; type: 'goal' | 'yellow' | 'red' | 'period'; side: 'home' | 'away' | null;
  player: string | null; playerId: number | null; assist: string | null; detail: string | null;
}

export interface H2H {
  summary: { aWins: number; draws: number; bWins: number; aGoals: number; bGoals: number };
  meetings: { matchId: number; home: string; away: string; homeScore: number; awayScore: number; date: number; competition: string }[];
}

export interface LineupPlayer { id: number; name: string; position: string; number: number }
export interface Lineup { formation: string; starters: LineupPlayer[]; subs: LineupPlayer[] }

export interface MatchCentre {
  teams: { home: { id: number; slug: string } | null; away: { id: number; slug: string } | null };
  competitionId: number;
  events: MatchEvent[];
  stats: MatchStats | null;
  h2h: H2H;
  form: { home: FormEntry[]; away: FormEntry[] };
  season: { home: TeamSeason; away: TeamSeason };
  table: StandingRow[];
  lineups: { home: Lineup | null; away: Lineup | null } | null;
  timelineSupported: boolean;
}

export interface PlayerStat {
  id: number; name: string; position: string; number: number; team: string; teamSlug: string;
  goals: number; assists: number; yellow: number; red: number; apps: number;
}

export interface Favorites {
  teams: { id: number; name: string; slug: string; sport: string; competition: string }[];
  competitions: { id: number; name: string; slug: string; sport: string; category: string }[];
}

export interface AppNotification {
  id: number; kind: 'bet' | 'wallet' | 'match' | 'promo' | 'system'; title: string; body: string; link: string | null; read: boolean; createdAt: number;
}
