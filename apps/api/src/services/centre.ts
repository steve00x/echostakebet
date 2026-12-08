// Sports Centre: standings, form, head-to-head, match centre, team & player
// profiles, leaderboards and team comparison - all derived from match history.
import { all, one, type DB, type Row } from '../db.ts';
import { notFound, badRequest } from '../lib/errors.ts';
import { sportBySlug } from '../lib/model.ts';
import { MATCH_SELECT, withMainMarkets } from './catalog.ts';
import type { MatchStats } from './sim.ts';

type Result = 'W' | 'D' | 'L';

const FINISHED = "m.status = 'finished' AND m.voided = 0";
const threeWay = (sportSlug: string) => sportBySlug(sportSlug)?.model === 'poisson';

function resultFor(team: string, m: Row): Result {
  const mine = m.home === team ? m.home_score : m.away_score;
  const theirs = m.home === team ? m.away_score : m.home_score;
  return mine > theirs ? 'W' : mine < theirs ? 'L' : 'D';
}

export function teamBySlug(db: DB, slug: string): Row {
  const t = one(
    db,
    `SELECT t.*, s.slug AS sport_slug, s.name AS sport_name, c.slug AS comp_slug, c.name AS comp_name, cat.name AS category
     FROM teams t JOIN sports s ON s.id = t.sport_id JOIN competitions c ON c.id = t.competition_id JOIN categories cat ON cat.id = c.category_id
     WHERE t.slug = ?`,
    slug,
  );
  if (!t) throw notFound('Team not found');
  return t;
}

const teamSlugMap = (db: DB, sportId: number) =>
  new Map(all(db, 'SELECT name, slug FROM teams WHERE sport_id = ?', sportId).map((t) => [t.name as string, t.slug as string]));

/** Last n results for a team, newest first. */
export function form(db: DB, sportId: number, team: string, n = 5) {
  return all(
    db,
    `SELECT m.id, m.home, m.away, m.home_score, m.away_score, m.start_time FROM matches m
     WHERE m.sport_id = ? AND (m.home = ? OR m.away = ?) AND ${FINISHED} ORDER BY m.start_time DESC LIMIT ?`,
    sportId, team, team, n,
  ).map((m) => ({
    matchId: m.id, result: resultFor(team, m), opponent: m.home === team ? m.away : m.home, home: m.home === team,
    score: `${m.home_score}-${m.away_score}`, date: m.start_time,
  }));
}

export interface StandingRow {
  pos: number; team: string; slug: string | null; played: number; won: number; drawn: number; lost: number;
  gf: number; ga: number; gd: number; pts: number; form: Result[];
}

/** When the typed-in starting table is from (admin-run leagues), or null. */
export const tableBaseAsOf = (db: DB, competitionId: number) =>
  (one(db, 'SELECT as_of FROM league_table_base_meta WHERE competition_id = ?', competitionId)?.as_of as number | undefined) ?? null;

