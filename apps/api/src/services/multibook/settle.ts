// Settling the bot's bets by themselves from final scores.
//
// Results come from, in order:
//  1. the site's own real matches that have finished: from its odds feed, and its Kenyan leagues once the
//     admins have confirmed the score (never its simulated matches): free;
//  2. SportyBet's public results list (football and basketball, Kenyan leagues included): free, read with the
//     same honest name and pace as its odds, at most once an hour while bets wait;
//  3. The Odds API's scores for the bot's leagues (2 credits a league, the last 3 days), only while there are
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

export interface FinalScore {
  home: string; away: string; startTime: string;
  /** After 90 minutes (football): what full-time markets are settled on. */
  homeGoals: number; awayGoals: number; source: string;
  /** The final score when the match went on, e.g. "3-2 after extra time" or "6-3 (penalties 4-1)". */
  final?: string;
  /** 'football' when missing. Basketball: homeGoals/awayGoals are the final points, overtime included. */
  sport?: string;
  /** Basketball: the score after regular time, when it is known for sure (what 1X2 and regular totals settle on). */
  regular?: [number, number];
  /** Tennis: homeGoals/awayGoals are sets won; these are the games won (a match tie-break counts as one game). */
  games?: [number, number];
}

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
  // 'regular' (basketball without overtime) is graded on the regular-time score the caller passes.
  if (period !== 'fulltime' && period !== 'regular') return null;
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
    case 'dc':
      return o === '1x' ? wl(d >= 0) : o === 'x2' ? wl(d <= 0) : o === '12' ? wl(d !== 0) : null;
    case 'btts': case 'bothteamsscore':
      return o === 'yes' ? wl(h > 0 && a > 0) : o === 'no' ? wl(!(h > 0 && a > 0)) : null;
    default:
      return null;
  }
}

/** Finished real matches on this site: from its odds feed, or its Kenyan leagues with a confirmed score. */
export function siteScores(db: DB, from: number, to: number): FinalScore[] {
  // The site's own matches are football.
  return all(db, `SELECT home, away, start_time, home_score, away_score FROM matches WHERE status = 'finished' AND voided = 0
    AND (external_id IS NOT NULL OR source = 'local') AND start_time BETWEEN ? AND ?`, from, to)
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
    // US-style scores include overtime; the regular-time score isn't given, so only full-time bets settle from them.
    const sk = String((e as { sport_key?: string }).sport_key ?? '');
    // Tennis scores there don't say how the match ended (retirements): left to SportyBet's results.
    if (sk.startsWith('tennis')) continue;
    out.push({ home: e.home_team, away: e.away_team, startTime: e.commence_time, homeGoals: h, awayGoals: a, source: 'the-odds-api',
      ...(sk.startsWith('basketball') ? { sport: 'basketball' } : {}) });
  }
  return out;
}

// ---- SportyBet's public results ----
// GET https://www.sportybet.com/api/ke/factsCenter/eventResultList?sportId=sr:sport:1&startTime=<ms>&endTime=<ms>&pageNum=1&pageSize=100
// → {data: {totalNum, tournaments: [{name, events: [{eventId, estimateStartTime, status, matchStatus, homeTeamName,
//    awayTeamName, setScore "3:2", gameScore ["2:1","1:1"], sport: {category: {name, tournament: {name}}}}]}]}}
// setScore includes extra time and penalties ("AP"); gameScore lists the periods, so football's full time is
// its first two halves. Checked from a server abroad (Dec 2026): Kenyan Premier League and Super League listed.
const SPORTY = 'https://www.sportybet.com/api/ke/factsCenter/eventResultList';
const SPORTY_UA = 'EchoStakeOddsReader/1.0 (odds comparison; reads public results once an hour)';
const SPORTY_EVERY_MS = 3600e3;
const SPORTY_SPORTS = [{ id: 'sr:sport:1', sport: 'football' }, { id: 'sr:sport:2', sport: 'basketball' }, { id: 'sr:sport:5', sport: 'tennis' }] as const;

