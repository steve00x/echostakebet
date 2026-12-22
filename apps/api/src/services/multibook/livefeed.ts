// The live odds feed: one per server, shared by every user. It keeps the latest prices of every
// bookmaker it can get, so surebets are found across all of them within seconds.
//
//  - OddsPapi (ODDSPAPI_API_KEY): one /v4/odds call per match returns every bookmaker on the plan.
//    Matches are refreshed one after another, as often as the request budget allows (at most one call
//    every 0.25 s, OddsPapi's limit). Matches that have a surebet right now, and matches about to kick off,
//    are refreshed first. The budget is spread over what is left of the monthly quota (read from the free
//    /v4/account call) unless BOT_FEED_REQUESTS_PER_MINUTE fixes it.
//  - The Odds API (THE_ODDS_API_KEY): one call per league returns every bookmaker of the chosen regions.
//    Leagues are refreshed stalest first (those with a surebet count four times as stale), within its
//    own credit budget, spread over what is left of the month unless BOT_TOA_CREDITS_PER_MINUTE fixes it.
//  - Admin JSON feeds (a bookmaker source `feed:<url>`), fetched every BOT_FEED_URL_SECONDS.
//  - Readers (a bookmaker source `reader:<site>`, see readers.ts): the bookmaker's own public odds list, read
//    page by page with a pause between pages (BOT_READER_GAP_SECONDS), a full round every BOT_READER_SECONDS.
//    A site that rate-limits or shows a bot check is left alone for a while, never worked around.
// The same match from different providers is joined by kick-off time and team names.
// Bookmakers new to the site are added to the catalogue (tier 4) so users can choose them too. A provider's
// bookmaker is never filed under a Kenyan roster bookmaker of the same name (an international site has
// other prices) unless an admin lists it as one of that bookmaker's sources.
import type { DB } from '../../db.ts';
import { run } from '../../db.ts';
import { listBooks, type Book } from './roster.ts';
import { canonicalListSchema, fromCanonical, type CanonicalFixture, isExcluded, mergeFixtures, type Fixture } from './normalize.ts';
import { OddsPapi, QuotaExceededError, oddspapiToCanonical, opReference } from './sources.ts';
import { TheOddsApi, toaToCanonical, type ToaSport } from './theoddsapi.ts';
import { findSurebets, type SurebetCandidate } from './surebets.ts';
import { READERS, ReaderBlocked, resolveReader, type Reader } from './readers.ts';

export interface FeedConfig {
  apiKey: string | null;
  /** null = spread what is left of the monthly quota until it resets. */
  requestsPerMinute: number | null;
  /** Matches kicking off within this many hours (at most 240). */
  hours: number;
  maxFixtures: number;
  /** Only these OddsPapi tournaments (empty = all soccer). */
  tournamentIds: number[];
  urlEveryMs: number;
  /** Readers: a full round of a site at most this often, and this pause between two pages. */
  readerEveryMs?: number;
  readerGapMs?: number;
  /** Tests only: other readers. */
  readers?: Record<string, Reader>;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  now?: () => number;
  /** Tests only: no wait between calls. */
  minGapMs?: number;
  theOddsApi?: {
    apiKey: string | null; regions: string; markets: string;
    /** League keys, e.g. soccer_epl, or a group such as basketball_* (empty = every active soccer league). */
    sports: string[];
    /** null = spread what is left of the month's credits. */
    creditsPerMinute: number | null;
    baseUrl?: string;
  };
}

type Provider = 'oddspapi' | 'theoddsapi';
// Same bookmaker, different key at a provider.
const ALIASES: Record<Provider, Record<string, string>> = { oddspapi: {}, theoddsapi: { pinnacle: 'pinnacle', onexbet: '1xbet' } };
const TOA_SPORTS_EVERY_MS = 6 * 3600e3;

export const MAX_RPM = 240; // one /v4/odds call every 0.25 s
const LIST_EVERY_MS = 15 * 60e3;
const ACCOUNT_EVERY_MS = 5 * 60e3;
const BOOKS_EVERY_MS = 24 * 3600e3;