export function standings(db: DB, competitionId: number): StandingRow[] {
  const c = one(db, 'SELECT c.*, s.slug AS sport_slug FROM competitions c JOIN sports s ON s.id = c.sport_id WHERE c.id = ?', competitionId);
  if (!c) throw notFound('Competition not found');
  const three = threeWay(c.sport_slug);
  const slugs = teamSlugMap(db, c.sport_id);
  const table = new Map<string, StandingRow>();
  const row = (team: string) => {
    let r = table.get(team);
    if (!r) {
      r = { pos: 0, team, slug: slugs.get(team) ?? null, played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, gd: 0, pts: 0, form: [] };
      table.set(team, r);
    }
    return r;
  };
  for (const t of JSON.parse(c.teams) as string[]) row(t);
  // Admin-run leagues can start from the real table on a date; only later results are added.
  const base = tableBaseAsOf(db, competitionId);
  if (base != null) {
    for (const b of all(db, 'SELECT * FROM league_table_base WHERE competition_id = ?', competitionId)) {
      const r = row(b.team as string);
      r.won += Number(b.won);
      r.drawn += Number(b.drawn);
      r.lost += Number(b.lost);
      r.played += Number(b.won) + Number(b.drawn) + Number(b.lost);
      r.gf += Number(b.gf);
      r.ga += Number(b.ga);
    }
  }
  const matches = all(db, `SELECT * FROM matches m WHERE m.competition_id = ? AND ${FINISHED} AND m.start_time > ? ORDER BY m.start_time DESC`, competitionId, base ?? -1);
  for (const m of matches) {
    for (const [team, gf, ga] of [[m.home, m.home_score, m.away_score], [m.away, m.away_score, m.home_score]] as [string, number, number][]) {
      const r = row(team);
      r.played++;
      r.gf += gf;
      r.ga += ga;
      const res: Result = gf > ga ? 'W' : gf < ga ? 'L' : 'D';
      if (res === 'W') r.won++;
      else if (res === 'L') r.lost++;
      else r.drawn++;
      if (r.form.length < 5) r.form.push(res);
    }
  }
  const rows = [...table.values()];
  for (const r of rows) {
    r.gd = r.gf - r.ga;
    r.pts = three ? r.won * 3 + r.drawn : r.won * 2;
  }
  rows.sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || a.team.localeCompare(b.team));
  rows.forEach((r, i) => (r.pos = i + 1));
  return rows;
}

const parseStats = (s: string | null): MatchStats | null => (s ? (JSON.parse(s) as MatchStats) : null);

/** Season aggregates for a team across all competitions. */
export function teamSeason(db: DB, sportId: number, team: string) {
  const matches = all(db, `SELECT * FROM matches m WHERE m.sport_id = ? AND (m.home = ? OR m.away = ?) AND ${FINISHED}`, sportId, team, team);
  return seasonFrom(team, matches);
}

/** Season aggregates for many teams from a single scan of finished matches. */
export function teamSeasons(db: DB, sportId: number) {
  const byTeam = new Map<string, Row[]>();
  for (const m of all(db, `SELECT * FROM matches m WHERE m.sport_id = ? AND ${FINISHED}`, sportId)) {
    for (const t of [m.home, m.away] as string[]) {
      const list = byTeam.get(t) ?? [];
      list.push(m);
      byTeam.set(t, list);
    }
  }
  return (team: string) => seasonFrom(team, byTeam.get(team) ?? []);
}

function seasonFrom(team: string, matches: Row[]) {
  let won = 0, drawn = 0, lost = 0, gf = 0, ga = 0, cleanSheets = 0;
  let statN = 0, poss = 0, shots = 0, onTarget = 0, corners = 0, fouls = 0, yellow = 0, red = 0;
  for (const m of matches) {
    const home = m.home === team;
    const f = home ? m.home_score : m.away_score;
    const a = home ? m.away_score : m.home_score;
    gf += f;
    ga += a;
    if (a === 0) cleanSheets++;
    if (f > a) won++;
    else if (f < a) lost++;
    else drawn++;
    const s = parseStats(m.stats);
    if (s) {
      const i = home ? 0 : 1;
      statN++;
      poss += home ? s.possession : 100 - s.possession;
      shots += s.shots[i];
      onTarget += s.onTarget[i];
      corners += s.corners[i];
      fouls += s.fouls[i];
      yellow += s.yellow[i];
      red += s.red[i];
    }
  }
  const played = matches.length;
  const avg = (v: number, n: number) => (n ? Math.round((v / n) * 10) / 10 : 0);
  return {
    played, won, drawn, lost, gf, ga, cleanSheets,
    winPct: played ? won / played : 0,
    goalsFor: avg(gf, played),
    goalsAgainst: avg(ga, played),
    football: statN
      ? { possession: avg(poss, statN), shots: avg(shots, statN), onTarget: avg(onTarget, statN), corners: avg(corners, statN), fouls: avg(fouls, statN), yellow, red }
      : null,
  };
}

