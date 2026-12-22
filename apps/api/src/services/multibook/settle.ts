// Settling the bot's bets by themselves from final scores.
//
// Results come from, in order:
//  1. the site's own real matches (from its odds feed) that have finished: free;
//  2. The Odds API's scores for the bot's leagues (2 credits a league, the last 3 days), only while there are
//     bot bets waiting for a result, each league at most once every 2 hours, within a daily credit limit.
// A bet is matched to a result by team names and kick-off (the same rule as matching bookmakers), then
// graded from the score: full-time match result, draw no bet, money line, over/under, Asian handicap (with
// quarter lines) and both teams to score. Anything else, and bets placed by hand, users still mark.
// Users can change an automatic result; their own mark is never overwritten.
import { all, run, type DB } from '../../db.ts';
import { notify } from '../notifications.ts';
import { sameFixture } from './normalize.ts';
import { TheOddsApi } from './theoddsapi.ts';
import { QuotaExceededError } from './sources.ts';
import { returnedFor, type JournalResult } from './money.ts';

export interface FinalScore { home: string; away: string; startTime: string; homeGoals: number; awayGoals: number; source: string }

/** Waiting this long after kick-off before looking for a result. */
export const RESULT_AFTER_MS = 2.5 * 3600e3;
/** The Odds API's scores reach 3 days back. */
const TOA_WINDOW_MS = 3 * 864e5;
const TOA_EVERY_MS = 2 * 3600e3;

/** Win / push / lose of one line: x > 0 wins. Quarter lines are two half bets. */
function lineResult(x: (line: number) => number, line: number): JournalResult {
  const one = (l: number) => { const v = x(l); return v > 1e-9 ? 1 : v < -1e-9 ? -1 : 0; };
  const quarter = Math.abs((line * 4) % 2) === 1;
  const [a, b] = quarter ? [one(line - 0.25), one(line + 0.25)] : [one(line), one(line)];
  const s = a + b;
  return s === 2 ? 'won' : s === 1 ? 'half_won' : s === 0 ? 'void' : s === -1 ? 'half_lost' : 'lost';
}

/** The result of one pick from the final score, or null if this market isn't graded automatically. */
export function grade(marketKey: string, outcome: string, h: number, a: number): JournalResult | null {
  const [type = '', period = 'fulltime', lineText = '0'] = marketKey.split('|');
  if (period !== 'fulltime') return null;
  const line = Number(lineText);
  const d = h - a;
  const o = outcome.toLowerCase();
  const wl = (win: boolean): JournalResult => (win ? 'won' : 'lost');
  switch (type) {
    case '1x2':
      return o === '1' ? wl(d > 0) : o === 'x' ? wl(d === 0) : o === '2' ? wl(d < 0) : null;
    case 'dnb': case 'ml': case 'h2h':
      if (d === 0) return 'void';
      return o === '1' || o === 'home' ? wl(d > 0) : o === '2' || o === 'away' ? wl(d < 0) : null;
    case 'totals':
      return o === 'over' ? lineResult((l) => h + a - l, line) : o === 'under' ? lineResult((l) => l - (h + a), line) : null;
    case 'ah':
      // The line is the home side's handicap.
      return o === 'home' || o === '1' ? lineResult((l) => d + l, line) : o === 'away' || o === '2' ? lineResult((l) => -(d + l), line) : null;
    case 'btts': case 'bothteamsscore':
      return o === 'yes' ? wl(h > 0 && a > 0) : o === 'no' ? wl(!(h > 0 && a > 0)) : null;
    default:
      return null;
  }
}

/** Finished real matches on this site (from its odds feed, never its simulated ones). */
export function siteScores(db: DB, from: number, to: number): FinalScore[] {
  return all(db, "SELECT home, away, start_time, home_score, away_score FROM matches WHERE status = 'finished' AND external_id IS NOT NULL AND start_time BETWEEN ? AND ?", from, to)
    .map((r) => ({ home: String(r.home), away: String(r.away), startTime: new Date(Number(r.start_time)).toISOString(), homeGoals: Number(r.home_score), awayGoals: Number(r.away_score), source: 'site' }));
}

interface ToaScore { home_team: string; away_team: string; commence_time: string; completed: boolean; scores: { name: string; score: string }[] | null }

export function toaScores(list: unknown): FinalScore[] {
  const out: FinalScore[] = [];
  for (const e of (Array.isArray(list) ? list : []) as ToaScore[]) {
    if (!e.completed || !e.scores) continue;
    const g = (team: string) => { const v = e.scores!.find((s) => s.name === team)?.score; const n = v == null ? NaN : Number.parseInt(v, 10); return Number.isFinite(n) ? n : null; };
    const h = g(e.home_team);
    const a = g(e.away_team);
    if (h === null || a === null) continue;
    out.push({ home: e.home_team, away: e.away_team, startTime: e.commence_time, homeGoals: h, awayGoals: a, source: 'the-odds-api' });
  }
  return out;
}

