// Minimal client for The Odds API v4. Tracks the credit headers returned on
// every response so the feed scheduler can stay within budget.
import { config } from '../config.ts';

export interface OddsApiEvent {
  id: string;
  sport_key: string;
  commence_time: string;
  home_team: string;
  away_team: string;
}

export interface OddsApiOutcome {
  name: string;
  price: number;
  point?: number;
}

export interface OddsApiOddsEvent extends OddsApiEvent {
  bookmakers: { key: string; title: string; last_update: string; markets: { key: string; outcomes: OddsApiOutcome[] }[] }[];
}

export interface OddsApiScore extends OddsApiEvent {
  completed: boolean;
  scores: { name: string; score: string }[] | null;
  last_update: string | null;
}

export interface Quota {
  remaining: number | null;
  used: number | null;
  last: number | null;
  at: number | null;
}

export class OddsApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Injectable transport so tests never hit the network. */
export type Fetcher = (url: string) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export class OddsApiClient {
  quota: Quota = { remaining: null, used: null, last: null, at: null };
  private fetcher: Fetcher;
  private key: string;
  private base: string;

  constructor(opts: { key?: string; baseUrl?: string; fetcher?: Fetcher } = {}) {
    this.key = opts.key ?? config.oddsApi.key;
    this.base = opts.baseUrl ?? config.oddsApi.baseUrl;
    this.fetcher =
      opts.fetcher ??
      (async (url) => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 20_000);
        try {
          return await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json' } });
        } finally {
          clearTimeout(t);
        }
      });
  }

  get configured() {
    return this.key.length > 0;
  }

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    if (!this.configured) throw new OddsApiError(0, 'ODDS_API_KEY is not set');
    const qs = new URLSearchParams({ ...params, apiKey: this.key });
    const res = await this.fetcher(`${this.base}${path}?${qs}`);
    const num = (h: string) => {
      const v = res.headers.get(h);
      return v == null || v === '' ? null : Number(v);
    };
    this.quota = { remaining: num('x-requests-remaining'), used: num('x-requests-used'), last: num('x-requests-last'), at: Date.now() };
    const body = await res.json();
    if (res.status !== 200) {
      const msg = (body as { message?: string })?.message ?? `HTTP ${res.status}`;
      throw new OddsApiError(res.status, msg);
    }
    return body as T;
  }

  /** Free: sport list. */
  sports() {
    return this.get<{ key: string; active: boolean; title: string; group: string }[]>('/sports');
  }

  /** Free: upcoming and live fixtures for a league (no odds). */
  events(sportKey: string) {
    return this.get<OddsApiEvent[]>(`/sports/${sportKey}/events`, { dateFormat: 'iso' });
  }

  /** Costs (markets x regions) credits. */
  odds(sportKey: string, markets: string[], region = config.oddsApi.region) {
    return this.get<OddsApiOddsEvent[]>(`/sports/${sportKey}/odds`, {
      regions: region, markets: markets.join(','), oddsFormat: 'decimal', dateFormat: 'iso',
    });
  }

  /** Costs (markets x regions) credits for one event: used for non-featured markets. */
  eventOdds(sportKey: string, eventId: string, markets: string[], region = config.oddsApi.region) {
    return this.get<OddsApiOddsEvent>(`/sports/${sportKey}/events/${encodeURIComponent(eventId)}/odds`, {
      regions: region, markets: markets.join(','), oddsFormat: 'decimal', dateFormat: 'iso',
    });
  }

  /** Costs 1 credit (live/upcoming) or 2 with daysFrom (adds completed games). */
  scores(sportKey: string, daysFrom?: number) {
    return this.get<OddsApiScore[]>(`/sports/${sportKey}/scores`, { dateFormat: 'iso', ...(daysFrom ? { daysFrom: String(daysFrom) } : {}) });
  }
}

/** Credit cost of an odds call, per The Odds API pricing. */
export const oddsCost = (markets: number, regions = 1) => markets * regions;
