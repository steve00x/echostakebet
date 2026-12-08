import { all, one, placeholders, run, type DB, type Row } from '../db.ts';
import { marketTemplates, priceOdds, probabilities, sportBySlug, type SportDef } from '../lib/model.ts';
import type { MarketDTO, MatchDetailDTO, MatchDTO, OddsUpdate, OutcomeDTO } from '../../../../packages/shared/types.ts';
import { notFound } from '../lib/errors.ts';

const sportCache = new Map<number, SportDef>();

export function sportDefById(db: DB, sportId: number): SportDef {
  let def = sportCache.get(sportId);
  if (!def) {
    const row = one(db, 'SELECT slug FROM sports WHERE id = ?', sportId);
    def = row ? sportBySlug(row.slug as string) : undefined;
    if (!def) throw new Error(`Unknown sport ${sportId}`);
    sportCache.set(sportId, def);
  }
  return def;
}

export function createMatch(
  db: DB,
  comp: { id: number; sport_id: number },
  home: string,
  away: string,
  startTime: number,
  strength: number,
): number {
  const sport = sportDefById(db, comp.sport_id);
  const { id: matchId } = run(
    db,
    'INSERT INTO matches (sport_id, competition_id, home, away, start_time, strength) VALUES (?, ?, ?, ?, ?, ?)',
    comp.sport_id, comp.id, home, away, startTime, strength,
  );
  const templates = marketTemplates(sport);
  const lines = Object.fromEntries(templates.map((t) => [t.code, t.line]));
  const probs = probabilities(sport, { strength, homeScore: 0, awayScore: 0, clock: 0 }, lines);
  templates.forEach((t, i) => {
    const { id: marketId } = run(db, 'INSERT INTO markets (match_id, code, name, line, sort) VALUES (?, ?, ?, ?, ?)', matchId, t.code, t.name, t.line, i);
    for (const o of t.outcomes) {
      const odds = priceOdds(probs[`${t.code}:${o.code}`] ?? 0);
      run(
        db,
        'INSERT INTO outcomes (market_id, match_id, code, label, odds, status) VALUES (?, ?, ?, ?, ?, ?)',
        marketId, matchId, o.code, o.label, odds ?? 1.01, odds ? 'active' : 'suspended',
      );
    }
  });
  return matchId;
}

/** Recomputes prices for a match; returns outcomes whose odds or status changed. */
export function repriceMatch(db: DB, match: Row, now: number): OddsUpdate[] {
  const sport = sportDefById(db, match.sport_id);
  const markets = all(db, 'SELECT id, code, line FROM markets WHERE match_id = ?', match.id);
  const lines = Object.fromEntries(markets.map((m) => [m.code, m.line]));
  const probs = probabilities(
    sport,
    { strength: match.strength, homeScore: match.home_score, awayScore: match.away_score, clock: match.clock },
    lines,
  );
  const suspendedNow = match.suspended_until > now;
  const codeByMarket = new Map(markets.map((m) => [m.id as number, m.code as string]));
  const outcomes = all(db, "SELECT id, market_id, code, odds, status FROM outcomes WHERE match_id = ? AND status IN ('active','suspended')", match.id);
  const changes: OddsUpdate[] = [];
  const update = db.prepare('UPDATE outcomes SET odds = ?, status = ? WHERE id = ?');
  for (const o of outcomes) {
    const price = priceOdds(probs[`${codeByMarket.get(o.market_id)}:${o.code}`] ?? 0);
    const status = !price || suspendedNow ? 'suspended' : 'active';
    const odds = price ?? o.odds;
    if (odds !== o.odds || status !== o.status) {
      update.run(odds, status, o.id);
      changes.push({ id: o.id, odds, status });
    }
  }
  return changes;
}

export const MATCH_SELECT = `
  SELECT m.*, s.slug AS sport_slug, s.name AS sport_name, c.slug AS comp_slug, c.name AS comp_name, cat.name AS category,
    (SELECT COUNT(*) FROM markets mk WHERE mk.match_id = m.id) AS market_count,
    (SELECT COUNT(*) FROM outcomes o WHERE o.match_id = m.id AND o.status = 'active') AS selection_count,
    (SELECT t.slug FROM teams t WHERE t.sport_id = m.sport_id AND t.name = m.home) AS home_slug,
    (SELECT t.slug FROM teams t WHERE t.sport_id = m.sport_id AND t.name = m.away) AS away_slug
  FROM matches m
  JOIN sports s ON s.id = m.sport_id
  JOIN competitions c ON c.id = m.competition_id
  JOIN categories cat ON cat.id = c.category_id`;

