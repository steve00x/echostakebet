// Learning from the backtest: which leagues, markets, odds ranges and bookmakers have really paid, so the
// bot stakes more where the edge held up and leaves out where it didn't.
//
// The backtest bets every value bet it finds on past matches (minimum edge 0, any odds), then each group is
// judged on two things:
//  - closing-line value (CLV): did the bet's odds beat the reference's fair odds at kick-off? It shows a real
//    edge long before profit does, because it doesn't depend on luck in the result;
//  - profit, in both halves of the period (an edge that only shows in one half is likely luck).
// A group needs at least MIN_BETS bets to be judged at all. Verdicts:
//  - avoid: average CLV of -1% or worse and a loss: the "edge" was worse prices than the market's;
//  - boost: average CLV of +2% or better and a profit in both halves;
//  - normal otherwise; "few" when there aren't enough bets to say.
import { all, one, run, type DB } from '../../db.ts';
import { backtestSchema, dataSummary, runBacktest } from './backtest.ts';

export const MIN_BETS = 30;
export const BOOST = 1.5;

export type Verdict = 'boost' | 'normal' | 'avoid' | 'few';
export interface Segment {
  kind: 'league' | 'market' | 'odds' | 'book'; name: string;
  bets: number; staked: number; profit: number; roiPct: number; avgClvPct: number | null; halves: [number, number]; verdict: Verdict;
}
export interface LearnProfile {
  createdAt: number; reference: string; books: string[]; matches: number; bets: number;
  overall: { roiPct: number; avgClvPct: number | null };
  segments: Segment[];
  /** The lowest minimum edge whose bets beat the closing odds on average and made money (null: none did). */
  suggestedMinEvPct: number | null;
  evBands: { from: number; bets: number; roiPct: number; avgClvPct: number | null }[];
}

const r1 = (x: number) => Math.round(x * 10) / 10;
export const oddsBand = (o: number) => (o < 1.8 ? 'under 1.80' : o < 2.5 ? '1.80–2.49' : o < 4 ? '2.50–3.99' : '4.00 and over');
/** League names from different feeds, compared loosely ("Premier League" = "premier-league"). */
export const leagueKey = (x: string) => x.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
const MARKET: Record<string, string> = { bothteamsscore: 'btts', btts: 'btts', '1x2': '1x2', totals: 'totals' };
export const marketKind = (type: string) => MARKET[type] ?? type;

interface Bet { at: number; league: string; market: string; book: string; odds: number; evPct: number; clvPct: number | null; stake: number; profit: number }

function judge(kind: Segment['kind'], name: string, list: Bet[]): Segment {
  const staked = list.reduce((a, b) => a + b.stake, 0);
  const profit = list.reduce((a, b) => a + b.profit, 0);
  const clv = list.filter((b) => b.clvPct !== null);
  const avgClv = clv.length ? clv.reduce((a, b) => a + b.clvPct!, 0) / clv.length : null;
  const sorted = [...list].sort((a, b) => a.at - b.at);
  const half = Math.floor(sorted.length / 2);
  const halves: [number, number] = [sorted.slice(0, half), sorted.slice(half)].map((l) => Math.round(l.reduce((a, b) => a + b.profit, 0))) as [number, number];
  const roi = staked ? (profit / staked) * 100 : 0;
  let verdict: Verdict = 'normal';
  if (list.length < MIN_BETS || clv.length < MIN_BETS) verdict = 'few';
  else if (avgClv! <= -1 && profit < 0) verdict = 'avoid';
  else if (avgClv! >= 2 && halves[0] > 0 && halves[1] > 0) verdict = 'boost';
  return { kind, name, bets: list.length, staked: Math.round(staked), profit: Math.round(profit), roiPct: r1(roi), avgClvPct: avgClv === null ? null : r1(avgClv), halves, verdict };
}