interface SportyEvent {
  estimateStartTime: number; status: number; matchStatus: string; homeTeamName: string; awayTeamName: string; setScore?: string; gameScore?: string[] | null;
  sport?: { category?: { name?: string; tournament?: { name?: string } } };
}
const pair = (x: string | undefined): [number, number] | null => {
  const m = /^(\d+):(\d+)$/.exec(String(x ?? '').trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
};

// Basketball, checked from here (Dec 2026): setScore is the final score with overtime; gameScore lists the
// periods: 4 quarters, or 2 halves in US college (NCAA) men's games, then one per overtime.
// e.g. "96:86" with ["29:20","17:23","20:23","15:15","15:5"]: 81-81 after regular time, then overtime.
function basketballScore(e: SportyEvent, set: [number, number]): Pick<FinalScore, 'regular' | 'final'> {
  const periods = (e.gameScore ?? []).map(pair);
  if (!periods.length || !periods.every(Boolean)) return {};
  const p = periods as [number, number][];
  const where = `${e.sport?.category?.name ?? ''} ${e.sport?.category?.tournament?.name ?? ''}`;
  const reg = /\bNCAA\b/i.test(where) && !/women/i.test(where) ? 2 : 4;
  const add = (list: [number, number][]) => list.reduce((x, y) => [x[0] + y[0], x[1] + y[1]] as [number, number], [0, 0] as [number, number]);
  // The periods must add up to the final score, or they can't be trusted.
  const sum = add(p);
  if (sum[0] !== set[0] || sum[1] !== set[1]) return {};
  if (p.length === reg || (reg === 4 && p.length === 2)) return { regular: set };
  if (p.length > reg) {
    const regular = add(p.slice(0, reg));
    // Overtime only follows a tie.
    if (regular[0] !== regular[1]) return {};
    return { regular, final: `${set[0]}-${set[1]} after overtime` };
  }
  return {};
}

/**
 * Tennis: the sets and games of a match played to the end, or null. Retirements, walkovers and anything that
 * doesn't add up are left for manual settling, because bookmakers' rules for them differ.
 * Each set must be finished: 6+ games with a 2-game lead, or 7-6 (tie-break), or a match tie-break
 * (10+ points with a 2-point lead, counted as one game) as the last set. The winner must have won the match:
 * 2 sets (best of 3), or 3 in men's Grand Slam singles (best of 5).
 */
export function tennisScore(e: Pick<SportyEvent, 'matchStatus' | 'setScore' | 'gameScore' | 'sport' | 'homeTeamName' | 'awayTeamName'>): { sets: [number, number]; games: [number, number] } | null {
  if (e.matchStatus !== 'Ended') return null;
  // A team tie (United Cup, Davis Cup: "Croatia v Kazakhstan") is scored in matches won, not sets. Players are
  // listed as "Last, First" and doubles pairs with "/".
  const team = (n: string | undefined) => !/[,/]/.test(n ?? '');
  const teamCup = /united cup|davis cup|billie jean king|laver cup|hopman/i.test(`${e.sport?.category?.name ?? ''} ${e.sport?.category?.tournament?.name ?? ''}`);
  if (teamCup && team(e.homeTeamName) && team(e.awayTeamName)) return null;
  const sets = pair(e.setScore);
  const list = (e.gameScore ?? []).map(pair);
  if (!sets || !list.length || !list.every(Boolean)) return null;
  const p = list as [number, number][];
  const games: [number, number] = [0, 0];
  const won: [number, number] = [0, 0];
  for (const [i, [h, a]] of p.entries()) {
    const hi = Math.max(h, a); const lo = Math.min(h, a);
    // A match tie-break in place of the last set: shown as its points (10-8) or as 1-0.
    const tiebreak = i === p.length - 1 && i >= 2 && ((hi >= 10 && hi - lo >= 2 && (hi === 10 || hi - lo === 2)) || (hi === 1 && lo === 0));
    const normal = (hi === 6 && lo <= 4) || (hi === 7 && (lo === 5 || lo === 6)) || (hi > 7 && hi - lo === 2);
    if (!tiebreak && !normal) return null;
    won[h > a ? 0 : 1] += 1;
    if (tiebreak) games[h > a ? 0 : 1] += 1; else { games[0] += h; games[1] += a; }
  }
  if (won[0] !== sets[0] || won[1] !== sets[1]) return null;
  const where = `${e.sport?.category?.name ?? ''} ${e.sport?.category?.tournament?.name ?? ''}`;
  const slam = /australian open|roland garros|french open|wimbledon|us open/i.test(where) && !/women|wta|doubles|mixed|junior|boys|girls|wheelchair|qualif/i.test(where);
  const need = slam ? 3 : 2;
  if (Math.max(...won) !== need || Math.min(...won) >= need) return null;
  return { sets, games };
}

/** SportyBet's results list → final scores (football: the 90 minutes; cancelled matches left out). */
export function sportyScores(body: unknown, sport: 'football' | 'basketball' | 'tennis' | boolean = 'football'): FinalScore[] {
  const kind = sport === true ? 'football' : sport === false ? 'basketball' : sport;
  const football = kind === 'football';
  const out: FinalScore[] = [];
  const tours = (body as { data?: { tournaments?: { events?: SportyEvent[] }[] } })?.data?.tournaments ?? [];
  for (const e of tours.flatMap((t) => t.events ?? [])) {
    if (kind === 'tennis') {
      const t = tennisScore(e);
      if (!t || !e.homeTeamName || !e.awayTeamName || !Number.isFinite(e.estimateStartTime)) continue;
      out.push({ home: e.homeTeamName, away: e.awayTeamName, startTime: new Date(e.estimateStartTime).toISOString(), homeGoals: t.sets[0], awayGoals: t.sets[1],
        source: 'sportybet', sport: 'tennis', games: t.games, final: `${t.sets[0]}-${t.sets[1]} (${(e.gameScore ?? []).join(', ')})` });
      continue;
    }
    if (!/^(Ended|AET|AP|AOT)$/.test(e.matchStatus)) continue;
    if (!football) {
      const set = pair(e.setScore);
      if (!set || !e.homeTeamName || !e.awayTeamName || !Number.isFinite(e.estimateStartTime)) continue;
      out.push({ home: e.homeTeamName, away: e.awayTeamName, startTime: new Date(e.estimateStartTime).toISOString(), homeGoals: set[0], awayGoals: set[1],
        source: 'sportybet', sport: 'basketball', ...basketballScore(e, set) });
      continue;
    }
    let score: [number, number] | null = null;
    let final: string | undefined;
    const periods = (e.gameScore ?? []).map(pair);
    if (football && periods.length >= 2 && periods.every(Boolean)) {
      const p = periods as [number, number][];
      const add = (list: [number, number][]) => list.reduce((x, y) => [x[0] + y[0], x[1] + y[1]] as [number, number], [0, 0] as [number, number]);
      const s = (x: [number, number]) => `${x[0]}-${x[1]}`;
      score = add(p.slice(0, 2));
      // Periods: 2 halves, then 2 halves of extra time and/or a shoot-out.
      const set = pair(e.setScore);
      if (p.length === 3) final = `${set ? s(set) : s(add(p))} (penalties ${s(p[2]!)})`;
      else if (p.length === 4) final = `${s(add(p))} after extra time`;
      else if (p.length >= 5) final = `${set ? s(set) : s(add(p))} (after extra time ${s(add(p.slice(0, 4)))}, penalties ${s(p[4]!)})`;
    } else if (e.matchStatus === 'Ended' && periods.length <= 2) score = pair(e.setScore);
    if (!score || !e.homeTeamName || !e.awayTeamName || !Number.isFinite(e.estimateStartTime)) continue;
    out.push({ home: e.homeTeamName, away: e.awayTeamName, startTime: new Date(e.estimateStartTime).toISOString(), homeGoals: score[0], awayGoals: score[1], source: 'sportybet', ...(final ? { final } : {}) });
  }
  return out;
}

const pageTotal = (body: unknown) => Number((body as { data?: { totalNum?: number } })?.data?.totalNum ?? 0);

/** Every finished match SportyBet lists between from and to, one day at a time, a page every 3 s. */
export async function fetchSportyScores(from: number, to: number, fetchImpl: typeof fetch, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<FinalScore[]> {
  const out: FinalScore[] = [];
  let first = true;
  for (const sp of SPORTY_SPORTS) {
    for (let a = from; a < to; a += 864e5) {
      const b = Math.min(to, a + 864e5);
      for (let page = 1, seen = 0; page <= 15; page++) {
        if (!first) await sleep(3000);
        first = false;
        const url = `${SPORTY}?sportId=${encodeURIComponent(sp.id)}&startTime=${a}&endTime=${b}&pageNum=${page}&pageSize=100`;
        const resp = await fetchImpl(url, { headers: { 'user-agent': SPORTY_UA, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
        if (!resp.ok) throw new Error(`SportyBet results: HTTP ${resp.status}`);
        const body = await resp.json();
        const list = sportyScores(body, sp.sport);
        const n = ((body as { data?: { tournaments?: { events?: unknown[] }[] } })?.data?.tournaments ?? []).reduce((x, t) => x + (t.events?.length ?? 0), 0);
        out.push(...list);
        seen += n;
        if (!n || seen >= pageTotal(body)) break;
      }
    }
  }
  return out;
}

export interface SettleConfig {
  theOddsApiKey: string | null; sports: string[]; creditsPerDay: number;
  /** Read SportyBet's public results (default on). */
  sportybet?: boolean;
  fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>;
}
interface State {
  fetched: Map<string, { at: number; scores: FinalScore[] }>; sporty: { at: number; scores: FinalScore[] } | null; day: string; credits: number;
  /** The Odds API's active league keys (its sports list is free), for patterns such as basketball_*. */
  leagues: { at: number; keys: string[] } | null;
}
const states = new WeakMap<DB, State>();
const state = (db: DB): State => { let s = states.get(db); if (!s) { s = { fetched: new Map(), sporty: null, day: '', credits: 0, leagues: null }; states.set(db, s); } return s; };
export const settleStatus = (db: DB) => { const s = state(db); return { creditsToday: s.credits, leaguesFetched: s.fetched.size }; };

interface Open { id: number; user_id: number; match: string; kickoff: number; market: string; pick: string; odds: number; stake: number; sport: string }

/** One settling pass: returns how many bets got a result. */
export async function settlePass(db: DB, cfg: SettleConfig, now = Date.now()): Promise<number> {
  const open = all(db, "SELECT id, user_id, match, kickoff, market, pick, odds, stake, sport FROM mb_journal WHERE source = 'bot' AND result IS NULL AND kickoff IS NOT NULL AND kickoff < ?",
    now - RESULT_AFTER_MS) as unknown as Open[];
  if (!open.length) return 0;
  const teams = (b: Open) => { const [home = '', away = ''] = b.match.split(' v '); return { home, away, startTime: new Date(Number(b.kickoff)).toISOString(), sport: b.sport }; };
  const oldest = Math.min(...open.map((b) => Number(b.kickoff)));
  const known: FinalScore[] = siteScores(db, oldest - 2 * 3600e3, now);
  const st = state(db);
  for (const v of st.fetched.values()) known.push(...v.scores);
  if (st.sporty) known.push(...st.sporty.scores);
  // A basketball regular-time bet needs a result that has the score before overtime.
  const needsRegular = (b: Open) => (b.market ?? '').split('|')[1] === 'regular';
  // Tennis game handicaps and total games need the games; the winner and set handicaps the sets.
  const onGames = (b: Open) => b.sport === 'tennis' && /^(ah|totals)\|/.test(b.market ?? '');
  const find = (b: Open) => known.find((s) => sameFixture(teams(b), s) && (!needsRegular(b) || !!s.regular) && (!onGames(b) || !!s.games));
  const unmatched = () => open.filter((b) => !find(b) && now - Number(b.kickoff) < TOA_WINDOW_MS);
  let waiting = unmatched();

  // SportyBet's results: free, at most once an hour.
  if (waiting.length && cfg.sportybet !== false && (!st.sporty || now - st.sporty.at >= SPORTY_EVERY_MS)) {
    try {
      const fromMs = Math.min(...waiting.map((b) => Number(b.kickoff))) - 3600e3;
      const scores = await fetchSportyScores(fromMs, now, cfg.fetchImpl ?? fetch, cfg.sleep);
      st.sporty = { at: now, scores };
      known.push(...scores);
      waiting = unmatched();
    } catch (e) {
      st.sporty = { at: now, scores: st.sporty?.scores ?? [] };
      console.error('[bot] SportyBet results failed:', (e as Error).message);
    }
  }

  // The Odds API, league by league, only while some bet still has no result.
  const day = new Date(now + 3 * 3600e3).toISOString().slice(0, 10);
  if (st.day !== day) { st.day = day; st.credits = 0; }
  if (waiting.length && cfg.theOddsApiKey) {
    const api = new TheOddsApi(cfg.theOddsApiKey, cfg.fetchImpl ?? fetch);
    // Patterns (basketball_*) become the active leagues they cover. Tennis results come from SportyBet only,
    // and leagues of a sport no waiting bet is in are skipped.
    let leagues = cfg.sports.filter((k) => !k.endsWith('*'));
    if (cfg.sports.some((k) => k.endsWith('*'))) {
      if (!st.leagues || now - st.leagues.at >= 864e5) {
        try {
          const rows = await api.get<{ key: string; active?: boolean }[]>('/sports');
          st.leagues = { at: now, keys: (Array.isArray(rows) ? rows : []).filter((r) => r.active !== false).map((r) => String(r.key)) };
        } catch (e) {
          st.leagues = { at: now, keys: st.leagues?.keys ?? [] };
          console.error('[bot] The Odds API sports list failed:', (e as Error).message);
        }
      }
      const pats = cfg.sports.filter((k) => k.endsWith('*')).map((k) => k.slice(0, -1));
      leagues = [...new Set([...leagues, ...st.leagues.keys.filter((k) => pats.some((p) => k.startsWith(p)))])];
    }
    const sportOfKey = (k: string) => (k.startsWith('soccer_') ? 'football' : k.startsWith('basketball_') ? 'basketball' : k.split('_')[0]);
    const need = () => new Set(waiting.map((b) => b.sport || 'football'));
    for (const sport of leagues) {
      if (sport.startsWith('tennis_') || !need().has(sportOfKey(sport)!)) continue;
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
    // Basketball 1X2 and regular totals settle on the score before overtime, if it is known for sure.
    const sc = needsRegular(b) ? s.regular : onGames(b) ? s.games : [s.homeGoals, s.awayGoals] as [number, number];
    if (!sc) continue;
    // A set handicap is a handicap on sets.
    const r = grade(b.sport === 'tennis' ? b.market.replace(/^sh\|/, 'ah|') : b.market, b.pick, sc[0], sc[1]);
    if (!r) continue;
    const returned = Math.round(returnedFor(r, Number(b.stake), Number(b.odds)) * 100) / 100;
    const changed = run(db, "UPDATE mb_journal SET result = ?, returned = ?, settled_at = ?, settled_by = 'auto', score = ?, final_score = ? WHERE id = ? AND result IS NULL",
      r, returned, now, `${sc[0]}-${sc[1]}`, s.final ?? null, b.id).changes;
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
