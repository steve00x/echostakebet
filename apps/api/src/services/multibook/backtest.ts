// Backtesting the bot on past matches, and predictions for upcoming ones.
//
// 1. Collect (admin): finished matches from OddsPapi, each one's price history at the chosen bookmakers
//    (historical odds are free and don't use the request quota: up to 3 bookmakers a call, one call every
//    3 s, finished matches only, data since January 2026) and its results (settlements: 1 request each).
// 2. Backtest (any user, free): replays the bot's value rule at a chosen time before kick-off. The
//    reference (Pinnacle) is devigged into fair chances; the best price among the chosen bookmakers is a bet
//    when it beats the fair price by the minimum EV. Bets are settled with the real results. Also counts
//    the surebets there were, how far the bookmakers' prices differ, and how accurate the fair chances were.
// 3. Predictions: each upcoming match's chances from the reference's current prices, corrected by how
//    accurate the same chances proved on past matches. They are chances, not certainties.
import { z } from 'zod';
import { all, one, run, tx, type DB } from '../../db.ts';
import { devig } from './strategy.ts';
import { OddsPapi, opReference, QuotaExceededError, type OpReference } from './sources.ts';
import { listBooks } from './roster.ts';
import type { Fixture } from './normalize.ts';

/** [minutes before kick-off, price, active 1/0], earliest first. */
export type Hist = [number, number, number][];
export type Result = 'WIN' | 'LOSE' | 'HALFWIN' | 'HALFLOSS' | 'PUSH' | 'CANCELLED' | 'UNDECIDED';
const MAX_MINUTES = 7 * 24 * 60;
const TOTAL_LINES = [1.5, 2.5, 3.5];

/** The bot's market key and outcome for an OddsPapi market, or null for markets the backtest skips. */
function marketOf(ref: OpReference, marketId: string, outcomeId: string): { mk: string; type: string; outcome: string } | null {
  const m = ref.markets.get(Number(marketId));
  if (!m || (m.period ?? 'fulltime') !== 'fulltime') return null;
  const type = m.marketType === 'bothteamsscore' ? 'btts' : m.marketType;
  if (type !== '1x2' && type !== 'btts' && !(type === 'totals' && TOTAL_LINES.includes(m.handicap))) return null;
  const name = m.outcomes.find((o) => o.outcomeId === Number(outcomeId))?.outcomeName;
  if (!name) return null;
  const line = type === 'totals' ? m.handicap : 0;
  return { mk: `${type}|fulltime|${line}`, type, outcome: name.toLowerCase() };
}

const records = (players: unknown): Record<string, unknown>[] => {
  const p = (players as Record<string, unknown> | undefined)?.['0'];
  return Array.isArray(p) ? p : p && typeof p === 'object' ? [p as Record<string, unknown>] : [];
};

/** OddsPapi /historical-odds → {book: {market: {outcome: history}}}, books keyed by our id. */
export function parseHistorical(resp: unknown, ref: OpReference, slugToBook: Record<string, string>, kickoff: number) {
  const out: Record<string, Record<string, Record<string, Hist>>> = {};
  const books = (resp as { bookmakers?: Record<string, { markets?: Record<string, { outcomes?: Record<string, { players?: unknown }> }> }> })?.bookmakers ?? {};
  for (const [slug, b] of Object.entries(books)) {
    const book = slugToBook[slug];
    if (!book) continue;
    for (const [mid, m] of Object.entries(b.markets ?? {})) {
      for (const [oid, o] of Object.entries(m.outcomes ?? {})) {
        const k = marketOf(ref, mid, oid);
        if (!k) continue;
        const hist: Hist = [];
        for (const r of records(o.players)) {
          const at = Date.parse(String(r.createdAt ?? r.changedAt ?? ''));
          const price = Number(r.price);
          if (!Number.isFinite(at) || !(price >= 1.01)) continue;
          const mins = Math.round((kickoff - at) / 60e3);
          if (mins < 0 || mins > MAX_MINUTES) continue;
          hist.push([mins, Math.round(price * 1000) / 1000, r.active === false ? 0 : 1]);
        }
        if (!hist.length) continue;
        hist.sort((a, c) => c[0] - a[0]);
        ((out[book] ??= {})[k.mk] ??= {})[k.outcome] = hist;
      }
    }
  }
  return out;
}

