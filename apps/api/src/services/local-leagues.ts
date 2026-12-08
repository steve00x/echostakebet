// Admin-run real leagues, for competitions no data feed covers (e.g. the Kenyan
// Premier League). Real clubs and real fixtures, priced by our own model:
//
//  - each club has a rating (1–100) set by the admins; a match's expected goals
//    come from the two ratings plus home advantage, and every market is priced
//    from that (the same Poisson model that prices the feed's derived markets);
//  - fixtures wait in the admin list until an admin sets the kick-off time; only
//    then do players see them. Betting closes at kick-off (nothing in play: we
//    have no live score), so the time has to be the real one;
//  - after the match one admin enters the final score and a second admin
//    confirms it; bets settle only then. A solo admin confirms by entering the
//    same score again. Postponed or abandoned matches are voided as usual.
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { bus } from '../lib/events.ts';
import { slugify } from '../lib/names.ts';
import { scoreDist } from '../lib/derive.ts';
import { applyOdds, approxClock, suspendMatchOutcomes, type Consensus } from './feed.ts';
import { settleMatch } from './bets.ts';
import { ensureTeam, clearWorldCaches } from './world.ts';
import { getSettings } from './settings.ts';
import { audit } from './users.ts';
import { alertAdmins } from './admin-alerts.ts';
import { LOCAL_LEAGUES, type LocalLeagueSeed } from './local-leagues-data.ts';
import { feedStatus } from './league-feed.ts';
import type { MatchUpdate, OddsUpdate } from '../../../../packages/shared/types.ts';

const MIN = 60_000;
const EAT_MS = 3 * 3600_000;
/** A result can be entered this long after kick-off at the earliest (a full match). */
export const RESULT_AFTER_MS = 105 * MIN;
/** Fixtures must be published at least this long before kick-off. */
const PUBLISH_LEAD_MS = 10 * MIN;
const DEFAULT_RATING = 55;

// ---- the model ----
/** Expected goals from two ratings (1–100). Level teams: about 1.1 vs 0.9 (home advantage), ~2 goals a game. */
export function expectedGoals(home: number, away: number) {
  const diff = (home - away) / 100;
  return { lh: Math.exp(0.1 + 0.9 * diff), la: Math.exp(-0.1 - 0.9 * diff) };
}
/** Fair probabilities for the main markets, in the shape the feed's pricing takes. */
export function consensusFor(home: number, away: number): Consensus {
  const { lh, la } = expectedGoals(home, away);
  const d = scoreDist({ kind: 'poisson', lh, la, ot: false }, 12);
  let p1 = 0, pX = 0, p2 = 0, over = 0;
  for (const [k, p] of d) {
    const [h, a] = k.split('-').map(Number) as [number, number];
    if (h > a) p1 += p;
    else if (h === a) pX += p;
    else p2 += p;
    if (h + a > 2.5) over += p;
  }
  const sum = p1 + pX + p2;
  return { h2h: { '1': p1 / sum, X: pX / sum, '2': p2 / sum }, totals: { line: 2.5, over, under: 1 - over }, spread: null, books: 0 };
}

const isLocal = (c: Row | undefined) => !!c && typeof c.external_key === 'string' && c.external_key.startsWith('local_');
const ratingOf = (db: DB, compId: number, team: string) =>
  Number(one(db, 'SELECT rating FROM local_team_ratings WHERE competition_id = ? AND team = ?', compId, team)?.rating ?? DEFAULT_RATING);

/**
 * (Re)prices an upcoming match: from the two clubs' ratings, or from a trader's own
 * 1X2 price when one is set (goals expected still come from the ratings). Every
 * other market is fitted to the 1X2, so they always agree with it.
 */
export function priceLocalMatch(db: DB, matchId: number): OddsUpdate[] {
  const m = one(db, 'SELECT * FROM matches WHERE id = ?', matchId);
  if (!m || m.source !== 'local' || m.status !== 'upcoming') return [];
  const s = getSettings(db);
  const c = consensusFor(ratingOf(db, m.competition_id, m.home), ratingOf(db, m.competition_id, m.away));
  const o = one(db, 'SELECT * FROM local_price_overrides WHERE match_id = ?', matchId);
  if (o) c.h2h = { '1': o.p_home, X: o.p_draw, '2': o.p_away };
  return applyOdds(db, matchId, 'soccer', c, s.oddsMargin, false, { derivedMargin: s.oddsMargin + s.derivedExtraMargin });
}

