// Fixtures, kick-off times, results and the table for admin-run leagues from apifootball.com
// (licensed data; key APIFOOTBALL_KEY in .env, never logged). Runs every hour.
//  - Fixtures open for betting at the feed's kick-off time (Kenya time); moved kick-offs follow.
//  - Results wait for one admin to confirm the same score before bets settle.
//  - Postponed: betting on the match is paused and admins are told to void it.
//  - The table is replaced by the feed's (the official one, as published).
// Club names the feed spells differently are mapped in local-leagues-data.ts; unknown names are
// listed for admins rather than guessed. Data is used exactly as received.
import { one, run, type DB, type Row } from '../db.ts';
import { bus } from '../lib/events.ts';
import { alertAdmins } from './admin-alerts.ts';
import { suspendMatchOutcomes } from './feed.ts';
import { addFixtureRow, kenyaTime, openFixture, setTableBase, type TableBaseRow } from './local-leagues.ts';
import { LOCAL_LEAGUES, type LocalLeagueSeed } from './local-leagues-data.ts';

const BASE = 'https://apiv3.apifootball.com/';
export const FEED_EVERY_MS = 60 * 60_000;
const DAY = 86_400_000;
/** The data feed's entries in the results table (no admin user has id 0). */
export const FEED_USER = 0;