/** OddsPapi /settlements → {market: {outcome: result}}. */
export function parseSettlements(resp: unknown, ref: OpReference) {
  const out: Record<string, Record<string, Result>> = {};
  const markets = (resp as { markets?: Record<string, { outcomes?: Record<string, { players?: unknown }> }> })?.markets ?? {};
  for (const [mid, m] of Object.entries(markets)) {
    for (const [oid, o] of Object.entries(m.outcomes ?? {})) {
      const k = marketOf(ref, mid, oid);
      const r = records(o.players)[0]?.result;
      if (k && typeof r === 'string') (out[k.mk] ??= {})[k.outcome] = r.toUpperCase() as Result;
    }
  }
  return out;
}

// ---- 1. collecting (admin) ----

export const collectSchema = z.object({
  tournamentIds: z.array(z.number().int().positive()).min(1).max(30),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Our bookmaker ids; those with an OddsPapi slug are collected. Pinnacle is always added. */
  books: z.array(z.string()).min(1).max(12),
  /** Most requests this run may spend (fixture lists and results; past odds are free). */
  maxQuota: z.number().int().min(1).max(5000).default(100),
});
export type CollectOptions = z.infer<typeof collectSchema>;

export interface CollectStatus {
  running: boolean; startedAt: number | null; finishedAt: number | null; step: string;
  matches: number; oddsDone: number; resultsDone: number; quotaUsed: number; errors: string[];
}
const jobs = new WeakMap<DB, CollectStatus>();
const idle = (): CollectStatus => ({ running: false, startedAt: null, finishedAt: null, step: '', matches: 0, oddsDone: 0, resultsDone: 0, quotaUsed: 0, errors: [] });
export const collectStatus = (db: DB): CollectStatus => jobs.get(db) ?? idle();

export function slugsFor(db: DB, bookIds: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const b of listBooks(db)) {
    if (!bookIds.includes(b.id) && b.id !== 'pinnacle') continue;
    const op = b.sources.find((s) => s.type === 'oddspapi');
    if (op?.type === 'oddspapi') map[op.slug] = b.id;
  }
  return map;
}