/**
 * A trader sets the 1X2 odds of one match by hand. The odds typed are turned into
 * chances (their built-in margin removed), then priced with our usual margin, so
 * the prices players see stay consistent with every other match.
 */
export function setMatchOdds(db: DB, adminId: number, matchId: number, odds: { home: number; draw: number; away: number }, ip: string | null = null, now = Date.now()) {
  const m = one(db, 'SELECT * FROM matches WHERE id = ?', matchId);
  if (!m || m.source !== 'local') throw notFound('Match not found');
  if (m.status !== 'upcoming' || now >= (m.start_time as number)) throw conflict('CLOSED', 'Betting on this match has closed');
  const list = [odds.home, odds.draw, odds.away];
  if (!list.every((x) => Number.isFinite(x) && x >= 1.01 && x <= 100)) throw badRequest('BAD_ODDS', 'Odds go from 1.01 to 100');
  const implied = list.map((x) => 1 / x);
  const book = implied.reduce((a, b) => a + b, 0);
  // A book under 100% would pay out more than it takes in on every result.
  if (book < 1) throw badRequest('UNDER_BOOK', `These odds add up to ${(book * 100).toFixed(1)}%: below 100% every result loses money. Lower at least one price.`);
  const [ph, pd, pa] = implied.map((p) => p / book) as [number, number, number];
  const updates = tx(db, () => {
    run(
      db, `INSERT INTO local_price_overrides (match_id, p_home, p_draw, p_away, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (match_id) DO UPDATE SET p_home = excluded.p_home, p_draw = excluded.p_draw, p_away = excluded.p_away, set_by = excluded.set_by, set_at = excluded.set_at`,
      matchId, ph, pd, pa, adminId, now,
    );
    return priceLocalMatch(db, matchId);
  });
  audit(db, adminId, 'local_odds_set', { matchId, home: odds.home, draw: odds.draw, away: odds.away }, ip, now);
  if (updates.length) bus.publish('odds', updates);
  return { ok: true };
}
/** Back to prices from the ratings. */
export function clearMatchOdds(db: DB, adminId: number, matchId: number, ip: string | null = null, now = Date.now()) {
  const m = one(db, 'SELECT * FROM matches WHERE id = ?', matchId);
  if (!m || m.source !== 'local') throw notFound('Match not found');
  const updates = tx(db, () => {
    run(db, 'DELETE FROM local_price_overrides WHERE match_id = ?', matchId);
    return priceLocalMatch(db, matchId);
  });
  audit(db, adminId, 'local_odds_cleared', { matchId }, ip, now);
  if (updates.length) bus.publish('odds', updates);
  return { ok: true };
}

// ---- leagues ----
/** Creates a league (clubs, ratings, fixtures waiting for times) once; later runs change nothing. */
export function ensureLocalLeague(db: DB, seed: LocalLeagueSeed, now = Date.now()): number | null {
  const sport = one(db, "SELECT id FROM sports WHERE slug = 'soccer'");
  if (!sport) return null;
  const have = one(db, 'SELECT id FROM competitions WHERE external_key = ?', seed.key);
  if (have) return have.id as number;
  const id = tx(db, () => {
    run(db, 'INSERT OR IGNORE INTO categories (sport_id, name) VALUES (?, ?)', sport.id, seed.category);
    const cat = one(db, 'SELECT id FROM categories WHERE sport_id = ? AND name = ?', sport.id, seed.category)!;
    let slug = slugify(seed.name);
    if (one(db, 'SELECT 1 FROM competitions WHERE slug = ?', slug)) slug = `${slug}-${seed.key.replace(/_/g, '-')}`;
    const { id } = run(
      db, 'INSERT INTO competitions (sport_id, category_id, slug, name, featured, teams, external_key) VALUES (?, ?, ?, ?, ?, ?, ?)',
      sport.id, cat.id, slug, seed.name, seed.featured ? 1 : 0, JSON.stringify(seed.teams.map((t) => t.name)), seed.key,
    );
    for (const t of seed.teams) {
      ensureTeam(db, sport.id, id, t.name, { squad: false }); // real clubs: no made-up players
      run(db, 'INSERT INTO local_team_ratings (competition_id, team, rating) VALUES (?, ?, ?)', id, t.name, t.rating);
    }
    for (const [date, home, away] of seed.fixtures) {
      run(db, 'INSERT INTO local_fixtures (competition_id, home, away, match_date, created_at) VALUES (?, ?, ?, ?, ?)', id, home, away, date, now);
    }
    return id;
  });
  clearWorldCaches();
  return id;
}
export const ensureLocalLeagues = (db: DB, now = Date.now()) => LOCAL_LEAGUES.forEach((l) => ensureLocalLeague(db, l, now));

