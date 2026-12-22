// What the agent gets from the site and what each bookmaker adapter can do.
export interface Bet {
  betId: number; batchId: number; bookId: string; stake: number; minOdds: number; odds: number; groupId: string;
  home: string; away: string; league: string; startTime: string; marketKey: string; marketType: string; period: string; line: number; outcome: string;
}
export interface CanonicalFixture {
  fixtureId?: string; league?: string; home: string; away: string; startTime: string; statusId?: number;
  markets: { type: string; period?: string; line?: number; outcomes: { key: string; odds: number; active?: boolean }[] }[];
}
export interface Adapter {
  id: string;
  /** Odds as the logged-in user sees them on the bookmaker's site. */
  readOdds?(): Promise<CanonicalFixture[]>;
  /** Places one bet. Must refuse (throw) when the price is below bet.minOdds. Returns a reference if the site shows one. */
  placeBet?(bet: Bet): Promise<{ reference?: string }>;
  /** Is the user still logged in? With refresh, the page is reloaded first, which also keeps the login alive. */
  isLoggedIn?(refresh: boolean): Promise<boolean>;
  /** The account balance in KES as the site shows it, or null if it can't be read. Read only, never changed. */
  readBalance?(): Promise<number | null>;
  /** Opens the bookmaker's site in a window on this computer for the user to log in by hand; resolves true
   *  once they are logged in, false if they don't within timeoutMs. The agent never types passwords. */
  openLogin?(timeoutMs: number): Promise<boolean>;
  close?(): Promise<void>;
}