/** Collects past matches, their prices and results. Runs in the background; follow it with collectStatus. */
export async function collectHistory(db: DB, api: OddsPapi, o: CollectOptions, now = () => Date.now()): Promise<CollectStatus> {
  if (collectStatus(db).running) throw new Error('A collection is already running');
  const st: CollectStatus = { ...idle(), running: true, startedAt: now() };
  jobs.set(db, st);
  const slugToBook = slugsFor(db, o.books);
  const slugs = Object.keys(slugToBook);
  const spend = () => { if (st.quotaUsed >= o.maxQuota) throw new QuotaExceededError(`stopped at the limit of ${o.maxQuota} requests for this run`); st.quotaUsed += 1; };
  try {
    if (!slugs.length) throw new Error('none of these bookmakers is on OddsPapi');
    st.step = 'Loading the market list';
    const ref = await opReference(api, now());
    // Finished matches of each league.
    for (const t of o.tournamentIds) {
      st.step = `Listing finished matches of league ${t}`;
      spend();
      const list = await api.get<Record<string, unknown>[]>('/fixtures', { tournamentId: t, from: `${o.from}T00:00:00Z`, to: `${o.to}T23:59:59Z`, statusId: 2 });
      for (const f of Array.isArray(list) ? list : []) {
        if (f.statusId !== undefined && Number(f.statusId) !== 2) continue;
        const start = Date.parse(String(f.startTime ?? ''));
        if (!f.fixtureId || !Number.isFinite(start)) continue;
        const league = ref.leagues[String(f.tournamentId ?? t)] ?? String(f.tournamentName ?? '');
        const home = ref.names[String(f.participant1Id)] ?? String(f.participant1Name ?? '');
        const away = ref.names[String(f.participant2Id)] ?? String(f.participant2Name ?? '');
        if (!home || !away) continue;
        run(db, `INSERT INTO bt_fixtures (fixture_id, tournament_id, league, home, away, start_time) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(fixture_id) DO NOTHING`, String(f.fixtureId), t, league, home, away, start);
        st.matches += 1;
      }
    }
    const fromMs = Date.parse(`${o.from}T00:00:00Z`);
    const toMs = Date.parse(`${o.to}T23:59:59Z`);
    const todo = all(db, 'SELECT fixture_id, start_time, odds_at, settled_at FROM bt_fixtures WHERE tournament_id IN (' + o.tournamentIds.map(() => '?').join(',') + ') AND start_time BETWEEN ? AND ? ORDER BY start_time',
      ...o.tournamentIds, fromMs, toMs);
    // Price history: free, 3 bookmakers a call.
    for (const f of todo) {
      if (f.odds_at) { st.oddsDone += 1; continue; }
      const id = String(f.fixture_id);
      st.step = `Past odds: ${st.oddsDone + 1} of ${todo.length}`;
      tx(db, () => run(db, 'DELETE FROM bt_odds WHERE fixture_id = ?', id));
      for (let i = 0; i < slugs.length; i += 3) {
        const resp = await api.get('/historical-odds', { fixtureId: id, bookmakers: slugs.slice(i, i + 3).join(',') });
        const parsed = parseHistorical(resp, ref, slugToBook, Number(f.start_time));
        tx(db, () => {
          for (const [book, ms] of Object.entries(parsed)) for (const [mk, os] of Object.entries(ms)) for (const [oc, h] of Object.entries(os)) {
            run(db, 'INSERT OR REPLACE INTO bt_odds (fixture_id, book, market, outcome, history) VALUES (?, ?, ?, ?, ?)', id, book, mk, oc, JSON.stringify(h));
          }
        });
      }
      run(db, 'UPDATE bt_fixtures SET odds_at = ? WHERE fixture_id = ?', now(), id);
      st.oddsDone += 1;
    }
    // Results: 1 request each, within the limit.
    for (const f of todo) {
      if (f.settled_at) { st.resultsDone += 1; continue; }
      const id = String(f.fixture_id);
      st.step = `Results: ${st.resultsDone + 1} of ${todo.length}`;
      spend();
      const parsed = parseSettlements(await api.get('/settlements', { fixtureId: id }), ref);
      tx(db, () => {
        for (const [mk, os] of Object.entries(parsed)) for (const [oc, r] of Object.entries(os)) {
          run(db, 'INSERT OR REPLACE INTO bt_results (fixture_id, market, outcome, result) VALUES (?, ?, ?, ?)', id, mk, oc, r);
        }
        if (Object.keys(parsed).length) run(db, 'UPDATE bt_fixtures SET settled_at = ? WHERE fixture_id = ?', now(), id);
      });
      st.resultsDone += 1;
    }
    st.step = 'Done';
  } catch (e) {
    st.errors.push((e as Error).message.slice(0, 300));
    st.step = e instanceof QuotaExceededError ? 'Stopped: request limit reached (run again to carry on)' : 'Stopped by an error';
  } finally {
    st.running = false;
    st.finishedAt = now();
  }
  return st;
}

export function dataSummary(db: DB) {
  const r = one(db, 'SELECT COUNT(*) AS n, SUM(odds_at IS NOT NULL AND settled_at IS NOT NULL) AS ready, MIN(start_time) AS a, MAX(start_time) AS b FROM bt_fixtures')!;
  const leagues = all(db, 'SELECT league, COUNT(*) AS n FROM bt_fixtures WHERE odds_at IS NOT NULL AND settled_at IS NOT NULL GROUP BY league ORDER BY n DESC')
    .map((x) => ({ name: String(x.league), matches: Number(x.n) }));
  const books = all(db, 'SELECT book, COUNT(DISTINCT fixture_id) AS n FROM bt_odds GROUP BY book ORDER BY n DESC').map((x) => ({ id: String(x.book), matches: Number(x.n) }));
  return { matches: Number(r.n), ready: Number(r.ready ?? 0), from: r.a ? Number(r.a) : null, to: r.b ? Number(r.b) : null, leagues, books };
}

// ---- 2. the backtest ----

export const backtestSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  leagues: z.array(z.string().max(120)).max(50).default([]),
  books: z.array(z.string().max(40)).min(1).max(20),
  reference: z.enum(['pinnacle', 'bet365']).default('pinnacle'),
  markets: z.array(z.enum(['1x2', 'totals', 'btts'])).min(1).default(['1x2', 'totals', 'btts']),
  hoursBefore: z.number().min(0).max(72).default(2),
  minEvPct: z.number().min(0).max(50).default(3),
  maxOdds: z.number().min(1.1).max(50).default(6),
  staking: z.enum(['flat', 'kelly']).default('flat'),
  stakeKes: z.number().int().min(10).max(1_000_000).default(100),
  bankrollKes: z.number().int().min(100).max(100_000_000).default(10_000),
  kellyFraction: z.number().min(0.05).max(1).default(0.25),
});
export type BacktestParams = z.infer<typeof backtestSchema>;

