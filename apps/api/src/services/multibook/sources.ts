// Where odds come from. Each bookmaker lists its sources in order; the first that has odds wins:
//  - oddspapi: OddsPapi v4 (optional, ODDSPAPI_API_KEY). Shared by all users, cached.
//  - agent:    odds the user's own agent read from the bookmaker's site on their computer.
//  - feed:     any JSON URL an admin sets, returning { fixtures: [canonical fixtures] }.
import { all, run, type DB } from '../../db.ts';
import type { Book, OddsSource } from './roster.ts';
import { canonicalListSchema, fromCanonical, marketKey, type CanonicalFixture, type Fixture } from './normalize.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const AGENT_ODDS_MAX_AGE_MS = 15 * 60e3;

export class QuotaExceededError extends Error {}

// Minimum gap between two calls to the same endpoint (OddsPapi's rate limits).
const GAP_MS: Record<string, number> = { '/odds': 250, '/fixture': 250, '/historical-odds': 3000 };

/** Minimal OddsPapi v4 client: key in the apiKey query parameter, the endpoint's gap between calls, retries on 429. */
export class OddsPapi {
  private last = new Map<string, number>();
  private apiKey: string;
  private fetchImpl: typeof fetch;
  private baseUrl: string;
  private minGapMs: number | null;
  /** Calls made, for the feed's statistics. */
  calls = 0;
  constructor(apiKey: string, fetchImpl: typeof fetch = fetch, baseUrl = 'https://api.oddspapi.io/v4', minGapMs: number | null = null) {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
    this.minGapMs = minGapMs;
  }

  async get<T>(path: string, params: Record<string, string | number>): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    url.searchParams.set('apiKey', this.apiKey);
    for (let attempt = 1; ; attempt++) {
      const wait = (this.minGapMs ?? GAP_MS[path] ?? 500) - (Date.now() - (this.last.get(path) ?? 0));
      if (wait > 0) await sleep(wait);
      this.last.set(path, Date.now());
      this.calls += 1;
      const resp = await this.fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
      const text = await resp.text();
      if (resp.status === 200) return JSON.parse(text) as T;
      let err: { code?: string; message?: string; retryMs?: number } = {};
      try { const b = JSON.parse(text); err = b.error ?? b; } catch { /* not JSON */ }
      if (err.code === 'REQUEST_LIMIT_EXCEEDED') throw new QuotaExceededError('OddsPapi request quota used up');
      if ((resp.status === 429 || resp.status >= 500) && attempt < 4) { await sleep(err.retryMs ?? 1000 * attempt); continue; }
      throw new Error(`OddsPapi ${path}: HTTP ${resp.status} ${err.code ?? ''}`.trim());
    }
  }
}

export interface OpMarket { marketId: number; marketType: string; period: string; handicap: number; outcomes: { outcomeId: number; outcomeName: string }[] }
export interface OpReference { markets: Map<number, OpMarket>; names: Record<string, string>; leagues: Record<string, string> }
const TYPE: Record<string, string> = { spreads: 'ah' };

/** OddsPapi /odds-by-tournaments → canonical fixtures for one bookmaker slug. */
export function oddspapiToCanonical(resp: unknown, slug: string, ref: OpReference): CanonicalFixture[] {
  const out: CanonicalFixture[] = [];
  for (const fx of (Array.isArray(resp) ? resp : []) as Record<string, any>[]) {
    const bo = fx.bookmakerOdds?.[slug];
    if (!bo || bo.bookmakerIsActive === false || bo.suspended) continue;
    const markets: CanonicalFixture['markets'] = [];
    for (const [mid, m] of Object.entries<any>(bo.markets ?? {})) {
      const cat = ref.markets.get(Number(mid));
      if (!cat || m.marketActive === false) continue;
      const type = TYPE[cat.marketType] ?? cat.marketType;
      const outcomes = [];
      for (const [oid, o] of Object.entries<any>(m.outcomes ?? {})) {
        const price = o.players?.['0']?.price;
        const name = cat.outcomes.find((x) => x.outcomeId === Number(oid))?.outcomeName;
        if (!name || typeof price !== 'number' || price < 1.01) continue;
        const key = type === 'ah' ? (name === '1' ? 'home' : 'away') : name.toLowerCase();
        outcomes.push({ key, odds: price, active: o.players['0'].active !== false && o.active !== false });
      }
      if (outcomes.length >= 2) markets.push({ type, period: cat.period, line: cat.handicap ?? 0, outcomes });
    }
    const home = ref.names[String(fx.participant1Id)] ?? fx.participant1Name;
    const away = ref.names[String(fx.participant2Id)] ?? fx.participant2Name;
    if (!home || !away || !markets.length) continue;
    out.push({ fixtureId: String(fx.fixtureId), league: ref.leagues[String(fx.tournamentId)] ?? '', home, away,
      startTime: fx.startTime, statusId: fx.statusId ?? 0, markets });
  }
  return out;
}

export interface OddsDeps {
  oddspapiKey?: string | null;
  tournamentIds?: number[];
  fetchImpl?: typeof fetch;
  cacheMs?: number;
  now?: () => number;
}