interface Entry { fx: Fixture; fetchedAt: number; prevAt: number | null; hot: boolean }
/** An admin agent's round is dropped when the agent stops sending: prices older than this are not used. */
const AGENT_ROUND_MAX_AGE_MS = 5 * 60_000;
interface ReaderState {
  bookId: string; site: string; page: number; roundStart: number; seen: number; nextAt: number; blockedUntil: number;
  fixtures: Map<string, Fixture>; roundKeys: Set<string>; lastRoundAt: number | null; roundS: number | null; calls: number; error: string | null;
}
interface Listed { id: string; start: number }
export interface FeedView { fixtures: Fixture[]; byKey: Map<string, Fixture>; sure: Map<string, SurebetCandidate[]>; builtAt: number }

export interface FeedStatus {
  running: boolean; oddspapi: boolean; budget: 'auto' | 'fixed'; requestsPerMinute: number;
  quota: { limit: number; used: number; resetsAt: string } | null;
  listed: number; fixtures: number; bookmakers: number; surebets: number;
  /** Mean age of the prices held now, and mean time between two refreshes of the same match. */
  avgAgeS: number | null; avgRefreshS: number | null;
  lastUpdateAt: number | null; requests: number; urlFeeds: { bookId: string; ageS: number | null; error: string | null }[];
  lastError: string | null;
  readers: { bookId: string; site: string; matches: number; ageS: number | null; roundS: number | null; calls: number;
    blockedForS: number | null; error: string | null }[];
  theOddsApi: {
    enabled: boolean; leagues: number; leaguesRead: number; creditsPerMinute: number; creditsPerCall: number;
    remaining: number | null; used: number | null; avgRefreshS: number | null; calls: number; lastError: string | null;
  };
}