/** Runs the learning backtest over every collected past match, for these bookmakers. */
export function learn(db: DB, opts: { books: string[]; reference?: 'pinnacle' | 'bet365' }, now = Date.now()): LearnProfile {
  const reference = opts.reference ?? 'pinnacle';
  const have = new Set(dataSummary(db).books.map((b) => b.id));
  let books = opts.books.filter((b) => have.has(b) && b !== reference);
  if (!books.length) books = [...have].filter((b) => b !== 'pinnacle' && b !== 'bet365');
  const params = backtestSchema.parse({ books: books.length ? books : ['none'], reference, markets: ['1x2', 'totals', 'btts'], minEvPct: 0, maxOdds: 50, staking: 'flat', stakeKes: 100 });
  const bt = runBacktest(db, params, { allBets: true });
  const bets: Bet[] = bt.bets.map((b) => ({ at: b.at, league: b.league, market: marketKind(b.market.split('|')[0]!), book: b.book, odds: b.odds, evPct: b.evPct, clvPct: b.clvPct, stake: b.stake, profit: b.profit }));
  const segments: Segment[] = [];
  const by = (kind: Segment['kind'], keyOf: (b: Bet) => string) => {
    const groups = new Map<string, Bet[]>();
    for (const b of bets) { const k = keyOf(b); (groups.get(k) ?? groups.set(k, []).get(k)!).push(b); }
    for (const [name, list] of groups) segments.push(judge(kind, name, list));
  };
  by('league', (b) => b.league);
  by('market', (b) => b.market);
  by('odds', (b) => oddsBand(b.odds));
  by('book', (b) => b.book);
  const order: Record<Verdict, number> = { boost: 0, avoid: 1, normal: 2, few: 3 };
  segments.sort((a, b) => order[a.verdict] - order[b.verdict] || b.bets - a.bets);

  // Minimum edge: from each starting point, did the bets at or above it beat the closing odds and make money?
  const evBands = [0, 2, 3, 4, 5, 6, 8, 10].map((from) => {
    const list = bets.filter((b) => b.evPct >= from);
    const clv = list.filter((b) => b.clvPct !== null);
    const staked = list.reduce((a, b) => a + b.stake, 0);
    return { from, bets: list.length, roiPct: staked ? r1((list.reduce((a, b) => a + b.profit, 0) / staked) * 100) : 0,
      avgClvPct: clv.length ? r1(clv.reduce((a, b) => a + b.clvPct!, 0) / clv.length) : null, clvN: clv.length };
  });
  const good = evBands.find((x) => x.clvN >= MIN_BETS && (x.avgClvPct ?? 0) > 0.5 && x.roiPct >= 0);
  const all = judge('market', 'all', bets);
  return {
    createdAt: now, reference, books, matches: bt.matches, bets: bets.length,
    overall: { roiPct: all.roiPct, avgClvPct: all.avgClvPct },
    segments, suggestedMinEvPct: good ? good.from : null,
    evBands: evBands.map(({ clvN: _n, ...x }) => x),
  };
}

export function saveProfile(db: DB, userId: number, p: LearnProfile): void {
  run(db, `INSERT INTO mb_learn (user_id, profile, created_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET profile = excluded.profile, created_at = excluded.created_at`, userId, JSON.stringify(p), p.createdAt);
}
export function loadProfile(db: DB, userId: number): LearnProfile | null {
  const r = one(db, 'SELECT profile FROM mb_learn WHERE user_id = ?', userId);
  return r ? (JSON.parse(String(r.profile)) as LearnProfile) : null;
}

/** What the profile says about one bet: leave it out, stake more, or nothing. */
export function adviceFor(p: LearnProfile | null, bet: { league: string; marketType: string; odds: number; bookId: string }): { multiplier: number; why: string | null } {
  if (!p) return { multiplier: 1, why: null };
  const hits = p.segments.filter((s) =>
    (s.kind === 'league' && leagueKey(s.name) === leagueKey(bet.league)) ||
    (s.kind === 'market' && s.name === marketKind(bet.marketType)) ||
    (s.kind === 'odds' && s.name === oddsBand(bet.odds)) ||
    (s.kind === 'book' && s.name === bet.bookId));
  const what = (s: Segment) => `${s.kind === 'odds' ? 'odds ' : s.kind === 'book' ? '' : ''}${s.name}`;
  const avoid = hits.find((s) => s.verdict === 'avoid');
  if (avoid) return { multiplier: 0, why: `left out: ${what(avoid)} lost ${Math.abs(avoid.roiPct)}% over ${avoid.bets} past bets, at odds ${Math.abs(avoid.avgClvPct ?? 0)}% worse than closing` };
  const boost = hits.find((s) => s.verdict === 'boost');
  if (boost) return { multiplier: BOOST, why: `×${BOOST}: ${what(boost)} beat the closing odds by ${boost.avgClvPct}% over ${boost.bets} past bets` };
  return { multiplier: 1, why: null };
}

/** Once a day: refreshes the profile of every user who turned learning on, as new past matches come in. */
export function relearnDue(db: DB, now = Date.now()): number {
  if (!dataSummary(db).ready) return 0;
  let n = 0;
  for (const u of all(db, "SELECT user_id FROM mb_settings WHERE json_extract(settings, '$.staking.useLearning') = 1")) {
    const id = Number(u.user_id);
    const had = one(db, 'SELECT created_at FROM mb_learn WHERE user_id = ?', id);
    if (had && now - Number(had.created_at) < 864e5) continue;
    const books = all(db, 'SELECT book_id FROM mb_user_books WHERE user_id = ? AND enabled = 1', id).map((r) => String(r.book_id));
    saveProfile(db, id, learn(db, { books }, now));
    n += 1;
  }
  return n;
}