interface Past { id: string; league: string; home: string; away: string; start: number; odds: Record<string, Record<string, Record<string, Hist>>>; results: Record<string, Record<string, Result>> }

function loadPast(db: DB, p: { from?: string; to?: string; leagues?: string[] }): Past[] {
  const from = p.from ? Date.parse(`${p.from}T00:00:00Z`) : 0;
  const to = p.to ? Date.parse(`${p.to}T23:59:59Z`) : 8.64e15;
  const fx = all(db, 'SELECT * FROM bt_fixtures WHERE odds_at IS NOT NULL AND settled_at IS NOT NULL AND start_time BETWEEN ? AND ? ORDER BY start_time', from, to)
    .filter((f) => !p.leagues?.length || p.leagues.includes(String(f.league)));
  const byId = new Map<string, Past>(fx.map((f) => [String(f.fixture_id), { id: String(f.fixture_id), league: String(f.league), home: String(f.home), away: String(f.away), start: Number(f.start_time), odds: {}, results: {} }]));
  if (!byId.size) return [];
  for (const r of all(db, 'SELECT o.* FROM bt_odds o JOIN bt_fixtures f ON f.fixture_id = o.fixture_id WHERE f.odds_at IS NOT NULL AND f.settled_at IS NOT NULL AND f.start_time BETWEEN ? AND ?', from, to)) {
    const f = byId.get(String(r.fixture_id));
    if (f) ((f.odds[String(r.book)] ??= {})[String(r.market)] ??= {})[String(r.outcome)] = JSON.parse(String(r.history)) as Hist;
  }
  for (const r of all(db, 'SELECT r.* FROM bt_results r JOIN bt_fixtures f ON f.fixture_id = r.fixture_id WHERE f.start_time BETWEEN ? AND ?', from, to)) {
    const f = byId.get(String(r.fixture_id));
    if (f) (f.results[String(r.market)] ??= {})[String(r.outcome)] = r.result as Result;
  }
  return [...byId.values()];
}

/** The price on offer `mins` minutes before kick-off: the last change at or before then, if active. */
export function priceAt(h: Hist | undefined, mins: number): number | null {
  if (!h) return null;
  let cur: Hist[number] | null = null;
  for (const r of h) { if (r[0] >= mins) cur = r; else break; }
  return cur && cur[2] ? cur[1] : null;
}

const OUTCOMES: Record<string, string[]> = { '1x2': ['1', 'x', '2'], totals: ['over', 'under'], btts: ['yes', 'no'] };
const typeOf = (mk: string) => mk.split('|')[0]!;

/** Fair chances from the reference at `mins` before kick-off, or null without a full, active set. */
function fairAt(f: Past, refBook: string, mk: string, mins: number): Record<string, number> | null {
  const outs = OUTCOMES[typeOf(mk)];
  const m = f.odds[refBook]?.[mk];
  if (!outs || !m) return null;
  const prices = outs.map((o) => priceAt(m[o], mins));
  if (prices.some((x) => x === null)) return null;
  const p = devig(prices as number[]);
  return Object.fromEntries(outs.map((o, i) => [o, p[i]!]));
}

const profitOf = (r: Result, stake: number, odds: number) =>
  r === 'WIN' ? stake * (odds - 1) : r === 'LOSE' ? -stake : r === 'HALFWIN' ? (stake * (odds - 1)) / 2 : r === 'HALFLOSS' ? -stake / 2 : 0;

interface Group { bets: number; staked: number; profit: number; wins: number }
const group = (): Group => ({ bets: 0, staked: 0, profit: 0, wins: 0 });
const addTo = (g: Group, stake: number, profit: number) => { g.bets += 1; g.staked += stake; g.profit += profit; if (profit > 0) g.wins += 1; };
const roi = (g: Group) => (g.staked ? Math.round((g.profit / g.staked) * 1000) / 10 : 0);
const show = (g: Group) => ({ ...g, staked: Math.round(g.staked), profit: Math.round(g.profit), roiPct: roi(g) });
const r2 = (x: number) => Math.round(x * 100) / 100;

export function calibrationBuckets() { return Array.from({ length: 10 }, (_, i) => ({ from: i / 10, n: 0, predicted: 0, won: 0 })); }