function outcomeDTO(o: Row): OutcomeDTO {
  return { id: o.id, code: o.code, label: o.label, odds: o.odds, status: o.status };
}

function marketsFor(db: DB, matchIds: number[], mainOnly: boolean): Map<number, MarketDTO[]> {
  const out = new Map<number, MarketDTO[]>();
  if (!matchIds.length) return out;
  const markets = all(
    db,
    `SELECT * FROM markets WHERE match_id IN (${placeholders(matchIds.length)}) ${mainOnly ? "AND code IN ('1X2','WIN')" : ''} ORDER BY sort`,
    ...matchIds,
  );
  const marketIds = markets.map((m) => m.id as number);
  const outcomes = marketIds.length
    ? all(db, `SELECT * FROM outcomes WHERE market_id IN (${placeholders(marketIds.length)}) ORDER BY id`, ...marketIds)
    : [];
  const byMarket = new Map<number, OutcomeDTO[]>();
  for (const o of outcomes) {
    const list = byMarket.get(o.market_id) ?? [];
    list.push(outcomeDTO(o));
    byMarket.set(o.market_id, list);
  }
  for (const m of markets) {
    const list = out.get(m.match_id) ?? [];
    list.push({ id: m.id, code: m.code, name: m.name, line: m.line, outcomes: byMarket.get(m.id) ?? [] });
    out.set(m.match_id, list);
  }
  return out;
}

function toDTO(r: Row, now: number, main: MarketDTO | null): MatchDTO {
  const sport = sportBySlug(r.sport_slug)!;
  return {
    id: r.id,
    sport: r.sport_slug,
    sportName: r.sport_name,
    competition: { slug: r.comp_slug, name: r.comp_name, category: r.category },
    home: r.home,
    away: r.away,
    homeSlug: r.home_slug ?? null,
    awaySlug: r.away_slug ?? null,
    startTime: r.start_time,
    status: r.status,
    minute: Math.floor(r.clock),
    duration: sport.duration,
    homeScore: r.home_score,
    awayScore: r.away_score,
    suspended: r.suspended_until > now,
    voided: !!r.voided,
    real: r.source !== 'sim',
    /** No live score (admin-run league): the score shows only once the result is confirmed. */
    noLiveScore: r.source === 'local',
    hasStream: !!r.stream_url,
    marketCount: r.market_count,
    /** Open selections on all markets (what "+N more" counts). */
    selectionCount: Number(r.selection_count ?? 0),
    mainMarket: main,
  };
}

export function withMainMarkets(db: DB, rows: Row[], now: number): MatchDTO[] {
  const markets = marketsFor(db, rows.map((r) => r.id), true);
  return rows.map((r) => toDTO(r, now, markets.get(r.id)?.[0] ?? null));
}

export type Tab = 'highlights' | 'today' | 'next24' | 'upcoming' | 'live' | 'results';

/**
 * Football leagues by how much our players follow them (Kenya): first = most popular.
 * Leagues not listed come after, featured ones first. Used for "Top football" and the league chips.
 */
export const POPULAR_LEAGUES = [
  'soccer_epl', 'local_ke_premier', 'soccer_uefa_champs_league', 'soccer_spain_la_liga', 'soccer_italy_serie_a', 'soccer_germany_bundesliga',
  'soccer_france_ligue_one', 'soccer_uefa_europa_league', 'soccer_fa_cup', 'soccer_spain_copa_del_rey', 'soccer_italy_coppa_italia',
  'soccer_england_efl_cup', 'soccer_uefa_europa_conference_league', 'soccer_efl_champ', 'soccer_saudi_arabia_pro_league',
  'soccer_netherlands_eredivisie', 'soccer_portugal_primeira_liga', 'soccer_turkey_super_league', 'soccer_spl', 'soccer_usa_mls',
  'soccer_italy_serie_b', 'soccer_spain_segunda_division', 'soccer_germany_bundesliga2', 'soccer_france_ligue_two',
  'soccer_belgium_first_div', 'soccer_greece_super_league', 'soccer_england_league1', 'soccer_england_league2',
];
/** SQL rank of a competition row aliased `c` (lower = more popular). */
const RANK_SQL = `CASE c.external_key ${POPULAR_LEAGUES.map((k, i) => `WHEN '${k}' THEN ${i}`).join(' ')} ELSE CASE WHEN c.featured = 1 THEN 100 ELSE 200 END END`;
export const leagueRank = (key: string | null | undefined, featured: boolean) => {
  const i = key ? POPULAR_LEAGUES.indexOf(key) : -1;
  return i >= 0 ? i : featured ? 100 : 200;
};