function localComp(db: DB, compId: number) {
  const c = one(db, 'SELECT * FROM competitions WHERE id = ?', compId);
  if (!c || !isLocal(c)) throw notFound('League not found');
  return c;
}
// ---- league table starting point ----
export interface TableBaseRow { team: string; won: number; drawn: number; lost: number; gf: number; ga: number }

/**
 * The real table as it stood on a date, typed in by an admin. EchoStake adds the results it
 * records after that date. A real table always balances (every win is someone's loss, every
 * goal scored is one conceded), so an unbalanced one is a typo and is refused.
 */
export function setTableBase(db: DB, adminId: number | null, compId: number, asOf: number, rows: TableBaseRow[], ip: string | null = null, now = Date.now()) {
  const c = localComp(db, compId);
  if (asOf > now) throw badRequest('TABLE_FUTURE', 'The table date cannot be in the future');
  const seen = new Set<string>();
  for (const r of rows) {
    clubIn(c, r.team);
    if (seen.has(r.team)) throw badRequest('TABLE_TWICE', `${r.team} is in the table twice`);
    seen.add(r.team);
  }
  const sum = (k: keyof Omit<TableBaseRow, 'team'>) => rows.reduce((s, r) => s + r[k], 0);
  // Typed in by hand: refuse a table that doesn't add up. (The data feed's table is the official one, as published.)
  if (adminId !== null && sum('won') !== sum('lost')) throw badRequest('TABLE_UNBALANCED', `Wins (${sum('won')}) and losses (${sum('lost')}) should be equal across the table. Check for a typo.`);
  if (adminId !== null && sum('gf') !== sum('ga')) throw badRequest('TABLE_UNBALANCED', `Goals scored (${sum('gf')}) and conceded (${sum('ga')}) should be equal across the table. Check for a typo.`);
  if (adminId !== null && sum('drawn') % 2) throw badRequest('TABLE_UNBALANCED', `Draws add up to ${sum('drawn')}; every draw counts for two clubs, so it should be even. Check for a typo.`);
  tx(db, () => {
    run(db, 'DELETE FROM league_table_base WHERE competition_id = ?', compId);
    for (const r of rows) run(db, 'INSERT INTO league_table_base (competition_id, team, won, drawn, lost, gf, ga) VALUES (?, ?, ?, ?, ?, ?, ?)', compId, r.team, r.won, r.drawn, r.lost, r.gf, r.ga);
    run(
      db,
      'INSERT INTO league_table_base_meta (competition_id, as_of, set_by, set_at) VALUES (?, ?, ?, ?) ON CONFLICT(competition_id) DO UPDATE SET as_of = excluded.as_of, set_by = excluded.set_by, set_at = excluded.set_at',
      compId, asOf, adminId ?? 0, now,
    );
  });
  if (adminId !== null) audit(db, adminId, 'league_table_set', { competitionId: compId, asOf, clubs: rows.length }, ip, now);
  return { ok: true };
}

export function clearTableBase(db: DB, adminId: number, compId: number, ip: string | null = null, now = Date.now()) {
  localComp(db, compId);
  tx(db, () => {
    run(db, 'DELETE FROM league_table_base WHERE competition_id = ?', compId);
    run(db, 'DELETE FROM league_table_base_meta WHERE competition_id = ?', compId);
  });
  audit(db, adminId, 'league_table_cleared', { competitionId: compId }, ip, now);
  return { ok: true };
}

function clubIn(c: Row, team: string) {
  if (!(JSON.parse(c.teams) as string[]).includes(team)) throw badRequest('UNKNOWN_TEAM', `${team} is not in ${c.name}`);
}

/** Kenya date + "HH:MM" to a timestamp. */
export function kenyaTime(date: string, time: string): number {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!d || !t) throw badRequest('BAD_TIME', 'Give the date as YYYY-MM-DD and the time as HH:MM (Kenya time)');
  return Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2])) - EAT_MS;
}