export function runBacktest(db: DB, p: BacktestParams, opts: { allBets?: boolean } = {}) {
  const past = loadPast(db, p);
  const T = Math.round(p.hoursBefore * 60);
  const refBook = p.reference;
  const books = p.books.filter((b) => b !== refBook);
  const bets: { at: number; match: string; league: string; market: string; outcome: string; book: string; odds: number; fair: number; evPct: number; clvPct: number | null; stake: number; result: Result; profit: number }[] = [];
  const total = group();
  const byBook: Record<string, Group> = {};
  const byLeague: Record<string, Group> = {};
  const byMarket: Record<string, Group> = {};
  const byEv: Record<string, Group> = {};
  let clvSum = 0;
  let clvN = 0;
  let bank = p.bankrollKes;
  // Surebets among the chosen bookmakers, and how much their prices differ.
  let sureCount = 0;
  let sureEdge = 0;
  const sureExamples: { match: string; market: string; edgePct: number; legs: { outcome: string; book: string; odds: number }[] }[] = [];
  let spreadSum = 0;
  let spreadN = 0;
  const bookStats: Record<string, { quotes: number; best: number; payoutSum: number }> = {};
  const calib = calibrationBuckets();
  let brierRef = 0;
  let brierBooks = 0;
  let brierN = 0;

  for (const f of past) {
    const match = `${f.home} v ${f.away}`;
    for (const mk of new Set(Object.values(f.odds).flatMap((ms) => Object.keys(ms)))) {
      const type = typeOf(mk);
      if (!p.markets.includes(type as '1x2')) continue;
      const outs = OUTCOMES[type]!;
      const res = f.results[mk];
      const fair = fairAt(f, refBook, mk, T);
      const close = fairAt(f, refBook, mk, 0);
      // Best price per outcome among the chosen bookmakers.
      const bestOf: Record<string, { book: string; odds: number } | null> = {};
      for (const o of outs) {
        let top: { book: string; odds: number } | null = null;
        const quotes: number[] = [];
        for (const b of books) {
          const x = priceAt(f.odds[b]?.[mk]?.[o], T);
          if (!x) continue;
          quotes.push(x);
          const s = (bookStats[b] ??= { quotes: 0, best: 0, payoutSum: 0 });
          s.quotes += 1;
          if (fair) s.payoutSum += x * fair[o]!;
          if (!top || x > top.odds) top = { book: b, odds: x };
        }
        if (quotes.length >= 2) { spreadSum += (Math.max(...quotes) - Math.min(...quotes)) / Math.min(...quotes); spreadN += 1; }
        if (top && quotes.filter((q) => q === top.odds).length === 1) bookStats[top.book]!.best += 1;
        bestOf[o] = top;
      }
      if (outs.every((o) => bestOf[o])) {
        const inv = outs.reduce((a, o) => a + 1 / bestOf[o]!.odds, 0);
        if (inv < 1) {
          sureCount += 1;
          const edge = (1 / inv - 1) * 100;
          sureEdge += edge;
          if (sureExamples.length < 8) sureExamples.push({ match, market: mk, edgePct: r2(edge), legs: outs.map((o) => ({ outcome: o, ...bestOf[o]! })) });
        }
      }
      // How accurate the fair chances at the closing price were (all settled outcomes).
      if (close && res) {
        const bookFair = outs.every((o) => bestOf[o]) ? devig(outs.map((o) => bestOf[o]!.odds)) : null;
        outs.forEach((o, i) => {
          const r = res[o];
          if (r !== 'WIN' && r !== 'LOSE') return;
          const y = r === 'WIN' ? 1 : 0;
          const q = close[o]!;
          const c = calib[Math.min(9, Math.floor(q * 10))]!;
          c.n += 1; c.predicted += q; c.won += y;
          brierRef += (q - y) ** 2;
          brierBooks += ((bookFair ? bookFair[i]! : q) - y) ** 2;
          brierN += 1;
        });
      }
      // The value bet: the outcome with the best EV, if it clears the minimum.
      if (!fair || !res) continue;
      let pick: { o: string; book: string; odds: number; ev: number } | null = null;
      for (const o of outs) {
        const b = bestOf[o];
        if (!b || b.odds > p.maxOdds) continue;
        const ev = b.odds * fair[o]! - 1;
        if (!pick || ev > pick.ev) pick = { o, ...b, ev };
      }
      if (!pick || pick.ev * 100 < p.minEvPct) continue;
      const r = res[pick.o];
      if (!r || r === 'UNDECIDED') continue;
      const stake = p.staking === 'flat' ? p.stakeKes
        : Math.min(bank * 0.05, bank * p.kellyFraction * (pick.ev / (pick.odds - 1)));
      if (stake < 1) continue;
      const profit = profitOf(r, stake, pick.odds);
      bank += profit;
      const clv = close ? pick.odds * close[pick.o]! - 1 : null;
      if (clv !== null) { clvSum += clv; clvN += 1; }
      bets.push({ at: f.start, match, league: f.league, market: mk, outcome: pick.o, book: pick.book, odds: pick.odds, fair: r2(1 / fair[pick.o]!), evPct: r2(pick.ev * 100), clvPct: clv === null ? null : r2(clv * 100), stake: Math.round(stake), result: r, profit: Math.round(profit) });
      addTo(total, stake, profit);
      addTo((byBook[pick.book] ??= group()), stake, profit);
      addTo((byLeague[f.league] ??= group()), stake, profit);
      addTo((byMarket[type] ??= group()), stake, profit);
      addTo((byEv[pick.ev < 0.05 ? '3–5%' : pick.ev < 0.08 ? '5–8%' : '8%+'] ??= group()), stake, profit);
    }
  }

  // Running profit, deepest drop and longest losing run.
  let cum = 0;
  let peak = 0;
  let maxDrop = 0;
  let run0 = 0;
  let longest = 0;
  const curve: { at: number; profit: number }[] = [];
  const every = Math.max(1, Math.ceil(bets.length / 200));
  bets.forEach((b, i) => {
    cum += b.profit;
    peak = Math.max(peak, cum);
    maxDrop = Math.max(maxDrop, peak - cum);
    run0 = b.profit < 0 ? run0 + 1 : 0;
    longest = Math.max(longest, run0);
    if (i % every === 0 || i === bets.length - 1) curve.push({ at: b.at, profit: Math.round(cum) });
  });
  // First half against second half: a real edge shows in both.
  const half = Math.floor(bets.length / 2);
  const halves = [bets.slice(0, half), bets.slice(half)].map((list) => { const g = group(); for (const b of list) addTo(g, b.stake, b.profit); return show(g); });
  const sorted = (rec: Record<string, Group>) => Object.entries(rec).map(([name, g]) => ({ name, ...show(g) })).sort((a, b) => b.bets - a.bets);

  return {
    matches: past.length,
    summary: { ...show(total), avgOdds: bets.length ? r2(bets.reduce((a, b) => a + b.odds, 0) / bets.length) : 0,
      avgEvPct: bets.length ? r2(bets.reduce((a, b) => a + b.evPct, 0) / bets.length) : 0,
      avgClvPct: clvN ? r2((clvSum / clvN) * 100) : null, beatClosingPct: clvN ? Math.round((bets.filter((b) => (b.clvPct ?? 0) > 0).length / clvN) * 100) : null,
      maxDropKes: Math.round(maxDrop), longestLosingRun: longest, endBankrollKes: p.staking === 'kelly' ? Math.round(bank) : null },
    halves, curve,
    byBook: sorted(byBook), byLeague: sorted(byLeague), byMarket: sorted(byMarket), byEv: sorted(byEv),
    surebets: { count: sureCount, avgEdgePct: sureCount ? r2(sureEdge / sureCount) : 0, examples: sureExamples },
    books: { avgSpreadPct: spreadN ? r2((spreadSum / spreadN) * 100) : 0,
      each: Object.entries(bookStats).map(([id, s]) => ({ id, quotes: s.quotes, bestPricePct: s.quotes ? Math.round((s.best / s.quotes) * 100) : 0, payoutVsFairPct: s.quotes ? r2((s.payoutSum / s.quotes) * 100) : 0 }))
        .sort((a, b) => b.payoutVsFairPct - a.payoutVsFairPct) },
    accuracy: { outcomes: brierN, brierReference: brierN ? Math.round((brierRef / brierN) * 10000) / 10000 : null,
      brierBookmakers: brierN ? Math.round((brierBooks / brierN) * 10000) / 10000 : null,
      buckets: calib.filter((c) => c.n).map((c) => ({ from: c.from, n: c.n, predictedPct: r2((c.predicted / c.n) * 100), actualPct: r2((c.won / c.n) * 100) })) },
    bets: opts.allBets ? bets : bets.slice(-300).reverse(),
  };
}