const NAIROBI_OFFSET_MS = 3 * 3600 * 1000;
/** Unfinished this long after kick-off: waiting for a result, so kept out of match lists. */
export const AWAITING_RESULT_MS = 4 * 3600 * 1000;
const NOT_STALE = 'm.start_time >= ?';

export function listMatches(
  db: DB,
  q: { sport?: string; competition?: string; tab: Tab; page: number; limit: number; sort?: 'time' | 'popular' },
  now: number,
): { matches: MatchDTO[]; total: number } {
  const where: string[] = ['s.active = 1', 'c.active = 1'];
  const params: (string | number)[] = [];
  if (q.sport) { where.push('s.slug = ?'); params.push(q.sport); }
  if (q.competition) { where.push('c.slug = ?'); params.push(q.competition); }
  let order = 'm.start_time ASC, m.id ASC';
  if (q.tab !== 'results') { where.push(NOT_STALE); params.push(now - AWAITING_RESULT_MS); }
  switch (q.tab) {
    case 'live':
      where.push("m.status = 'live'");
      break;
    case 'results':
      where.push("m.status = 'finished'");
      order = 'm.finished_at DESC, m.id DESC';
      break;
    case 'today': {
      const localMidnight = Math.floor((now + NAIROBI_OFFSET_MS) / 86_400_000) * 86_400_000 - NAIROBI_OFFSET_MS;
      where.push("m.status = 'upcoming' AND m.start_time < ?");
      params.push(localMidnight + 86_400_000);
      break;
    }
    case 'next24':
      // Live now and starting within a day: "Top football" on the home page.
      where.push("(m.status = 'live' OR (m.status = 'upcoming' AND m.start_time < ?))");
      params.push(now + 86_400_000);
      order = "CASE m.status WHEN 'live' THEN 0 ELSE 1 END, m.start_time ASC, m.id ASC";
      break;
    case 'highlights':
      where.push("m.status IN ('upcoming','live')");
      if (!q.competition) where.push('c.featured = 1');
      order = "CASE m.status WHEN 'live' THEN 0 ELSE 1 END, m.start_time ASC, m.id ASC";
      break;
    default:
      where.push("m.status = 'upcoming'");
  }
  // Popular first: live games, then the biggest leagues, then kick-off time.
  if (q.sort === 'popular') order = `CASE m.status WHEN 'live' THEN 0 ELSE 1 END, ${RANK_SQL}, m.start_time ASC, m.id ASC`;
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const total = Number(
    one(db, `SELECT COUNT(*) AS n FROM matches m JOIN sports s ON s.id = m.sport_id JOIN competitions c ON c.id = m.competition_id ${whereSql}`, ...params)?.n ?? 0,
  );
  const rows = all(db, `${MATCH_SELECT} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, q.limit, (q.page - 1) * q.limit);
  return { matches: withMainMarkets(db, rows, now), total };
}

export function getMatch(db: DB, id: number, now: number): MatchDetailDTO {
  const r = one(db, `${MATCH_SELECT} WHERE m.id = ?`, id);
  if (!r) throw notFound('Match not found');
  const markets = marketsFor(db, [id], false).get(id) ?? [];
  return { ...toDTO(r, now, markets.find((m) => m.code === '1X2' || m.code === 'WIN') ?? null), markets };
}

export function searchMatches(db: DB, term: string, now: number): MatchDTO[] {
  const like = `%${term.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
  const rows = all(
    db,
    `${MATCH_SELECT} WHERE m.status IN ('upcoming','live') AND ${NOT_STALE} AND s.active = 1 AND c.active = 1
       AND (m.home LIKE ? ESCAPE '\\' OR m.away LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')
     ORDER BY m.start_time LIMIT 40`,
    now - AWAITING_RESULT_MS, like, like, like,
  );
  return withMainMarkets(db, rows, now);
}

/** Search across teams, competitions and players (for the global search). */
export function searchEntities(db: DB, term: string) {
  const like = `%${term.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
  return {
    teams: all(
      db,
      `SELECT t.slug, t.name, s.slug AS sport, s.name AS sport_name, c.name AS competition FROM teams t
       JOIN sports s ON s.id = t.sport_id JOIN competitions c ON c.id = t.competition_id
       WHERE t.name LIKE ? ESCAPE '\\' AND s.active = 1 ORDER BY t.name LIMIT 10`,
      like,
    ).map((t) => ({ slug: t.slug, name: t.name, sport: t.sport, sportName: t.sport_name, competition: t.competition })),
    competitions: all(
      db,
      `SELECT c.slug, c.name, s.slug AS sport, cat.name AS category FROM competitions c JOIN sports s ON s.id = c.sport_id
       JOIN categories cat ON cat.id = c.category_id WHERE c.name LIKE ? ESCAPE '\\' AND c.active = 1 AND s.active = 1 LIMIT 8`,
      like,
    ).map((c) => ({ slug: c.slug, name: c.name, sport: c.sport, category: c.category })),
    players: all(
      db,
      `SELECT p.id, p.name, p.position, p.number, t.name AS team, t.slug AS team_slug FROM players p JOIN teams t ON t.id = p.team_id
       WHERE p.name LIKE ? ESCAPE '\\' ORDER BY p.name LIMIT 10`,
      like,
    ).map((p) => ({ id: p.id, name: p.name, position: p.position, number: p.number, team: p.team, teamSlug: p.team_slug })),
  };
}

export function sportsTree(db: DB, now = Date.now()) {
  const since = now - AWAITING_RESULT_MS;
  const sports = all(
    db,
    `SELECT s.id, s.slug, s.name,
       (SELECT COUNT(*) FROM matches m WHERE m.sport_id = s.id AND m.status = 'live' AND m.start_time >= ?) AS live_count,
       (SELECT COUNT(*) FROM matches m WHERE m.sport_id = s.id AND m.status = 'upcoming' AND m.start_time >= ?) AS upcoming_count
     FROM sports s WHERE s.active = 1 ORDER BY s.sort`,
    since, since,
  );
  const comps = all(
    db,
    `SELECT c.sport_id, c.slug, c.name, c.featured, c.external_key, cat.name AS category,
       (SELECT COUNT(*) FROM matches m WHERE m.competition_id = c.id AND m.status IN ('upcoming','live') AND m.start_time >= ?) AS count
     FROM competitions c JOIN categories cat ON cat.id = c.category_id WHERE c.active = 1 ORDER BY cat.name, c.name`,
    since,
  );
  // Sports without any active competition (e.g. not covered by the real feed) are hidden.
  return sports.filter((s) => comps.some((c) => c.sport_id === s.id)).map((s) => {
    const mine = comps.filter((c) => c.sport_id === s.id);
    const categories = [...new Set(mine.map((c) => c.category as string))].map((name) => ({
      name,
      competitions: mine.filter((c) => c.category === name).map((c) => ({ slug: c.slug, name: c.name, count: c.count })),
    }));
    return {
      slug: s.slug,
      name: s.name,
      liveCount: s.live_count,
      upcomingCount: s.upcoming_count,
      topCompetitions: mine.filter((c) => c.featured).map((c) => ({ slug: c.slug, name: c.name, count: c.count })),
      /** Leagues with games, most popular first (home page chips). */
      popularCompetitions: mine
        .filter((c) => Number(c.count) > 0)
        .sort((a, b) => leagueRank(a.external_key, !!a.featured) - leagueRank(b.external_key, !!b.featured) || Number(b.count) - Number(a.count))
        .slice(0, 14)
        .map((c) => ({ slug: c.slug, name: c.name, count: c.count })),
      categories,
    };
  });
}