// ---- admin actions ----
export function setRating(db: DB, adminId: number, compId: number, team: string, rating: number, ip: string | null = null, now = Date.now()) {
  const c = localComp(db, compId);
  clubIn(c, team);
  if (!(rating >= 1 && rating <= 100)) throw badRequest('BAD_RATING', 'Ratings go from 1 to 100');
  const before = ratingOf(db, compId, team);
  const odds = tx(db, () => {
    run(db, 'INSERT INTO local_team_ratings (competition_id, team, rating) VALUES (?, ?, ?) ON CONFLICT (competition_id, team) DO UPDATE SET rating = excluded.rating', compId, team, rating);
    const out: OddsUpdate[] = [];
    // Every upcoming match of this club is re-priced straight away.
    for (const m of all(db, "SELECT id FROM matches WHERE competition_id = ? AND source = 'local' AND status = 'upcoming' AND start_time > ? AND (home = ? OR away = ?)", compId, now, team, team)) {
      out.push(...priceLocalMatch(db, m.id as number));
    }
    return out;
  });
  audit(db, adminId, 'local_rating_set', { competitionId: compId, team, from: before, to: rating }, ip, now);
  if (odds.length) bus.publish('odds', odds);
  return { ok: true };
}

/** A fixture for the list (players don't see it until it has a kick-off time). */
export function addFixture(db: DB, adminId: number, compId: number, home: string, away: string, date: string, ip: string | null = null, now = Date.now()) {
  const c = localComp(db, compId);
  clubIn(c, home);
  clubIn(c, away);
  if (home === away) throw badRequest('SAME_TEAM', 'Pick two different clubs');
  kenyaTime(date, '00:00'); // checks the date
  const { id } = addFixtureRow(db, adminId, compId, home, away, date, now);
  audit(db, adminId, 'local_fixture_added', { fixtureId: id, home, away, date }, ip, now);
  return { id };
}
/** A waiting fixture row (by an admin, or the data feed when adminId is null). */
export function addFixtureRow(db: DB, adminId: number | null, compId: number, home: string, away: string, date: string, now = Date.now()): Row {
  const { id } = run(db, 'INSERT INTO local_fixtures (competition_id, home, away, match_date, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', compId, home, away, date, adminId, now);
  return one(db, 'SELECT * FROM local_fixtures WHERE id = ?', id)!;
}
export function removeFixture(db: DB, adminId: number, fixtureId: number, ip: string | null = null, now = Date.now()) {
  const f = one(db, 'SELECT * FROM local_fixtures WHERE id = ?', fixtureId);
  if (!f) throw notFound('Fixture not found');
  if (f.match_id) throw conflict('PUBLISHED', 'This match is already open for betting. Void it instead if it was called off.');
  run(db, 'DELETE FROM local_fixtures WHERE id = ?', fixtureId);
  audit(db, adminId, 'local_fixture_removed', { fixtureId, home: f.home, away: f.away, date: f.match_date }, ip, now);
  return { ok: true };
}

/** Set the real kick-off time: the match opens for betting, priced from the ratings. */
export function publishFixture(db: DB, adminId: number, fixtureId: number, time: string, date: string | null = null, ip: string | null = null, now = Date.now()) {
  const f = one(db, 'SELECT * FROM local_fixtures WHERE id = ?', fixtureId);
  if (!f) throw notFound('Fixture not found');
  if (f.match_id) throw conflict('PUBLISHED', 'This match is already open for betting');
  const day = date ?? (f.match_date as string);
  return openFixture(db, adminId, f, day, kenyaTime(day, time), ip, now);
}

/** Opens a waiting fixture for betting at a kick-off time (an admin, or the data feed when adminId is null). */
export function openFixture(db: DB, adminId: number | null, f: Row, day: string, start: number, ip: string | null = null, now = Date.now()) {
  const c = localComp(db, f.competition_id);
  const fixtureId = f.id as number;
  if (start < now + PUBLISH_LEAD_MS) throw badRequest('TOO_LATE', 'Kick-off must be at least 10 minutes away to open betting');
  const clash = one(
    db, "SELECT id FROM matches WHERE source = 'local' AND status != 'finished' AND voided = 0 AND ABS(start_time - ?) < ? AND (home IN (?, ?) OR away IN (?, ?))",
    start, 3 * 3600_000, f.home, f.away, f.home, f.away,
  );
  if (clash) throw conflict('CLASH', 'One of these clubs already plays within 3 hours of that time');
  const { matchId, odds } = tx(db, () => {
    const { id } = run(
      db, "INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, strength, source) VALUES (?, ?, ?, ?, ?, 'upcoming', 0, 'local')",
      c.sport_id, c.id, f.home, f.away, start,
    );
    run(db, 'UPDATE local_fixtures SET match_id = ?, match_date = ? WHERE id = ?', id, day, fixtureId);
    return { matchId: id, odds: priceLocalMatch(db, id) };
  });
  audit(db, adminId, 'local_fixture_published', { fixtureId, matchId, home: f.home, away: f.away, startTime: start }, ip, now);
  if (odds.length) bus.publish('odds', odds);
  return { matchId, startTime: start };
}