export function headToHead(db: DB, sportId: number, a: string, b: string, limit = 6) {
  const meetings = all(
    db,
    `SELECT m.id, m.home, m.away, m.home_score, m.away_score, m.start_time, c.name AS competition FROM matches m
     JOIN competitions c ON c.id = m.competition_id
     WHERE m.sport_id = ? AND ((m.home = ? AND m.away = ?) OR (m.home = ? AND m.away = ?)) AND ${FINISHED}
     ORDER BY m.start_time DESC LIMIT ?`,
    sportId, a, b, b, a, limit,
  );
  const summary = { aWins: 0, draws: 0, bWins: 0, aGoals: 0, bGoals: 0 };
  for (const m of meetings) {
    const r = resultFor(a, m);
    if (r === 'W') summary.aWins++;
    else if (r === 'L') summary.bWins++;
    else summary.draws++;
    summary.aGoals += m.home === a ? m.home_score : m.away_score;
    summary.bGoals += m.home === a ? m.away_score : m.home_score;
  }
  return {
    summary,
    meetings: meetings.map((m) => ({ matchId: m.id, home: m.home, away: m.away, homeScore: m.home_score, awayScore: m.away_score, date: m.start_time, competition: m.competition })),
  };
}

function lineup(db: DB, sportId: number, team: string) {
  const players = all(db, 'SELECT p.id, p.name, p.position, p.number, p.squad_index FROM players p JOIN teams t ON t.id = p.team_id WHERE t.sport_id = ? AND t.name = ? ORDER BY p.squad_index', sportId, team);
  const toDto = (p: Row) => ({ id: p.id, name: p.name, position: p.position, number: p.number });
  return players.length ? { formation: '4-4-2', starters: players.filter((p) => p.squad_index < 11).map(toDto), subs: players.filter((p) => p.squad_index >= 11).map(toDto) } : null;
}

export function matchEvents(db: DB, matchId: number) {
  return all(
    db,
    `SELECT e.*, p.name AS player, a.name AS assist FROM match_events e
     LEFT JOIN players p ON p.id = e.player_id LEFT JOIN players a ON a.id = e.assist_id
     WHERE e.match_id = ? ORDER BY e.minute, e.id`,
    matchId,
  ).map((e) => ({ id: e.id, minute: e.minute, type: e.type, side: e.side, player: e.player, playerId: e.player_id, assist: e.assist, detail: e.detail }));
}

/** Everything the match page needs beyond markets. */
export function matchCentre(db: DB, matchId: number) {
  const m = one(db, 'SELECT m.*, s.slug AS sport_slug, c.id AS comp_id FROM matches m JOIN sports s ON s.id = m.sport_id JOIN competitions c ON c.id = m.competition_id WHERE m.id = ?', matchId);
  if (!m) throw notFound('Match not found');
  const table = standings(db, m.comp_id);
  const teamRef = (name: string) => {
    const t = one(db, 'SELECT id, slug FROM teams WHERE sport_id = ? AND name = ?', m.sport_id, name);
    return t ? { id: t.id as number, slug: t.slug as string } : null;
  };
  return {
    teams: { home: teamRef(m.home), away: teamRef(m.away) },
    competitionId: m.comp_id as number,
    events: matchEvents(db, matchId),
    stats: parseStats(m.stats),
    h2h: headToHead(db, m.sport_id, m.home, m.away),
    form: { home: form(db, m.sport_id, m.home), away: form(db, m.sport_id, m.away) },
    season: { home: teamSeason(db, m.sport_id, m.home), away: teamSeason(db, m.sport_id, m.away) },
    table,
    lineups: m.sport_slug === 'soccer' ? { home: lineup(db, m.sport_id, m.home), away: lineup(db, m.sport_id, m.away) } : null,
    // Real fixtures come from an odds feed without match events.
    timelineSupported: threeWay(m.sport_slug) && m.source === 'sim',
  };
}