export interface SettleConfig { theOddsApiKey: string | null; sports: string[]; creditsPerDay: number; fetchImpl?: typeof fetch }
interface State { fetched: Map<string, { at: number; scores: FinalScore[] }>; day: string; credits: number }
const states = new WeakMap<DB, State>();
const state = (db: DB): State => { let s = states.get(db); if (!s) { s = { fetched: new Map(), day: '', credits: 0 }; states.set(db, s); } return s; };
export const settleStatus = (db: DB) => { const s = state(db); return { creditsToday: s.credits, leaguesFetched: s.fetched.size }; };

interface Open { id: number; user_id: number; match: string; kickoff: number; market: string; pick: string; odds: number; stake: number }

/** One settling pass: returns how many bets got a result. */
export async function settlePass(db: DB, cfg: SettleConfig, now = Date.now()): Promise<number> {
  const open = all(db, "SELECT id, user_id, match, kickoff, market, pick, odds, stake FROM mb_journal WHERE source = 'bot' AND result IS NULL AND kickoff IS NOT NULL AND kickoff < ?",
    now - RESULT_AFTER_MS) as unknown as Open[];
  if (!open.length) return 0;
  const teams = (b: Open) => { const [home = '', away = ''] = b.match.split(' v '); return { home, away, startTime: new Date(Number(b.kickoff)).toISOString() }; };
  const oldest = Math.min(...open.map((b) => Number(b.kickoff)));
  const known: FinalScore[] = siteScores(db, oldest - 2 * 3600e3, now);
  const st = state(db);
  for (const v of st.fetched.values()) known.push(...v.scores);
  const find = (b: Open) => known.find((s) => sameFixture(teams(b), s));
  let waiting = open.filter((b) => !find(b) && now - Number(b.kickoff) < TOA_WINDOW_MS);

  // The Odds API, league by league, only while some bet still has no result.
  const day = new Date(now + 3 * 3600e3).toISOString().slice(0, 10);
  if (st.day !== day) { st.day = day; st.credits = 0; }
  if (waiting.length && cfg.theOddsApiKey) {
    const api = new TheOddsApi(cfg.theOddsApiKey, cfg.fetchImpl ?? fetch);
    for (const sport of cfg.sports) {
      if (!waiting.length || st.credits + 2 > cfg.creditsPerDay) break;
      const last = st.fetched.get(sport);
      if (last && now - last.at < TOA_EVERY_MS) continue;
      try {
        const scores = toaScores(await api.get(`/sports/${sport}/scores`, { daysFrom: '3', dateFormat: 'iso' }));
        st.credits += 2;
        st.fetched.set(sport, { at: now, scores });
        known.push(...scores);
        waiting = waiting.filter((b) => !find(b));
      } catch (e) {
        if (e instanceof QuotaExceededError) break;
        console.error(`[bot] scores for ${sport} failed:`, (e as Error).message);
      }
    }
  }

  // Grade and settle.
  const perUser = new Map<number, { n: number; profit: number }>();
  for (const b of open) {
    const s = find(b);
    if (!s) continue;
    const r = grade(b.market, b.pick, s.homeGoals, s.awayGoals);
    if (!r) continue;
    const returned = Math.round(returnedFor(r, Number(b.stake), Number(b.odds)) * 100) / 100;
    const changed = run(db, "UPDATE mb_journal SET result = ?, returned = ?, settled_at = ?, settled_by = 'auto', score = ? WHERE id = ? AND result IS NULL",
      r, returned, now, `${s.homeGoals}-${s.awayGoals}`, b.id).changes;
    if (!changed) continue;
    const u = perUser.get(b.user_id) ?? { n: 0, profit: 0 };
    u.n += 1; u.profit += returned - Number(b.stake);
    perUser.set(b.user_id, u);
  }
  let total = 0;
  for (const [userId, u] of perUser) {
    total += u.n;
    const p = Math.round(u.profit);
    notify(db, userId, { kind: 'system', title: `${u.n} Bet Bot bet${u.n === 1 ? '' : 's'} settled`,
      body: `${p >= 0 ? '+' : '−'}KES ${Math.abs(p).toLocaleString('en-KE')} from the final scores. You can change a result in Bet Bot → Money.`, link: '/bot?tab=money', event: 'bot_settled' }, now);
  }
  return total;
}