// ---- 3. predictions ----

/** How the reference's closing chances compared with what happened, from all collected matches. */
function calibration(db: DB, refBook: string) {
  const stamp = String(one(db, 'SELECT COUNT(*) AS n, MAX(settled_at) AS s FROM bt_fixtures WHERE settled_at IS NOT NULL')!.s ?? '') + refBook;
  const hit = calibCache.get(db);
  if (hit?.stamp === stamp) return hit.buckets;
  const buckets = calibrationBuckets();
  for (const f of loadPast(db, {})) {
    for (const mk of Object.keys(f.odds[refBook] ?? {})) {
      const close = fairAt(f, refBook, mk, 0);
      const res = f.results[mk];
      if (!close || !res) continue;
      for (const [o, q] of Object.entries(close)) {
        const r = res[o];
        if (r !== 'WIN' && r !== 'LOSE') continue;
        const c = buckets[Math.min(9, Math.floor(q * 10))]!;
        c.n += 1; c.predicted += q; c.won += r === 'WIN' ? 1 : 0;
      }
    }
  }
  calibCache.set(db, { stamp, buckets });
  return buckets;
}
const calibCache = new WeakMap<DB, { stamp: string; buckets: ReturnType<typeof calibrationBuckets> }>();

/** A chance corrected by the past: moved towards what happened in its bucket, more so with more matches. */
export function corrected(q: number, buckets: ReturnType<typeof calibrationBuckets>): number {
  const c = buckets[Math.min(9, Math.floor(q * 10))]!;
  if (c.n < 30 || !c.predicted) return q;
  const factor = c.won / c.predicted;
  const weight = c.n / (c.n + 200);
  return q * (1 + (factor - 1) * weight);
}