/** Player totals in one grouped pass over events (no per-player subqueries). */
function playerTotals(db: DB, where: string, ...params: (string | number)[]) {
  return all(
    db,
    `SELECT p.id, p.name, p.position, p.number, t.name AS team, t.slug AS team_slug,
       COALESCE(ev.goals, 0) AS goals, COALESCE(asg.assists, 0) AS assists,
       COALESCE(ev.yellow, 0) AS yellow, COALESCE(ev.red, 0) AS red, COALESCE(tp.played, 0) AS team_played
     FROM players p JOIN teams t ON t.id = p.team_id
     LEFT JOIN (
       SELECT e.player_id, SUM(e.type = 'goal') AS goals, SUM(e.type = 'yellow') AS yellow, SUM(e.type = 'red') AS red
       FROM match_events e JOIN matches m ON m.id = e.match_id
       WHERE e.player_id IS NOT NULL AND m.voided = 0 GROUP BY e.player_id
     ) ev ON ev.player_id = p.id
     LEFT JOIN (
       SELECT e.assist_id, COUNT(*) AS assists FROM match_events e JOIN matches m ON m.id = e.match_id
       WHERE e.assist_id IS NOT NULL AND e.type = 'goal' AND m.voided = 0 GROUP BY e.assist_id
     ) asg ON asg.assist_id = p.id
     LEFT JOIN (
       SELECT sport_id, name, COUNT(*) AS played FROM (
         SELECT sport_id, home AS name FROM matches WHERE status = 'finished' AND voided = 0
         UNION ALL SELECT sport_id, away FROM matches WHERE status = 'finished' AND voided = 0
       ) GROUP BY sport_id, name
     ) tp ON tp.sport_id = t.sport_id AND tp.name = t.name
     ${where}`,
    ...params,
  ).map((p) => ({
    id: p.id, name: p.name, position: p.position, number: p.number, team: p.team, teamSlug: p.team_slug,
    goals: p.goals, assists: p.assists, yellow: p.yellow, red: p.red,
    // Team matches played; callers scale this down for squad (non-starting) players.
    apps: p.team_played as number,
  }));
}

export function teamProfile(db: DB, slug: string, now = Date.now()) {
  const t = teamBySlug(db, slug);
  const table = standings(db, t.competition_id);
  const position = table.find((r) => r.team === t.name)?.pos ?? null;
  const upcoming = withMainMarkets(
    db,
    all(db, `${MATCH_SELECT} WHERE m.sport_id = ? AND (m.home = ? OR m.away = ?) AND m.status IN ('upcoming','live') ORDER BY m.start_time LIMIT 5`, t.sport_id, t.name, t.name),
    now,
  );
  const recent = withMainMarkets(
    db,
    all(db, `${MATCH_SELECT} WHERE m.sport_id = ? AND (m.home = ? OR m.away = ?) AND m.status = 'finished' AND m.voided = 0 ORDER BY m.start_time DESC LIMIT 6`, t.sport_id, t.name, t.name),
    now,
  );
  const squadIdx = new Map(all(db, 'SELECT id, squad_index FROM players WHERE team_id = ?', t.id).map((p) => [p.id as number, p.squad_index as number]));
  const squad = playerTotals(db, 'WHERE p.team_id = ? ORDER BY p.squad_index', t.id).map((p) => ({
    ...p,
    apps: (squadIdx.get(p.id) ?? 99) < 11 ? p.apps : Math.round(p.apps * 0.35),
  }));
  return {
    team: { id: t.id, name: t.name, slug: t.slug, sport: t.sport_slug, sportName: t.sport_name, competition: { slug: t.comp_slug, name: t.comp_name, category: t.category } },
    position,
    tableSize: table.length,
    season: teamSeason(db, t.sport_id, t.name),
    form: form(db, t.sport_id, t.name, 5),
    upcoming,
    recent,
    squad,
  };
}

