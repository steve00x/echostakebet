// Live-match simulator: starts fixtures, advances clocks, simulates play
// (events + football stats), reprices markets, settles finished matches,
// notifies followers and keeps the fixture list full.
import { all, one, run, type DB, type Row } from '../db.ts';
import { bus } from '../lib/events.ts';
import { config } from '../config.ts';
import { SPORTS, type Rng } from '../lib/model.ts';
import { createMatch, repriceMatch, sportDefById } from './catalog.ts';
import { settleMatch } from './bets.ts';
import { ensureJackpot } from './jackpots.ts';
import { expireStalePayments } from './payments.ts';
import { notifyTeamFollowers } from './notifications.ts';
import { advance, breakTie, emptyStats, fullTimeEvent, type MatchStats, type SimState } from './sim.ts';
import { ensureWorld, insertEvents, matchStrength, squadsFor } from './world.ts';
import { COMPETITIONS, PROMOTIONS, UPCOMING_TARGET } from './fixtures-data.ts';
import type { MatchUpdate, OddsUpdate } from '../../../../packages/shared/types.ts';

const GOAL_SUSPEND_MS = 6000;
const FIVE_MIN = 5 * 60_000;
const TEAM_GAP_MS = 3 * 3600_000;

function matchUpdate(m: Row, now: number): MatchUpdate {
  return {
    id: m.id, status: m.status, minute: Math.floor(m.clock), homeScore: m.home_score, awayScore: m.away_score,
    suspended: m.suspended_until > now,
  };
}

export function tick(db: DB, now: number, rng: Rng = Math.random): { odds: OddsUpdate[]; matches: MatchUpdate[] } {
  const odds: OddsUpdate[] = [];
  const matches: MatchUpdate[] = [];

  // Kick-off reminders for followed teams (real and simulated fixtures), 15 minutes out.
  for (const m of all(db, "SELECT * FROM matches WHERE status = 'upcoming' AND reminded = 0 AND voided = 0 AND start_time BETWEEN ? AND ?", now, now + 15 * 60_000)) {
    run(db, 'UPDATE matches SET reminded = 1 WHERE id = ?', m.id);
    const at = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(m.start_time);
    notifyTeamFollowers(db, m.sport_id, [m.home, m.away], {
      kind: 'match', title: 'Kick-off soon', body: `${m.home} v ${m.away} starts at ${at}. Get your bets in.`, link: `/m/${m.id}`, event: 'kickoff_soon',
    }, now);
  }

  // Only fictional ("sim") matches are simulated; real fixtures are driven by the feed.
  // Kick-offs.
  for (const m of all(db, "SELECT * FROM matches WHERE source = 'sim' AND status = 'upcoming' AND start_time <= ?", now)) {
    const sport = sportDefById(db, m.sport_id);
    run(db, "UPDATE matches SET status = 'live', stats = ? WHERE id = ?", sport.slug === 'soccer' ? JSON.stringify(emptyStats()) : null, m.id);
    notifyTeamFollowers(db, m.sport_id, [m.home, m.away], { kind: 'match', title: 'Kick-off', body: `${m.home} v ${m.away} has started.`, link: `/m/${m.id}` }, now);
  }

  for (const m of all(db, "SELECT * FROM matches WHERE source = 'sim' AND status = 'live'")) {
    const sport = sportDefById(db, m.sport_id);
    const clock = Math.min(sport.duration, Math.max(0, (now - m.start_time) / config.msPerSimMinute));
    const state: SimState = {
      homeScore: m.home_score,
      awayScore: m.away_score,
      stats: m.stats ? (JSON.parse(m.stats) as MatchStats) : sport.slug === 'soccer' ? emptyStats() : null,
    };
    const events = advance(sport, m.strength, state, m.clock, clock, rng, squadsFor(db, m.sport_id, m.home, m.away));
    const scored = state.homeScore !== m.home_score || state.awayScore !== m.away_score;
    if (scored && sport.model === 'poisson') m.suspended_until = now + GOAL_SUSPEND_MS;
    const changedMinute = Math.floor(clock) !== Math.floor(m.clock);
    m.clock = clock;
    m.home_score = state.homeScore;
    m.away_score = state.awayScore;
    const stats = state.stats ? JSON.stringify(state.stats) : null;

    if (clock >= sport.duration) {
      breakTie(sport, state, rng);
      m.home_score = state.homeScore;
      m.away_score = state.awayScore;
      m.status = 'finished';
      insertEvents(db, m.id, [...events, fullTimeEvent(sport)]);
      run(db, "UPDATE matches SET status = 'finished', clock = ?, home_score = ?, away_score = ?, stats = ?, finished_at = ? WHERE id = ?", clock, m.home_score, m.away_score, stats, now, m.id);
      settleMatch(db, m.id, now);
      notifyTeamFollowers(db, m.sport_id, [m.home, m.away], {
        kind: 'match', title: 'Full-time', body: `${m.home} ${m.home_score}-${m.away_score} ${m.away}`, link: `/m/${m.id}`,
      }, now);
      matches.push(matchUpdate(m, now));
      continue;
    }
    insertEvents(db, m.id, events);
    run(db, 'UPDATE matches SET clock = ?, home_score = ?, away_score = ?, suspended_until = ?, stats = ? WHERE id = ?', clock, m.home_score, m.away_score, m.suspended_until, stats, m.id);
    odds.push(...repriceMatch(db, m, now));
    if (changedMinute || scored) matches.push(matchUpdate(m, now));
  }

  // Small pre-match drift so the betslip's odds-change handling is exercised.
  for (const m of all(db, "SELECT * FROM matches WHERE source = 'sim' AND status = 'upcoming' ORDER BY RANDOM() LIMIT 3")) {
    m.strength = Math.max(-2, Math.min(2, m.strength + (rng() - 0.5) * 0.08));
    run(db, 'UPDATE matches SET strength = ? WHERE id = ?', m.strength, m.id);
    odds.push(...repriceMatch(db, m, now));
  }

  if (config.dataSource === 'simulated') ensureFixtures(db, now, rng);
  ensureJackpot(db, now);
  if (config.mpesaMode === 'simulated') expireStalePayments(db, now); // real M-Pesa is reconciled by query
  return { odds, matches };
}