const FEED_TYPE: Record<string, string> = { bothteamsscore: 'btts' };

/** Upcoming matches: the reference's fair chances (corrected by the past), the best price and its EV. */
export function predictions(db: DB, fixtures: Fixture[], opts: { reference?: string; books: string[]; minEvPct?: number; now?: number }) {
  const refBook = opts.reference ?? 'pinnacle';
  const now = opts.now ?? Date.now();
  const buckets = calibration(db, refBook);
  const learned = buckets.reduce((a, c) => a + c.n, 0);
  const out = [];
  for (const fx of fixtures) {
    const start = Date.parse(fx.startTime);
    if (!(start > now)) continue;
    const ref = fx.books[refBook];
    if (!ref) continue;
    const markets = [];
    for (const m of Object.values(ref.markets)) {
      const type = FEED_TYPE[m.type] ?? m.type;
      if (m.period !== 'fulltime' || !(type === '1x2' || type === 'btts' || (type === 'totals' && m.line === 2.5))) continue;
      const outs = OUTCOMES[type]!;
      const prices = outs.map((o) => (m.outcomes[o]?.active ? m.outcomes[o]!.odds : null));
      if (prices.some((x) => !x)) continue;
      const fair = devig(prices as number[]);
      const adj = fair.map((q) => corrected(q, buckets));
      const sum = adj.reduce((a, b) => a + b, 0);
      const chances = adj.map((q) => q / sum);
      const picks = outs.map((o, i) => {
        let best: { book: string; odds: number } | null = null;
        for (const b of opts.books) {
          if (b === refBook) continue;
          const x = fx.books[b]?.markets[m.key]?.outcomes[o];
          if (x?.active && (!best || x.odds > best.odds)) best = { book: b, odds: x.odds };
        }
        const ev = best ? best.odds * chances[i]! - 1 : null;
        return { outcome: o, chancePct: r2(chances[i]! * 100), fairOdds: r2(1 / chances[i]!), best, evPct: ev === null ? null : r2(ev * 100) };
      });
      const likely = picks.reduce((a, b) => (b.chancePct > a.chancePct ? b : a));
      markets.push({ type, line: m.line, picks, likely: likely.outcome, value: picks.filter((x) => (x.evPct ?? -1) >= (opts.minEvPct ?? 3)).map((x) => x.outcome) });
    }
    if (markets.length) out.push({ key: fx.key, league: fx.league, home: fx.home, away: fx.away, startTime: fx.startTime, markets });
  }
  out.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  return { learnedFrom: learned, predictions: out.slice(0, 150) };
}