export function playerProfile(db: DB, id: number) {
  const base = playerTotals(db, 'WHERE p.id = ?', id)[0];
  if (!base) throw notFound('Player not found');
  const p = one(db, 'SELECT squad_index FROM players WHERE id = ?', id)!;
  const events = all(
    db,
    `SELECT e.minute, e.type, e.player_id, e.assist_id, m.id AS match_id, m.home, m.away, m.home_score, m.away_score, m.start_time
     FROM match_events e JOIN matches m ON m.id = e.match_id
     WHERE (e.player_id = ? OR e.assist_id = ?) AND e.type IN ('goal','yellow','red') AND m.voided = 0
     ORDER BY m.start_time DESC, e.minute LIMIT 30`,
    id, id,
  ).map((e) => ({
    matchId: e.match_id, minute: e.minute, type: e.type === 'goal' && e.assist_id === id && e.player_id !== id ? 'assist' : e.type,
    home: e.home, away: e.away, homeScore: e.home_score, awayScore: e.away_score, date: e.start_time,
  }));
  return { player: { ...base, apps: p.squad_index < 11 ? base.apps : Math.round(base.apps * 0.35), starter: p.squad_index < 11 }, events };
}

/** Football leaderboards (players and teams), optionally for one competition. */
export function leaders(db: DB, competitionSlug?: string) {
  const comp = competitionSlug ? one(db, 'SELECT id, sport_id FROM competitions WHERE slug = ?', competitionSlug) : null;
  if (competitionSlug && !comp) throw notFound('Competition not found');
  const soccer = one(db, "SELECT id FROM sports WHERE slug = 'soccer'");
  if (!soccer) return { scorers: [], assists: [], discipline: [], teams: [] };
  const players = comp
    ? playerTotals(db, 'WHERE t.competition_id = ?', comp.id)
    : playerTotals(db, 'WHERE t.sport_id = ?', soccer.id);
  const top = (key: 'goals' | 'assists', n = 10) => [...players].filter((p) => p[key] > 0).sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name)).slice(0, n);
  const season = teamSeasons(db, soccer.id);
  const teams = all(db, comp ? 'SELECT name, slug FROM teams WHERE competition_id = ?' : 'SELECT name, slug FROM teams WHERE sport_id = ?', comp ? comp.id : soccer.id)
    .map((t) => ({ name: t.name as string, slug: t.slug as string, ...season(t.name) }))
    .filter((t) => t.played > 0);
  return {
    scorers: top('goals'),
    assists: top('assists'),
    discipline: [...players].filter((p) => p.yellow + p.red > 0).sort((a, b) => b.red * 3 + b.yellow - (a.red * 3 + a.yellow)).slice(0, 10),
    teams: teams.map((t) => ({
      name: t.name, slug: t.slug, played: t.played, goalsFor: t.goalsFor, goalsAgainst: t.goalsAgainst, cleanSheets: t.cleanSheets,
      winPct: t.winPct, possession: t.football?.possession ?? null, shots: t.football?.shots ?? null, onTarget: t.football?.onTarget ?? null,
    })),
  };
}

export function compareTeams(db: DB, aSlug: string, bSlug: string) {
  const a = teamBySlug(db, aSlug);
  const b = teamBySlug(db, bSlug);
  if (a.sport_id !== b.sport_id) throw badRequest('DIFFERENT_SPORTS', 'Pick two teams from the same sport');
  const side = (t: Row) => ({
    team: { name: t.name, slug: t.slug, competition: t.comp_name, sport: t.sport_slug },
    season: teamSeason(db, t.sport_id, t.name),
    form: form(db, t.sport_id, t.name, 5),
  });
  return { a: side(a), b: side(b), h2h: headToHead(db, a.sport_id, a.name, b.name, 10) };
}