/** How many admins can confirm results (a solo admin confirms by entering the score twice). */
const activeAdmins = (db: DB) => Number(one(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND deleted_at IS NULL AND suspended_at IS NULL")!.n);

/**
 * Enter the final score. The first entry waits; a second admin entering the same
 * score confirms it and the bets settle. Different scores are refused (clear and re-enter).
 */
export function enterResult(db: DB, adminId: number, matchId: number, home: number, away: number, ip: string | null = null, now = Date.now()) {
  if (![home, away].every((n) => Number.isInteger(n) && n >= 0 && n <= 30)) throw badRequest('BAD_SCORE', 'Scores are whole numbers from 0 to 30');
  const m = one(db, 'SELECT * FROM matches WHERE id = ?', matchId);
  if (!m || m.source !== 'local') throw notFound('Match not found');
  if (m.status === 'finished') throw conflict('FINISHED', 'This match is already settled');
  if (now < (m.start_time as number) + RESULT_AFTER_MS) throw conflict('TOO_EARLY', 'The match is not over yet: results open 105 minutes after kick-off');
  const pending = one(db, 'SELECT * FROM local_results WHERE match_id = ?', matchId);
  if (!pending) {
    run(db, 'INSERT INTO local_results (match_id, home_score, away_score, entered_by, entered_at) VALUES (?, ?, ?, ?, ?)', matchId, home, away, adminId, now);
    audit(db, adminId, 'local_result_entered', { matchId, home, away }, ip, now);
    return { state: 'waiting' as const, solo: activeAdmins(db) <= 1 };
  }
  if (pending.home_score !== home || pending.away_score !== away) {
    throw conflict('MISMATCH', `That doesn't match the score already entered (${pending.home_score}–${pending.away_score}). Check it; if that one was wrong, clear it and enter the right score.`);
  }
  if (pending.entered_by === adminId && activeAdmins(db) > 1) throw forbidden('SAME_ADMIN', 'Another admin has to confirm the score you entered');
  const update: MatchUpdate = { id: matchId, status: 'finished', minute: 90, homeScore: home, awayScore: away, suspended: false };
  tx(db, () => {
    run(db, 'UPDATE local_results SET confirmed_by = ?, confirmed_at = ? WHERE match_id = ?', adminId, now, matchId);
    run(db, "UPDATE matches SET status = 'finished', home_score = ?, away_score = ?, clock = 90, finished_at = ? WHERE id = ?", home, away, now, matchId);
    settleMatch(db, matchId, now);
  });
  audit(db, adminId, 'local_result_confirmed', { matchId, home, away, enteredBy: pending.entered_by }, ip, now);
  bus.publish('matches', [update]);
  return { state: 'settled' as const };
}
/** Clear a score that was entered by mistake (before it is confirmed). */
export function clearResult(db: DB, adminId: number, matchId: number, ip: string | null = null, now = Date.now()) {
  const p = one(db, 'SELECT * FROM local_results WHERE match_id = ? AND confirmed_at IS NULL', matchId);
  if (!p) throw notFound('No score waiting for confirmation');
  run(db, 'DELETE FROM local_results WHERE match_id = ?', matchId);
  audit(db, adminId, 'local_result_cleared', { matchId, home: p.home_score, away: p.away_score }, ip, now);
  return { ok: true };
}

// ---- the clock ----
/** Kick-offs (betting closes; the match shows as in play) and a reminder about missing results. */
export function localLeaguesTick(db: DB, now = Date.now()) {
  const odds: OddsUpdate[] = [];
  const matches: MatchUpdate[] = [];
  for (const m of all(db, "SELECT * FROM matches WHERE source = 'local' AND status IN ('upcoming', 'live') AND voided = 0 AND start_time <= ?", now)) {
    const clock = approxClock('soccer', (now - (m.start_time as number)) / MIN);
    if (m.status === 'upcoming') {
      run(db, "UPDATE matches SET status = 'live', clock = ? WHERE id = ?", clock, m.id);
      odds.push(...suspendMatchOutcomes(db, m.id));
      matches.push({ id: m.id, status: 'live', minute: Math.floor(clock), homeScore: 0, awayScore: 0, suspended: true });
    } else if (Math.floor(clock) !== Math.floor(m.clock)) {
      run(db, 'UPDATE matches SET clock = ? WHERE id = ?', clock, m.id);
    }
  }
  if (odds.length) bus.publish('odds', odds);
  if (matches.length) bus.publish('matches', matches);
  // Remind the traders (at most every 3 hours) about matches still waiting for a score.
  const late = Number(one(db, "SELECT COUNT(*) AS n FROM matches WHERE source = 'local' AND status = 'live' AND start_time < ?", now - 3 * 3600_000)!.n);
  if (late) alertAdmins(db, 'local_results', `${late} local league match${late === 1 ? '' : 'es'} waiting for a result`, 'Enter and confirm the final scores so bets can settle.', '/admin/local-leagues', now, 'trading');
}

// ---- the admin page ----
export function localLeaguesOverview(db: DB, now = Date.now()) {
  const comps = all(db, "SELECT * FROM competitions WHERE external_key LIKE 'local\\_%' ESCAPE '\\' ORDER BY name");
  return {
    solo: activeAdmins(db) <= 1,
    leagues: comps.map((c) => {
      const odds1x2 = (matchId: number) => {
        const rows = all(db, "SELECT o.code, o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE o.match_id = ? AND mk.code = '1X2' AND o.status != 'suspended'", matchId);
        const by = new Map(rows.map((r) => [r.code as string, Number(r.odds)]));
        return by.has('1') && by.has('X') && by.has('2') ? { home: by.get('1')!, draw: by.get('X')!, away: by.get('2')! } : null;
      };
      const ratings = new Map(all(db, 'SELECT team, rating FROM local_team_ratings WHERE competition_id = ?', c.id).map((r) => [r.team as string, Number(r.rating)]));
      const matchRows = all(
        db,
        `SELECT m.id, m.home, m.away, m.start_time, m.status, m.home_score, m.away_score, m.voided,
            r.home_score AS r_home, r.away_score AS r_away, r.entered_by, r.confirmed_at, u.username AS entered_name
          FROM matches m LEFT JOIN local_results r ON r.match_id = m.id LEFT JOIN users u ON u.id = r.entered_by
          WHERE m.competition_id = ? AND m.source = 'local' AND (m.status != 'finished' OR m.finished_at > ?) ORDER BY m.start_time`,
        c.id, now - 7 * 86_400_000,
      );
      const meta = one(db, 'SELECT as_of FROM league_table_base_meta WHERE competition_id = ?', c.id);
      return {
        id: c.id as number,
        name: c.name as string,
        active: c.active !== 0,
        feed: LOCAL_LEAGUES.find((l) => l.key === c.external_key)?.feed ? feedStatus(db, c.id as number) : null,
        tableBase: meta
          ? {
              asOf: meta.as_of as number,
              rows: all(db, 'SELECT team, won, drawn, lost, gf, ga FROM league_table_base WHERE competition_id = ?', c.id) as unknown as TableBaseRow[],
            }
          : null,
        teams: (JSON.parse(c.teams) as string[]).map((t) => ({ name: t, rating: ratings.get(t) ?? DEFAULT_RATING })).sort((a, b) => b.rating - a.rating),
        drafts: all(db, 'SELECT id, home, away, match_date FROM local_fixtures WHERE competition_id = ? AND match_id IS NULL ORDER BY match_date, id', c.id)
          .map((f) => ({ id: f.id as number, home: f.home as string, away: f.away as string, date: f.match_date as string })),
        matches: matchRows.map((m) => ({
          id: m.id as number, home: m.home as string, away: m.away as string, startTime: m.start_time as number,
          status: m.status as 'upcoming' | 'live' | 'finished', voided: !!m.voided,
          score: m.status === 'finished' ? { home: m.home_score as number, away: m.away_score as number } : null,
          resultOpen: m.status !== 'finished' && now >= (m.start_time as number) + RESULT_AFTER_MS,
          pending: m.r_home != null && !m.confirmed_at ? { home: m.r_home as number, away: m.r_away as number, by: (m.entered_by === 0 ? 'the data feed' : (m.entered_name ?? 'An admin')) as string, byId: m.entered_by as number } : null,
          // The 1X2 players see now, and whether a trader set it by hand.
          odds: m.status === 'upcoming' ? odds1x2(m.id as number) : null,
          manualOdds: !!one(db, 'SELECT 1 FROM local_price_overrides WHERE match_id = ?', m.id),
        })),
      };
    }),
  };
}