function pickPair(teams: string[], rng: Rng): [string, string] {
  const a = teams[Math.floor(rng() * teams.length)]!;
  let b = a;
  while (b === a) b = teams[Math.floor(rng() * teams.length)]!;
  return [a, b];
}

/** Teams that already have a fixture within 3 hours of `start`. */
const busyTeams = (db: DB, start: number) =>
  new Set(all(db, "SELECT home, away FROM matches WHERE status != 'finished' AND ABS(start_time - ?) < ?", start, TEAM_GAP_MS).flatMap((r) => [r.home, r.away]));

export function scheduleFixture(db: DB, comp: Row, home: string, away: string, start: number, rng: Rng): number {
  return createMatch(db, comp as { id: number; sport_id: number }, home, away, start, matchStrength(db, comp.sport_id, home, away, rng));
}

function scheduleFixtures(db: DB, sportSlug: string, count: number, startAt: (i: number) => number, rng: Rng) {
  const comps = all(db, `SELECT c.* FROM competitions c JOIN sports s ON s.id = c.sport_id WHERE s.slug = ? AND c.active = 1 AND s.active = 1 AND COALESCE(c.external_key, '') NOT LIKE 'local!_%' ESCAPE '!'` /* real clubs (admin-run leagues) are never simulated */, sportSlug);
  if (!comps.length) return;
  for (let i = 0; i < count; i++) {
    const comp = comps[Math.floor(rng() * comps.length)]!;
    const start = Math.round(startAt(i));
    const busy = busyTeams(db, start);
    const teams = (JSON.parse(comp.teams) as string[]).filter((t) => !busy.has(t));
    if (teams.length < 2) continue; // no free pairing at this time; the next tick tries again
    const [home, away] = pickPair(teams, rng);
    scheduleFixture(db, comp, home, away, start, rng);
  }
}