export function competitionCentre(db: DB, slug: string, now = Date.now()) {
  const c = one(
    db,
    `SELECT c.*, s.slug AS sport_slug, s.name AS sport_name, cat.name AS category FROM competitions c
     JOIN sports s ON s.id = c.sport_id JOIN categories cat ON cat.id = c.category_id WHERE c.slug = ?`,
    slug,
  );
  if (!c) throw notFound('Competition not found');
  const finished = all(db, `SELECT * FROM matches m WHERE m.competition_id = ? AND ${FINISHED}`, c.id);
  const n = finished.length || 1;
  const goals = finished.reduce((s, m) => s + m.home_score + m.away_score, 0);
  const summary = {
    matches: finished.length,
    avgGoals: Math.round((goals / n) * 100) / 100,
    homeWinPct: finished.filter((m) => m.home_score > m.away_score).length / n,
    drawPct: finished.filter((m) => m.home_score === m.away_score).length / n,
    awayWinPct: finished.filter((m) => m.home_score < m.away_score).length / n,
    bttsPct: finished.filter((m) => m.home_score > 0 && m.away_score > 0).length / n,
    overPct: finished.filter((m) => m.home_score + m.away_score > (sportBySlug(c.sport_slug)?.totalLine ?? 2.5)).length / n,
    overLine: sportBySlug(c.sport_slug)?.totalLine ?? null,
  };
  const results = withMainMarkets(db, all(db, `${MATCH_SELECT} WHERE m.competition_id = ? AND m.status = 'finished' ORDER BY m.start_time DESC LIMIT 12`, c.id), now);
  const fixtures = withMainMarkets(db, all(db, `${MATCH_SELECT} WHERE m.competition_id = ? AND m.status IN ('upcoming','live') ORDER BY m.start_time LIMIT 12`, c.id), now);
  return {
    competition: {
      id: c.id, slug: c.slug, name: c.name, category: c.category, sport: c.sport_slug, sportName: c.sport_name, threeWay: threeWay(c.sport_slug),
      // Real leagues: the table is built from results EchoStake has recorded, not the official standings.
      real: !!c.external_key,
      tableAsOf: tableBaseAsOf(db, c.id),
      recordedSince: c.external_key ?((one(db, `SELECT MIN(start_time) AS t FROM matches m WHERE m.competition_id = ? AND ${FINISHED}`, c.id)?.t as number | null) ?? null) : null,
    },
    table: standings(db, c.id),
    summary,
    results,
    fixtures,
    scorers: c.sport_slug === 'soccer' ? leaders(db, c.slug).scorers.slice(0, 5) : [],
  };
}

const EAT = 3 * 3600_000;

/** All fixtures (any status) for a calendar day in East Africa Time. */
export function dayFixtures(db: DB, isoDay: string, sport: string | undefined, now = Date.now()) {
  const start = Date.parse(`${isoDay}T00:00:00Z`) - EAT;
  if (Number.isNaN(start)) throw badRequest('BAD_DATE', 'Invalid date');
  const params: (string | number)[] = [start, start + 86_400_000];
  let where = 'm.start_time >= ? AND m.start_time < ? AND s.active = 1 AND c.active = 1';
  if (sport) {
    where += ' AND s.slug = ?';
    params.push(sport);
  }
  return withMainMarkets(db, all(db, `${MATCH_SELECT} WHERE ${where} ORDER BY c.featured DESC, c.name, m.start_time LIMIT 300`, ...params), now);
}

export function listTeams(db: DB, sport?: string) {
  return all(
    db,
    `SELECT t.slug, t.name, s.slug AS sport, c.name AS competition FROM teams t JOIN sports s ON s.id = t.sport_id
     JOIN competitions c ON c.id = t.competition_id ${sport ? 'WHERE s.slug = ?' : ''} ORDER BY s.sort, t.name`,
    ...(sport ? [sport] : []),
  ).map((t) => ({ slug: t.slug, name: t.name, sport: t.sport, competition: t.competition }));
}