const isExchange = (bo: Record<string, any>) => {
  for (const m of Object.values<any>(bo.markets ?? {})) {
    for (const o of Object.values<any>(m.outcomes ?? {})) return o?.players?.['0']?.exchangeMeta != null;
  }
  return false;
};
const bookIdFromSlug = (slug: string) => slug.toLowerCase().replace(/\+\d+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'book';

export class LiveFeed {
  private db: DB;
  private cfg: FeedConfig;
  private api: OddsPapi | null;
  private now: () => number;
  private listed: Listed[] = [];
  private listAt = 0;
  private entries = new Map<string, Entry>();
  private urlLists = new Map<string, { at: number; list: Fixture[]; error: string | null; tried: number }>();
  private readerStates = new Map<string, ReaderState>();
  /** Rounds read by an admin's agent in Kenya (readers that only answer from there), shared with everyone. */
  private agentRounds = new Map<string, { bookId: string; site: string; at: number; list: Fixture[] }>();

  /** An admin agent's full round of one site. `readAt` is when the round started (its oldest prices). */
  ingest(bookId: string, site: string, fixtures: CanonicalFixture[], readAt: number): number {
    const list = fromCanonical(fixtures, bookId, `agentreader:${bookId}`, readAt).filter((fx) => !isExcluded(fx));
    this.agentRounds.set(bookId, { bookId, site, at: readAt, list });
    this.lastUpdateAt = this.now();
    this.dirty = true;
    return list.length;
  }

  /** Whether the shared feed has recent prices of this bookmaker from an admin's agent. */
  hasAgentPrices(bookId: string, now = this.now()): boolean {
    const r = this.agentRounds.get(bookId);
    return !!r && now - r.at < AGENT_ROUND_MAX_AGE_MS;
  }
  private slugToBook = new Map<string, string | null>();
  private bookNames = new Map<string, string>();
  private booksAt = 0;
  private books: Book[] = [];
  private catalogueAt = 0;
  private tokens = 3;
  private tokensAt = 0;
  private rpm = 0;
  private quota: FeedStatus['quota'] = null;
  private accountAt = 0;
  private built: FeedView | null = null;
  private dirty = true;
  private sureCache = new Map<string, { sig: string; list: SurebetCandidate[] }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastUpdateAt: number | null = null;
  private lastError: string | null = null;
  private backoffUntil = 0;
  // The Odds API
  private toa: TheOddsApi | null;
  private toaSports: { key: string; title: string; at: number; prevAt: number | null; hot: boolean }[] = [];
  private toaSportsAt = 0;
  private toaLists = new Map<string, Fixture[]>();
  private toaCredits = 0;
  private toaCreditsAt = 0;
  private toaRate = 0;
  private toaBackoffUntil = 0;
  private toaError: string | null = null;
  running = false;

  constructor(db: DB, cfg: FeedConfig) {
    this.db = db;
    this.cfg = cfg;
    this.now = cfg.now ?? Date.now;
    this.api = cfg.apiKey ? new OddsPapi(cfg.apiKey, cfg.fetchImpl ?? fetch, cfg.baseUrl, cfg.minGapMs ?? null) : null;
    this.rpm = Math.min(MAX_RPM, cfg.requestsPerMinute ?? 0);
    const t = cfg.theOddsApi;
    this.toa = t?.apiKey ? new TheOddsApi(t.apiKey, cfg.fetchImpl ?? fetch, t.baseUrl) : null;
    this.toaRate = t?.creditsPerMinute ?? 0;
    this.toaCredits = this.toaCost(); // enough for the first call, which tells us what is left
  }

  private toaCost(): number {
    const t = this.cfg.theOddsApi;
    if (!t) return 0;
    return Math.max(1, t.regions.split(',').filter(Boolean).length) * Math.max(1, t.markets.split(',').filter(Boolean).length);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      let wait = 250;
      try {
        await this.tick();
      } catch (e) {
        this.lastError = (e as Error).message;
        wait = 5000;
      }
      if (this.running) { this.timer = setTimeout(loop, wait); this.timer.unref?.(); }
    };
    void loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }

  /** One step: account and match list when due, then one match refresh if the budget allows, then due JSON feeds. */
  async tick(): Promise<void> {
    const now = this.now();
    if (this.api && now >= this.backoffUntil) {
      try {
        if (now - this.accountAt > ACCOUNT_EVERY_MS) await this.refreshAccount(now);
        if (now - this.listAt > LIST_EVERY_MS || (!this.listed.length && now - this.listAt > 60e3)) {
          if (this.take(now)) await this.refreshList(now);
        } else if (this.take(now)) {
          await this.pollNext(now);
        }
      } catch (e) {
        this.lastError = (e as Error).message;
        if (e instanceof QuotaExceededError) { this.rpm = 0; this.tokens = 0; this.accountAt = now; }
        this.backoffUntil = now + 5000;
      }
    }
    if (this.toa && now >= this.toaBackoffUntil) {
      try {
        if (now - this.toaSportsAt > TOA_SPORTS_EVERY_MS) await this.refreshToaSports(now);
        else if (this.takeToa(now)) await this.pollToa(now);
      } catch (e) {
        this.toaError = (e as Error).message;
        if (e instanceof QuotaExceededError) { this.toaRate = 0; this.toaCredits = 0; }
        this.toaBackoffUntil = now + 5000;
      }
    }
    await this.pollUrls(now);
    await this.pollReaders(now);
  }

  /** One page of one reader per call, when its pause is over. */
  private async pollReaders(now: number): Promise<void> {
    const readers = this.cfg.readers ?? READERS;
    const everyMs = this.cfg.readerEveryMs ?? 60_000;
    const gapMs = this.cfg.readerGapMs ?? 6000;
    for (const b of this.catalogue(now)) {
      if (!b.available) continue;
      for (const src of b.sources) {
        if (src.type !== 'reader') continue;
        const key = `${b.id} ${src.site}`;
        let st = this.readerStates.get(key);
        if (!st) {
          st = { bookId: b.id, site: src.site, page: 0, roundStart: 0, seen: 0, nextAt: 0, blockedUntil: 0, fixtures: new Map(), roundKeys: new Set(),
            lastRoundAt: null, roundS: null, calls: 0, error: null };
          this.readerStates.set(key, st);
        }
        const r = this.cfg.readers ? readers[src.site] : resolveReader(src.site);
        if (!r) { st.error = `no reader called "${src.site}"`; continue; }
        if (now < st.blockedUntil || now < st.nextAt) continue;
        if (st.page === 0) { st.page = 1; st.roundStart = now; st.seen = 0; st.roundKeys = new Set(); }
        try {
          st.calls += 1;
          const res = await r.page(this.cfg.fetchImpl ?? fetch, st.page);
          const at = this.now();
          for (const fx of fromCanonical(canonicalListSchema.parse(res.fixtures), b.id, `reader:${b.id}`, at)) {
            if (isExcluded(fx)) continue;
            st.fixtures.set(fx.key, fx);
            st.roundKeys.add(fx.key);
          }
          st.seen += res.count;
          st.error = null;
          this.lastUpdateAt = at;
          this.dirty = true;
          const done = res.count === 0 || (res.total !== null && st.seen >= res.total) || st.page >= r.maxPages;
          if (!done) { st.page += 1; st.nextAt = at + gapMs; continue; }
          // A full round: matches the site no longer lists are dropped.
          for (const k of st.fixtures.keys()) if (!st.roundKeys.has(k)) st.fixtures.delete(k);
          st.roundS = Math.round((at - st.roundStart) / 1000);
          st.lastRoundAt = at;
          st.page = 0;
          st.nextAt = Math.max(st.roundStart + everyMs, at + gapMs);
        } catch (e) {
          st.error = (e as Error).message.slice(0, 160);
          if (e instanceof ReaderBlocked) { st.blockedUntil = now + e.retryMs; st.page = 0; }
          else st.nextAt = now + Math.max(gapMs, 30_000);
        }
      }
    }
  }

  private takeToa(now: number): boolean {
    const cost = this.toaCost();
    if (this.toaCreditsAt) this.toaCredits = Math.min(Math.max(cost, this.toaRate / 4), this.toaCredits + ((now - this.toaCreditsAt) * this.toaRate) / 60e3);
    this.toaCreditsAt = now;
    if (this.toaCredits < cost) return false;
    this.toaCredits -= cost;
    return true;
  }

  /** The leagues to read. The sports list is free. */
  private async refreshToaSports(now: number): Promise<void> {
    this.toaSportsAt = now;
    const want = this.cfg.theOddsApi!.sports;
    const wanted = (key: string) => (want.length ? want.some((w) => (w.endsWith('*') ? key.startsWith(w.slice(0, -1)) : key === w)) : key.startsWith('soccer_'));
    const rows = await this.toa!.get<ToaSport[]>('/sports');
    const prev = new Map(this.toaSports.map((x) => [x.key, x]));
    this.toaSports = (Array.isArray(rows) ? rows : [])
      .filter((x) => x.active && !x.has_outrights && wanted(x.key) && !isExcluded({ league: x.title }))
      .map((x) => ({ key: x.key, title: x.title, at: prev.get(x.key)?.at ?? 0, prevAt: prev.get(x.key)?.prevAt ?? null, hot: prev.get(x.key)?.hot ?? false }));
    const keep = new Set(this.toaSports.map((x) => x.key));
    for (const k of this.toaLists.keys()) if (!keep.has(k)) { this.toaLists.delete(k); this.dirty = true; }
  }

  private async pollToa(now: number): Promise<void> {
    let sport: (typeof this.toaSports)[number] | null = null;
    let best = -1;
    for (const x of this.toaSports) {
      const score = !x.at ? 1e15 : (now - x.at) * (x.hot ? 4 : 1);
      if (score > best) { best = score; sport = x; }
    }
    if (!sport) return;
    const t = this.cfg.theOddsApi!;
    const events = await this.toa!.get<unknown>(`/sports/${sport.key}/odds`, { regions: t.regions, markets: t.markets, oddsFormat: 'decimal', dateFormat: 'iso' });
    const at = this.now();
    const until = now + Math.min(240, Math.max(1, this.cfg.hours)) * 3600e3;
    const merged = new Map<string, Fixture>();
    for (const [key, book] of toaToCanonical(events)) {
      const bookId = this.bookFor('theoddsapi', key, book.title, now);
      if (!bookId) continue;
      const list = book.fixtures.filter((f) => { const st = Date.parse(f.startTime); return st > now && st <= until; });
      for (const f of fromCanonical(list, bookId, 'toa', at)) {
        const cur = merged.get(f.key);
        if (!cur) merged.set(f.key, f);
        else cur.books[bookId] ??= f.books[bookId]!;
      }
    }
    this.toaLists.set(sport.key, [...merged.values()]);
    sport.prevAt = sport.at || null;
    sport.at = at;
    this.lastUpdateAt = at;
    this.dirty = true;
    this.toaError = null;
    // Spread what is left of the month's credits (a tenth kept spare), unless the rate is fixed.
    if (t.creditsPerMinute === null && this.toa!.remaining !== null) {
      const d = new Date(now);
      const minutes = Math.max(1, (Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - now) / 60e3);
      this.toaRate = (this.toa!.remaining * 0.9) / minutes;
    }
    if (this.toa!.remaining !== null && this.toa!.remaining < this.toaCost()) this.toaRate = 0;
  }

  private catalogue(now: number): Book[] {
    if (now - this.catalogueAt > 30_000 || !this.books.length) {
      this.books = listBooks(this.db);
      this.catalogueAt = now;
      this.slugToBook.clear();
    }
    return this.books;
  }

  private take(now: number): boolean {
    if (this.tokensAt) this.tokens = Math.min(Math.max(1, this.rpm / 4), this.tokens + ((now - this.tokensAt) * this.rpm) / 60e3);
    this.tokensAt = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  private async refreshAccount(now: number): Promise<void> {
    this.accountAt = now;
    let acc: Record<string, any>;
    try { acc = await this.api!.get<Record<string, any>>('/account', {}); } catch (e) {
      if (this.cfg.requestsPerMinute === null) this.rpm = 0;
      throw e;
    }
    const subs = (acc.subscriptions ?? []) as Record<string, any>[];
    const sub = subs.find((s) => s.subscription_id === acc.current_subscription_id) ?? subs.find((s) => s.is_active) ?? subs[0];
    if (!sub) return;
    const limit = Number(sub.request_limit ?? 0);
    const used = Number(sub.request_count ?? 0);
    const d = new Date(now);
    const reset = sub.valid_until ? Date.parse(sub.valid_until) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    this.quota = { limit, used, resetsAt: new Date(reset).toISOString() };
    const left = Math.max(0, limit - used);
    const minutes = Math.max(1, (reset - now) / 60e3);
    // Keep a tenth of what is left for scans and the daily reference data.
    const auto = Math.min(MAX_RPM, (left * 0.9) / minutes);
    this.rpm = left <= 0 ? 0 : this.cfg.requestsPerMinute === null ? auto : Math.min(MAX_RPM, this.cfg.requestsPerMinute);
  }

  private async refreshList(now: number): Promise<void> {
    this.listAt = now;
    if (now - this.booksAt > BOOKS_EVERY_MS) {
      this.booksAt = now;
      const rows = await this.api!.get<{ slug: string; bookmakerName: string }[]>('/bookmakers', {});
      for (const r of Array.isArray(rows) ? rows : []) this.bookNames.set(r.slug, r.bookmakerName);
    }
    const hours = Math.min(240, Math.max(1, this.cfg.hours));
    const rows = await this.api!.get<Record<string, any>[]>('/fixtures', {
      sportId: 10, from: new Date(now).toISOString().slice(0, 19) + 'Z', to: new Date(now + hours * 3600e3).toISOString().slice(0, 19) + 'Z',
      statusId: 0, hasOdds: 'true',
    });
    const want = new Set(this.cfg.tournamentIds);
    this.listed = (Array.isArray(rows) ? rows : [])
      .filter((f) => (!want.size || want.has(Number(f.tournamentId))) && Number(f.statusId ?? 0) === 0
        && !isExcluded({ league: f.tournamentName, home: f.participant1Name, away: f.participant2Name }))
      .map((f) => ({ id: String(f.fixtureId), start: Date.parse(f.startTime) }))
      .filter((f) => f.start > now)
      .sort((a, b) => a.start - b.start)
      .slice(0, this.cfg.maxFixtures);
    const keep = new Set(this.listed.map((f) => f.id));
    for (const id of this.entries.keys()) if (!keep.has(id)) { this.entries.delete(id); this.dirty = true; }
  }

  /** Never-read matches first (soonest kick-off first), then the stalest, with matches that have a surebet
   *  counted four times as stale and matches kicking off within 2 hours twice. */
  private nextFixture(now: number): Listed | null {
    let best: Listed | null = null;
    let bestScore = -1;
    for (const f of this.listed) {
      if (f.start <= now) continue;
      const e = this.entries.get(f.id);
      const score = !e ? 1e15 - f.start / 1e3 : (now - e.fetchedAt) * (e.hot ? 4 : 1) * (f.start - now < 2 * 3600e3 ? 2 : 1);
      if (score > bestScore) { best = f; bestScore = score; }
    }
    return best;
  }

  /** The site's bookmaker for a provider's key, adding it to the catalogue (tier 4) if new. */
  private bookFor(provider: Provider, key: string, name: string | null, now: number): string | null {
    const cacheKey = `${provider}:${key}`;
    if (this.slugToBook.has(cacheKey)) return this.slugToBook.get(cacheKey)!;
    const books = this.catalogue(now);
    const listed = (b: Book) => b.sources.some((s) => (s.type === 'oddspapi' && provider === 'oddspapi' && s.slug === key)
      || (s.type === 'theoddsapi' && provider === 'theoddsapi' && s.key === key));
    let id = ALIASES[provider][key] ?? books.find(listed)?.id ?? null;
    if (!id) {
      const base = bookIdFromSlug(key);
      const same = books.find((b) => b.id === base);
      // A bookmaker another provider already added (tier 4) is the same brand: use it. A roster bookmaker
      // (a Kenyan site) is not: keep the international one apart.
      id = !same || same.tier === 4 ? base : `${base.slice(0, 25)}-intl`;
      const source = provider === 'oddspapi' ? { type: 'oddspapi', slug: key } : { type: 'theoddsapi', key };
      const row = books.find((b) => b.id === id);
      if (!row) {
        run(this.db, "INSERT OR IGNORE INTO mb_books (id, name, tier, role, url, sources) VALUES (?, ?, 4, 'betting', '', ?)",
          id, (name ?? this.bookNames.get(key) ?? key).slice(0, 60), JSON.stringify([source]));
      } else if (!listed(row)) {
        run(this.db, 'UPDATE mb_books SET sources = ? WHERE id = ?', JSON.stringify([...row.sources, source]), id);
      }
      this.catalogueAt = 0;
    }
    const book = this.catalogue(now).find((b) => b.id === id);
    const use = book && book.available ? id : null;
    this.slugToBook.set(cacheKey, use);
    return use;
  }

  private async pollNext(now: number): Promise<void> {
    const f = this.nextFixture(now);
    if (!f) return;
    const ref = await opReference(this.api!, now);
    const resp = await this.api!.get<Record<string, any>>('/odds', { fixtureId: f.id });
    const at = this.now();
    const prev = this.entries.get(f.id);
    if (Number(resp.statusId ?? 0) !== 0) { this.entries.delete(f.id); this.listed = this.listed.filter((x) => x.id !== f.id); this.dirty = true; return; }
    let fx: Fixture | null = null;
    for (const [slug, bo] of Object.entries<Record<string, any>>(resp.bookmakerOdds ?? {})) {
      if (isExchange(bo)) continue; // exchanges charge commission: their prices aren't comparable
      const bookId = this.bookFor('oddspapi', slug, null, now);
      if (!bookId) continue;
      const canon = oddspapiToCanonical([resp], slug, ref);
      if (!canon.length) continue;
      const one = fromCanonical(canon, bookId, 'oddspapi', at)[0]!;
      if (!fx) fx = one;
      else fx.books[bookId] ??= one.books[bookId]!;
    }
    if (!fx) { this.entries.delete(f.id); this.dirty = true; return; }
    this.entries.set(f.id, { fx, fetchedAt: at, prevAt: prev?.fetchedAt ?? null, hot: prev?.hot ?? false });
    this.lastUpdateAt = at;
    this.dirty = true;
  }

  private async pollUrls(now: number): Promise<void> {
    const fetchImpl = this.cfg.fetchImpl ?? fetch;
    for (const b of this.catalogue(now)) {
      if (!b.available) continue;
      for (const src of b.sources) {
        if (src.type !== 'feed') continue;
        const key = `${b.id} ${src.url}`;
        const cur = this.urlLists.get(key);
        if (cur && now - cur.tried < this.cfg.urlEveryMs) continue;
        try {
          const resp = await fetchImpl(src.url, { signal: AbortSignal.timeout(10_000) });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const body = (await resp.json()) as { fixtures?: unknown };
          const at = this.now();
          this.urlLists.set(key, { at, tried: now, error: null, list: fromCanonical(canonicalListSchema.parse(body.fixtures ?? []), b.id, `feed:${b.id}`, at) });
          this.lastUpdateAt = at;
        } catch (e) {
          this.urlLists.set(key, { at: cur?.at ?? 0, list: cur?.list ?? [], tried: now, error: (e as Error).message.slice(0, 120) });
        }
        this.dirty = true;
      }
    }
  }

  /** Every match with every bookmaker's prices, and the surebets of each match (all bookmakers except
   *  references). Rebuilt at most once a second; a match's surebets are recomputed only when its prices change. */
  view(now = this.now()): FeedView {
    if (this.built && (!this.dirty || now - this.built.builtAt < 1000)) return this.built;
    const refs = new Set(this.catalogue(now).filter((b) => b.role === 'reference').map((b) => b.id));
    const fromOp = [...this.entries.values()].map((e) => e.fx).filter((fx) => Date.parse(fx.startTime) > now);
    const fromToa = [...this.toaLists.values()].flat().filter((fx) => Date.parse(fx.startTime) > now);
    const fromReaders = [...this.readerStates.values()].map((st) => [...st.fixtures.values()].filter((fx) => Date.parse(fx.startTime) > now));
    for (const r of this.agentRounds.values()) if (now - r.at < AGENT_ROUND_MAX_AGE_MS) fromReaders.push(r.list.filter((fx) => Date.parse(fx.startTime) > now));
    const fixtures = mergeFixtures([fromOp, fromToa, ...[...this.urlLists.values()].map((u) => u.list.filter((fx) => Date.parse(fx.startTime) > now)), ...fromReaders]);
    const sure = new Map<string, SurebetCandidate[]>();
    const cache = new Map<string, { sig: string; list: SurebetCandidate[] }>();
    for (const fx of fixtures) {
      const sig = Object.entries(fx.books).map(([b, o]) => `${b}:${o.at ?? 0}`).join(',');
      const hit = this.sureCache.get(fx.key);
      const list = hit && hit.sig === sig ? hit.list : findSurebets([fx], { exclude: refs });
      cache.set(fx.key, { sig, list });
      if (list.length) sure.set(fx.key, list);
    }
    this.sureCache = cache;
    for (const e of this.entries.values()) e.hot = sure.has(e.fx.key);
    const hotIds = new Set(fixtures.filter((f) => sure.has(f.key)).flatMap((f) => f.ids));
    for (const x of this.toaSports) x.hot = (this.toaLists.get(x.key) ?? []).some((f) => f.ids.some((id) => hotIds.has(id)));
    this.built = { fixtures, byKey: new Map(fixtures.map((f) => [f.key, f])), sure, builtAt: now };
    this.dirty = false;
    return this.built;
  }

  status(now = this.now()): FeedStatus {
    const v = this.view(now);
    const books = new Set<string>();
    let ageSum = 0;
    let ageN = 0;
    for (const fx of v.fixtures) {
      for (const [b, o] of Object.entries(fx.books)) {
        books.add(b);
        if (o.at !== undefined) { ageSum += now - o.at; ageN += 1; }
      }
    }
    const gaps = [...this.entries.values()].filter((e) => e.prevAt !== null).map((e) => e.fetchedAt - e.prevAt!);
    return {
      running: this.running, oddspapi: !!this.api, budget: this.cfg.requestsPerMinute === null ? 'auto' : 'fixed',
      requestsPerMinute: Math.round(this.rpm * 10) / 10, quota: this.quota,
      listed: this.listed.length, fixtures: v.fixtures.length, bookmakers: books.size,
      surebets: [...v.sure.values()].reduce((n, l) => n + l.length, 0),
      avgAgeS: ageN ? Math.round(ageSum / ageN / 100) / 10 : null,
      avgRefreshS: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length / 100) / 10 : null,
      lastUpdateAt: this.lastUpdateAt, requests: this.api?.calls ?? 0,
      urlFeeds: [...this.urlLists.entries()].map(([k, u]) => ({ bookId: k.split(' ')[0]!, ageS: u.at ? Math.round((now - u.at) / 1000) : null, error: u.error })),
      lastError: this.lastError,
      readers: [...this.readerStates.values()].map((st) => ({
        bookId: st.bookId, site: st.site, matches: st.fixtures.size, ageS: st.lastRoundAt ? Math.round((now - st.lastRoundAt) / 1000) : null,
        roundS: st.roundS, calls: st.calls, blockedForS: st.blockedUntil > now ? Math.round((st.blockedUntil - now) / 1000) : null, error: st.error,
      })).concat([...this.agentRounds.values()].map((r) => ({
        bookId: r.bookId, site: `${r.site} (admin agent)`, matches: r.list.length, ageS: Math.round((now - r.at) / 1000), roundS: null, calls: 0, blockedForS: null,
        error: now - r.at >= AGENT_ROUND_MAX_AGE_MS ? 'no round from the agent for 5 minutes: not used' : null,
      }))),
      theOddsApi: (() => {
        const read = this.toaSports.filter((x) => x.at);
        const gaps = read.filter((x) => x.prevAt).map((x) => x.at - x.prevAt!);
        return {
          enabled: !!this.toa, leagues: this.toaSports.length, leaguesRead: read.length, creditsPerMinute: Math.round(this.toaRate * 10) / 10,
          creditsPerCall: this.toaCost(), remaining: this.toa?.remaining ?? null, used: this.toa?.used ?? null,
          avgRefreshS: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length / 100) / 10 : null,
          calls: this.toa?.calls ?? 0, lastError: this.toaError,
        };
      })(),
    };
  }
}

// One feed per database (the server has one; tests make their own).
const feeds = new WeakMap<DB, LiveFeed>();
export function liveFeedFor(db: DB, cfg?: FeedConfig): LiveFeed {
  let f = feeds.get(db);
  if (!f || cfg) {
    f?.stop();
    f = new LiveFeed(db, cfg ?? { apiKey: null, requestsPerMinute: 0, hours: 48, maxFixtures: 500, tournamentIds: [], urlEveryMs: 10_000 });
    feeds.set(db, f);
  }
  return f;
}