// Shared odds (oddspapi, feeds) cached per source for all users.
const cache = new Map<string, { at: number; data: CanonicalFixture[] }>();
let reference: { at: number; ref: OpReference } | null = null;
export function clearOddsCache(): void { cache.clear(); reference = null; }

export async function opReference(api: OddsPapi, now: number): Promise<OpReference> {
  if (reference && now - reference.at < 864e5) return reference.ref;
  const markets = await api.get<OpMarket[]>('/markets', { language: 'en' });
  const parts = await api.get<Record<string, string> | { participantId: number; participantName: string }[]>('/participants', { sportId: 10, language: 'en' });
  const tours = await api.get<{ tournamentId: number; tournamentName: string; categoryName?: string }[]>('/tournaments', { sportId: 10, language: 'en' });
  const names = Array.isArray(parts) ? Object.fromEntries(parts.map((p) => [String(p.participantId), p.participantName])) : parts;
  const ref = { markets: new Map(markets.map((m) => [m.marketId, m])), names,
    leagues: Object.fromEntries(tours.map((t) => [String(t.tournamentId), `${t.categoryName ?? ''} ${t.tournamentName}`.trim()])) };
  reference = { at: now, ref };
  return ref;
}

async function shared(src: OddsSource, deps: OddsDeps, now: number): Promise<CanonicalFixture[]> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const ttl = deps.cacheMs ?? 300_000;
  const key = src.type === 'oddspapi' ? `op:${src.slug}:${(deps.tournamentIds ?? []).join(',')}` : src.type === 'feed' ? `feed:${src.url}` : '';
  const hit = cache.get(key);
  if (hit && now - hit.at < ttl) return hit.data;
  let data: CanonicalFixture[] = [];
  if (src.type === 'oddspapi') {
    if (!deps.oddspapiKey) throw new Error('no OddsPapi key on this server');
    if (!deps.tournamentIds?.length) throw new Error('no tournaments set (BOT_TOURNAMENT_IDS)');
    const api = new OddsPapi(deps.oddspapiKey, fetchImpl);
    const ref = await opReference(api, now);
    for (let i = 0; i < deps.tournamentIds.length; i += 5) {
      const resp = await api.get('/odds-by-tournaments', { tournamentIds: deps.tournamentIds.slice(i, i + 5).join(','), bookmaker: src.slug });
      data.push(...oddspapiToCanonical(resp, src.slug, ref));
    }
  } else if (src.type === 'feed') {
    const resp = await fetchImpl(src.url, { signal: AbortSignal.timeout(15_000) });
    if (!resp.ok) throw new Error(`feed HTTP ${resp.status}`);
    const body = (await resp.json()) as { fixtures?: unknown };
    data = canonicalListSchema.parse(body.fixtures ?? []);
  }
  cache.set(key, { at: now, data });
  return data;
}

/** Saves odds the user's agent read from a bookmaker's site. */
export function saveAgentOdds(db: DB, userId: number, bookId: string, fixtures: CanonicalFixture[], now = Date.now()): void {
  run(db, `INSERT INTO mb_agent_odds (user_id, book_id, fixtures, received_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, book_id) DO UPDATE SET fixtures = excluded.fixtures, received_at = excluded.received_at`,
  userId, bookId, JSON.stringify(fixtures), now);
}

function agentOdds(db: DB, userId: number, bookId: string, now: number): CanonicalFixture[] | null {
  const row = all(db, 'SELECT fixtures, received_at FROM mb_agent_odds WHERE user_id = ? AND book_id = ?', userId, bookId)[0];
  if (!row || now - Number(row.received_at) > AGENT_ODDS_MAX_AGE_MS) return null;
  return JSON.parse(String(row.fixtures)) as CanonicalFixture[];
}

export interface CollectedOdds { lists: Fixture[][]; used: Record<string, string>; errors: string[] }

/** Odds for each bookmaker from its first source that has them. */
export async function collectOdds(db: DB, userId: number, books: Book[], deps: OddsDeps = {}): Promise<CollectedOdds> {
  const now = deps.now?.() ?? Date.now();
  const lists: Fixture[][] = [];
  const used: Record<string, string> = {};
  const errors: string[] = [];
  for (const book of books) {
    const tried: string[] = [];
    for (const src of book.sources) {
      try {
        if (src.type === 'theoddsapi') { tried.push('theoddsapi: used by the live feed only'); continue; }
        if (src.type === 'reader') { tried.push(`reader:${src.site}: used by the live feed only`); continue; }
        const data = src.type === 'agent' ? agentOdds(db, userId, book.id, now) : await shared(src, deps, now);
        if (!data?.length) { tried.push(`${src.type}: no odds`); continue; }
        lists.push(fromCanonical(data, book.id, src.type === 'oddspapi' ? 'oddspapi' : `${src.type}:${book.id}`));
        used[book.id] = src.type;
        break;
      } catch (e) {
        tried.push(`${src.type}: ${(e as Error).message}`);
        if (e instanceof QuotaExceededError) break;
      }
    }
    if (!used[book.id]) errors.push(`${book.name}: ${tried.join('; ') || 'no odds source'}`);
  }
  return { lists, used, errors };
}

export { marketKey };