export const feedKey = () => process.env.APIFOOTBALL_KEY?.trim().replace(/^['"]|['"]$/g, '') || '';

export interface FeedEvent {
  match_id: string; match_date: string; match_time: string; match_status: string;
  match_hometeam_name: string; match_awayteam_name: string; match_hometeam_score: string; match_awayteam_score: string;
}
export interface FeedStanding {
  team_name: string; overall_league_W: string; overall_league_D: string; overall_league_L: string; overall_league_GF: string; overall_league_GA: string;
}
export type FeedFetch = (params: Record<string, string>) => Promise<unknown>;

/** The real request (the key goes only to apifootball.com, never into logs or errors). */
export const apifootball: FeedFetch = async (params) => {
  const q = new URLSearchParams({ ...params, timezone: 'Africa/Nairobi', APIkey: feedKey() });
  const r = await fetch(`${BASE}?${q}`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`apifootball.com answered ${r.status}`);
  const body = (await r.json()) as unknown;
  if (body && typeof body === 'object' && !Array.isArray(body) && 'error' in body) {
    throw new Error(`apifootball.com: ${String((body as { message?: string }).message ?? 'error')}`);
  }
  return body;
};

const kenyaDay = (t: number) => new Date(t + 3 * 3600_000).toISOString().slice(0, 10);
const FINISHED = /^(Finished|After ET|After Pen\.?|FT)$/i;
const CALLED_OFF = /^(Postponed|Cancelled|Canceled|Abandoned|Awarded)$/i;

function clubName(seed: LocalLeagueSeed, teams: Set<string>, name: string): string | null {
  const n = name.trim();
  const mapped = seed.feed?.aliases[n] ?? n;
  if (teams.has(mapped)) return mapped;
  const low = mapped.toLowerCase();
  for (const t of teams) if (t.toLowerCase() === low) return t;
  return null;
}

export interface FeedReport { at: number; ok: boolean; error?: string; opened: number; moved: number; results: number; postponed: number; table: boolean; problems: string[] }

/** One sync of one league. Never throws: problems are reported (and kept for the admin page). */
export async function syncLeague(db: DB, seed: LocalLeagueSeed, get: FeedFetch = apifootball, now = Date.now()): Promise<FeedReport> {
  const report: FeedReport = { at: now, ok: false, opened: 0, moved: 0, results: 0, postponed: 0, table: false, problems: [] };
  const comp = one(db, 'SELECT * FROM competitions WHERE external_key = ?', seed.key);
  if (!comp || !seed.feed) return { ...report, error: 'League not set up for the feed' };
  const compId = comp.id as number;
  const teams = new Set(JSON.parse(comp.teams) as string[]);
  const unknown = new Set<string>();
  const club = (n: string) => {
    const c = clubName(seed, teams, n);
    if (!c) unknown.add(n);
    return c;
  };
  try {
    const events = (await get({ action: 'get_events', league_id: seed.feed.apifootballLeagueId, from: kenyaDay(now - 7 * DAY), to: kenyaDay(now + 21 * DAY) })) as FeedEvent[];
    if (!Array.isArray(events)) throw new Error('Unexpected reply for fixtures');
    for (const e of events) {
      const home = club(e.match_hometeam_name);
      const away = club(e.match_awayteam_name);
      if (!home || !away || home === away) continue;
      let start: number;
      try {
        start = kenyaTime(e.match_date, e.match_time);
      } catch {
        continue; // no usable time yet
      }
      const status = (e.match_status ?? '').trim();
      const link = one(db, 'SELECT * FROM local_feed_links WHERE feed_id = ?', e.match_id);
      // Our match for this game: linked before, or (published by hand) same clubs within a day and a half.
      const ours: Row | undefined =
        (link?.match_id ? one(db, 'SELECT * FROM matches WHERE id = ?', link.match_id) : undefined) ??
        one(db, "SELECT * FROM matches WHERE competition_id = ? AND source = 'local' AND home = ? AND away = ? AND ABS(start_time - ?) < ? ORDER BY ABS(start_time - ?) LIMIT 1", compId, home, away, start, 36 * 3600_000, start);
      const remember = (matchId: number | null) =>
        run(db, 'INSERT INTO local_feed_links (feed_id, competition_id, match_id) VALUES (?, ?, ?) ON CONFLICT(feed_id) DO UPDATE SET match_id = COALESCE(excluded.match_id, match_id)', e.match_id, compId, matchId);

      if (FINISHED.test(status)) {
        const hs = Number(e.match_hometeam_score);
        const as = Number(e.match_awayteam_score);
        if (!ours || !Number.isInteger(hs) || !Number.isInteger(as) || e.match_hometeam_score === '') continue;
        remember(ours.id as number);
        if (ours.status === 'finished' || ours.voided) continue;
        const pending = one(db, 'SELECT * FROM local_results WHERE match_id = ?', ours.id);
        if (!pending) {
          run(db, 'INSERT INTO local_results (match_id, home_score, away_score, entered_by, entered_at) VALUES (?, ?, ?, ?, ?)', ours.id, hs, as, FEED_USER, now);
          report.results++;
        } else if (pending.home_score !== hs || pending.away_score !== as) {
          report.problems.push(`${home} v ${away}: the feed says ${hs}–${as} but ${pending.home_score}–${pending.away_score} was entered. Check it.`);
        }
        continue;
      }
      if (CALLED_OFF.test(status)) {
        // Only matches we have open; the feed also lists stray "postponed" duplicates.
        if (!ours || ours.status !== 'upcoming' || ours.voided) continue;
        remember(ours.id as number);
        if (!one(db, 'SELECT 1 FROM local_feed_links WHERE feed_id = ? AND postponed_at IS NOT NULL', e.match_id)) {
          run(db, 'UPDATE local_feed_links SET postponed_at = ? WHERE feed_id = ?', now, e.match_id);
          bus.publish('odds', suspendMatchOutcomes(db, ours.id as number));
          report.postponed++;
        }
        report.problems.push(`${home} v ${away}: the feed says ${status.toLowerCase()}. Betting is paused; void it in Open matches if it's called off.`);
        continue;
      }
      if (status && !/^(Not Started|NS|)$/i.test(status)) continue; // in play: nothing to do until it finishes
      if (ours) {
        remember(ours.id as number);
        // A moved kick-off (only before it starts, and only for matches that haven't kicked off).
        if (ours.status === 'upcoming' && ours.start_time !== start && start > now) {
          run(db, 'UPDATE matches SET start_time = ? WHERE id = ?', start, ours.id); // players see it on their next refresh
          report.moved++;
        }
        continue;
      }
      if (link?.match_id) continue; // ours was voided or removed: leave it
      // New to us: open it for betting (from a waiting fixture with the same clubs, or a new one).
      try {
        const draft =
          one(db, 'SELECT * FROM local_fixtures WHERE competition_id = ? AND home = ? AND away = ? AND match_id IS NULL ORDER BY ABS(julianday(match_date) - julianday(?)) LIMIT 1', compId, home, away, e.match_date) ??
          addFixtureRow(db, null, compId, home, away, e.match_date, now);
        const { matchId } = openFixture(db, null, draft, e.match_date, start, null, now);
        remember(matchId);
        report.opened++;
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        if (!/at least 10 minutes away/.test(why)) report.problems.push(`${home} v ${away} (${e.match_date} ${e.match_time}): ${why}`);
      }
    }

    const table = (await get({ action: 'get_standings', league_id: seed.feed.apifootballLeagueId })) as FeedStanding[];
    if (Array.isArray(table) && table.length) {
      const rows: TableBaseRow[] = [];
      for (const r of table) {
        const team = club(r.team_name);
        if (team) rows.push({ team, won: Number(r.overall_league_W), drawn: Number(r.overall_league_D), lost: Number(r.overall_league_L), gf: Number(r.overall_league_GF), ga: Number(r.overall_league_GA) });
      }
      if (rows.length === table.length && rows.every((r) => [r.won, r.drawn, r.lost, r.gf, r.ga].every(Number.isInteger))) {
        setTableBase(db, null, compId, now, rows, null, now);
        report.table = true;
      } else {
        report.problems.push('The table was not updated: some clubs in it are not known here (see below).');
      }
    }
    report.ok = true;
  } catch (err) {
    report.error = err instanceof Error ? err.message.replace(feedKey() || '\u0000', '***') : 'Feed error';
  }
  for (const n of unknown) report.problems.push(`Unknown club name from the feed: "${n}". Add it to the club list or the name map.`);
  run(
    db,
    `INSERT INTO local_feed_state (competition_id, last_at, last_ok_at, report) VALUES (?, ?, ?, ?)
     ON CONFLICT(competition_id) DO UPDATE SET last_at = excluded.last_at, last_ok_at = COALESCE(excluded.last_ok_at, last_ok_at), report = excluded.report`,
    compId, now, report.ok ? now : null, JSON.stringify(report),
  );
  if (report.results) alertAdmins(db, 'local_results', `${report.results} result${report.results === 1 ? '' : 's'} from the data feed to confirm`, 'Check each score and confirm it so bets settle.', '/admin/local-leagues', now, 'trading');
  if (report.postponed) alertAdmins(db, 'local_feed', 'A Kenyan league match is postponed', 'Betting on it is paused. Void it in Kenyan leagues if it is called off.', '/admin/local-leagues', now, 'trading');
  return report;
}

export async function syncLeagues(db: DB, get: FeedFetch = apifootball, now = Date.now()) {
  if (!feedKey() && get === apifootball) return [];
  const out: FeedReport[] = [];
  for (const seed of LOCAL_LEAGUES) if (seed.feed) out.push(await syncLeague(db, seed, get, now));
  return out;
}

/** What the admin page shows about the feed for a league. */
export function feedStatus(db: DB, compId: number) {
  const s = one(db, 'SELECT * FROM local_feed_state WHERE competition_id = ?', compId);
  return {
    configured: !!feedKey(),
    lastAt: (s?.last_at as number | undefined) ?? null,
    lastOkAt: (s?.last_ok_at as number | undefined) ?? null,
    report: s ? (JSON.parse(s.report as string) as FeedReport) : null,
  };
}

let running = false;
let lastRun = 0;
/** Called every second; syncs once an hour (and soon after the server starts). */
export function leagueFeedTick(db: DB, now = Date.now()) {
  if (running || !feedKey() || now - lastRun < FEED_EVERY_MS) return;
  if (lastRun === 0 && process.uptime() < 30) return; // let the server settle first
  running = true;
  lastRun = now;
  void syncLeagues(db)
    .catch((e) => console.error('[league-feed] sync failed', e instanceof Error ? e.message : e))
    .finally(() => (running = false));
}

