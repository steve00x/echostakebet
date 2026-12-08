// Fictional world: teams (with stable ratings), football squads and a generated
// season of past results so tables, form, H2H and player stats are meaningful.
import { all, one, run, tx, type DB } from '../db.ts';
import { SQUAD, playerName, slugify, teamRating } from '../lib/names.ts';
import { sportBySlug, type Rng } from '../lib/model.ts';
import { advance, breakTie, emptyStats, fullTimeEvent, type SimEvent, type SimPlayer, type SimState } from './sim.ts';

const squadCache = new Map<string, SimPlayer[]>();
const ratingCache = new Map<string, number>();

export function clearWorldCaches(): void {
  squadCache.clear();
  ratingCache.clear();
}

/**
 * Creates a team if it does not exist yet. Fictional football teams get a
 * generated squad; real teams (from a data feed) never do.
 */
export function ensureTeam(db: DB, sportId: number, competitionId: number, name: string, opts: { squad?: boolean } = {}): number {
  const existing = one(db, 'SELECT id FROM teams WHERE sport_id = ? AND name = ?', sportId, name);
  if (existing) return existing.id;
  const sport = one(db, 'SELECT slug FROM sports WHERE id = ?', sportId)!;
  let slug = slugify(name);
  if (one(db, 'SELECT 1 FROM teams WHERE slug = ?', slug)) slug = `${slug}-${sport.slug}`;
  const { id } = run(db, 'INSERT INTO teams (sport_id, competition_id, name, slug, rating) VALUES (?, ?, ?, ?, ?)', sportId, competitionId, name, slug, teamRating(name));
  if (sport.slug === 'soccer' && opts.squad !== false) {
    SQUAD.forEach((s, i) =>
      run(db, 'INSERT INTO players (team_id, name, position, number, squad_index) VALUES (?, ?, ?, ?, ?)', id, playerName(name, i), s.position, s.number, i),
    );
  }
  return id;
}

export function ensureTeams(db: DB): void {
  tx(db, () => {
    for (const c of all(db, "SELECT c.id, c.sport_id, c.teams FROM competitions c WHERE COALESCE(c.external_key, '') NOT LIKE 'local!_%' ESCAPE '!' ORDER BY c.id")) {
      for (const name of JSON.parse(c.teams) as string[]) ensureTeam(db, c.sport_id, c.id, name);
    }
  });
}

export function squadFor(db: DB, sportId: number, team: string): SimPlayer[] {
  const key = `${sportId}:${team}`;
  let s = squadCache.get(key);
  if (!s) {
    s = all(db, 'SELECT p.id, p.position, p.squad_index FROM players p JOIN teams t ON t.id = p.team_id WHERE t.sport_id = ? AND t.name = ? ORDER BY p.squad_index', sportId, team) as SimPlayer[];
    squadCache.set(key, s);
  }
  return s;
}

export function squadsFor(db: DB, sportId: number, home: string, away: string) {
  const h = squadFor(db, sportId, home);
  const a = squadFor(db, sportId, away);
  return h.length && a.length ? { home: h, away: a } : null;
}

function ratingOf(db: DB, sportId: number, team: string): number {
  const key = `${sportId}:${team}`;
  let r = ratingCache.get(key);
  if (r === undefined) {
    r = (one(db, 'SELECT rating FROM teams WHERE sport_id = ? AND name = ?', sportId, team)?.rating as number | undefined) ?? teamRating(team);
    ratingCache.set(key, r);
  }
  return r;
}

/** Match strength from team ratings, home advantage and a little noise. */
export function matchStrength(db: DB, sportId: number, home: string, away: string, rng: Rng): number {
  const s = (ratingOf(db, sportId, home) - ratingOf(db, sportId, away)) * 1.2 + 0.2 + (rng() - 0.5) * 0.3;
  return Math.max(-2, Math.min(2, s));
}

export function insertEvents(db: DB, matchId: number, events: SimEvent[]): void {
  const stmt = db.prepare('INSERT INTO match_events (match_id, minute, type, side, player_id, assist_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const e of events) stmt.run(matchId, e.minute, e.type, e.side, e.playerId, e.assistId, e.detail);
}

/** Circle-method round robin. */
function roundRobin(teams: string[], rounds: number): [string, string][][] {
  const list = teams.length % 2 ? [...teams, ''] : [...teams];
  const n = list.length;
  const out: [string, string][][] = [];
  for (let r = 0; r < Math.min(rounds, n - 1); r++) {
    const pairs: [string, string][] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i]!;
      const b = list[n - 1 - i]!;
      if (a && b) pairs.push(r % 2 ? [b, a] : [a, b]);
    }
    out.push(pairs);
    list.splice(1, 0, list.pop()!);
  }
  return out;
}

const DAY = 86_400_000;

/** Generates a past season (once) so the Sports Centre has history from day one. */
export function ensureHistory(db: DB, now: number, rng: Rng): void {
  if (one(db, "SELECT value FROM settings WHERE key = 'world.history'")) return;
  tx(db, () => {
    all(db, "SELECT c.*, s.slug AS sport_slug FROM competitions c JOIN sports s ON s.id = c.sport_id WHERE COALESCE(c.external_key, '') NOT LIKE 'local!_%' ESCAPE '!' ORDER BY c.id").forEach((c, ci) => {
      const sport = sportBySlug(c.sport_slug);
      if (!sport) return;
      const rounds = roundRobin(JSON.parse(c.teams), 8);
      rounds.forEach((pairs, r) => {
        // Leagues play every third day, staggered so every day has results.
        const day = now - (rounds.length - r) * 3 * DAY + (ci % 3) * DAY;
        for (const [home, away] of pairs) {
          const start = Math.floor((day + (12 + rng() * 9) * 3600_000) / 900_000) * 900_000;
          const strength = matchStrength(db, c.sport_id, home, away, rng);
          const state: SimState = { homeScore: 0, awayScore: 0, stats: sport.slug === 'soccer' ? emptyStats() : null };
          const squads = squadsFor(db, c.sport_id, home, away);
          const events: SimEvent[] = [];
          for (let t = 0; t < sport.duration; t += 15) events.push(...advance(sport, strength, state, t, Math.min(sport.duration, t + 15), rng, squads));
          breakTie(sport, state, rng);
          events.push(fullTimeEvent(sport));
          const { id } = run(
            db,
            `INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, clock, home_score, away_score, strength, finished_at, stats)
             VALUES (?, ?, ?, ?, ?, 'finished', ?, ?, ?, ?, ?, ?)`,
            c.sport_id, c.id, home, away, start, sport.duration, state.homeScore, state.awayScore, strength, start + 2 * 3600_000,
            state.stats ? JSON.stringify(state.stats) : null,
          );
          insertEvents(db, id, events);
        }
      });
    });
    run(db, "INSERT INTO settings (key, value) VALUES ('world.history', '1')");
  });
}

export function ensureWorld(db: DB, now: number, rng: Rng): void {
  ensureTeams(db);
  ensureHistory(db, now, rng);
}