export function ensureFixtures(db: DB, now: number, rng: Rng = Math.random): void {
  for (const sport of SPORTS) {
    const target = UPCOMING_TARGET[sport.slug] ?? 10;
    const have = Number(one(db, "SELECT COUNT(*) AS n FROM matches m JOIN sports s ON s.id = m.sport_id WHERE s.slug = ? AND m.source = 'sim' AND m.status = 'upcoming'", sport.slug)?.n ?? 0);
    if (have >= target) continue;
    scheduleFixtures(db, sport.slug, target - have, () => {
      const offset = rng() < 0.4 ? 3 * 60_000 + rng() * 57 * 60_000 : 3600_000 + rng() * 47 * 3600_000;
      return Math.ceil((now + offset) / FIVE_MIN) * FIVE_MIN;
    }, rng);
  }
}

/** Seeds reference data, the fictional world and an initial spread of fixtures. Idempotent. */
export function seed(db: DB, now = Date.now(), rng: Rng = Math.random, source: 'simulated' | 'oddsapi' = config.dataSource): boolean {
  if (one(db, 'SELECT id FROM sports LIMIT 1')) {
    if (source === 'simulated') ensureWorld(db, now, rng); // upgrades databases created before teams/history existed
    return false;
  }
  SPORTS.forEach((s, i) => run(db, 'INSERT INTO sports (slug, name, sort) VALUES (?, ?, ?)', s.slug, s.name, i));
  if (source === 'oddsapi') {
    // Real-data mode: competitions, teams and fixtures come from the feed.
    PROMOTIONS.forEach((p, i) =>
      run(db, 'INSERT INTO promotions (slug, title, summary, body, cta_label, cta_link, hue, sort, image) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', p.slug, p.title, p.summary, p.body, p.cta_label, p.cta_link, p.hue, i, p.slug === 'crash-rocket' ? '/crash-hero.jpg' : null),
    );
    return true;
  }
  for (const c of COMPETITIONS) {
    const sportId = one(db, 'SELECT id FROM sports WHERE slug = ?', c.sport)!.id;
    run(db, 'INSERT OR IGNORE INTO categories (sport_id, name) VALUES (?, ?)', sportId, c.category);
    const catId = one(db, 'SELECT id FROM categories WHERE sport_id = ? AND name = ?', sportId, c.category)!.id;
    run(db, 'INSERT INTO competitions (sport_id, category_id, slug, name, featured, teams) VALUES (?, ?, ?, ?, ?, ?)', sportId, catId, c.slug, c.name, c.featured ? 1 : 0, JSON.stringify(c.teams));
  }
  PROMOTIONS.forEach((p, i) =>
    run(db, 'INSERT INTO promotions (slug, title, summary, body, cta_label, cta_link, hue, sort, image) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', p.slug, p.title, p.summary, p.body, p.cta_label, p.cta_link, p.hue, i, p.slug === 'crash-rocket' ? '/crash-hero.jpg' : null),
  );
  ensureWorld(db, now, rng);
  for (const sport of SPORTS) {
    const realDuration = sport.duration * config.msPerSimMinute;
    // A few matches already in play, then the regular upcoming spread.
    scheduleFixtures(db, sport.slug, Math.max(2, Math.round((UPCOMING_TARGET[sport.slug] ?? 10) * 0.12)), () => now - rng() * realDuration * 0.85, rng);
  }
  ensureFixtures(db, now, rng);
  ensureJackpot(db, now);
  return true;
}

export class Engine {
  db: DB;
  timer: NodeJS.Timeout | null = null;

  constructor(db: DB) {
    this.db = db;
  }

  start(): void {
    const step = () => {
      try {
        const { odds, matches } = tick(this.db, Date.now());
        if (odds.length) bus.publish('odds', odds);
        if (matches.length) bus.publish('matches', matches);
      } catch (e) {
        console.error('[engine] tick failed', e);
      }
    };
    step();
    this.timer = setInterval(step, config.engineTickMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
