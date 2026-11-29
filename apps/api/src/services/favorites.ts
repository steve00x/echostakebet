// Favourite teams and competitions, and the personalised feed built from them.
import { all, one, placeholders, run, type DB } from '../db.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { MATCH_SELECT, withMainMarkets } from './catalog.ts';

export type FavoriteKind = 'team' | 'competition';
const MAX_FAVORITES = 50;

export function listFavorites(db: DB, userId: number) {
  return {
    teams: all(
      db,
      `SELECT t.id, t.name, t.slug, s.slug AS sport, c.name AS competition FROM favorites f
       JOIN teams t ON t.id = f.ref_id JOIN sports s ON s.id = t.sport_id JOIN competitions c ON c.id = t.competition_id
       WHERE f.user_id = ? AND f.kind = 'team' ORDER BY f.created_at DESC`,
      userId,
    ).map((t) => ({ id: t.id, name: t.name, slug: t.slug, sport: t.sport, competition: t.competition })),
    competitions: all(
      db,
      `SELECT c.id, c.name, c.slug, s.slug AS sport, cat.name AS category FROM favorites f
       JOIN competitions c ON c.id = f.ref_id JOIN sports s ON s.id = c.sport_id JOIN categories cat ON cat.id = c.category_id
       WHERE f.user_id = ? AND f.kind = 'competition' ORDER BY f.created_at DESC`,
      userId,
    ).map((c) => ({ id: c.id, name: c.name, slug: c.slug, sport: c.sport, category: c.category })),
  };
}

export function addFavorite(db: DB, userId: number, kind: FavoriteKind, refId: number, now = Date.now()) {
  const exists = kind === 'team' ? one(db, 'SELECT 1 FROM teams WHERE id = ?', refId) : one(db, 'SELECT 1 FROM competitions WHERE id = ?', refId);
  if (!exists) throw notFound(`${kind === 'team' ? 'Team' : 'Competition'} not found`);
  const count = Number(one(db, 'SELECT COUNT(*) AS n FROM favorites WHERE user_id = ?', userId)!.n);
  if (count >= MAX_FAVORITES) throw badRequest('TOO_MANY_FAVORITES', `You can follow up to ${MAX_FAVORITES} teams and leagues`);
  run(db, 'INSERT OR IGNORE INTO favorites (user_id, kind, ref_id, created_at) VALUES (?, ?, ?, ?)', userId, kind, refId, now);
}

export function removeFavorite(db: DB, userId: number, kind: FavoriteKind, refId: number) {
  run(db, 'DELETE FROM favorites WHERE user_id = ? AND kind = ? AND ref_id = ?', userId, kind, refId);
}

/** Live, upcoming and recent matches for the user's favourite teams and leagues. */
export function feed(db: DB, userId: number, now = Date.now()) {
  const teams = all(db, "SELECT t.sport_id, t.name FROM favorites f JOIN teams t ON t.id = f.ref_id WHERE f.user_id = ? AND f.kind = 'team'", userId);
  const comps = all(db, "SELECT ref_id FROM favorites WHERE user_id = ? AND kind = 'competition'", userId).map((r) => r.ref_id as number);
  if (!teams.length && !comps.length) return { live: [], upcoming: [], results: [] };
  const conds: string[] = [];
  const params: (string | number)[] = [];
  for (const t of teams) {
    conds.push('(m.sport_id = ? AND (m.home = ? OR m.away = ?))');
    params.push(t.sport_id, t.name, t.name);
  }
  if (comps.length) {
    conds.push(`m.competition_id IN (${placeholders(comps.length)})`);
    params.push(...comps);
  }
  const mine = `(${conds.join(' OR ')})`;
  const q = (status: string, order: string, limit: number) =>
    withMainMarkets(db, all(db, `${MATCH_SELECT} WHERE ${mine} AND ${status} ORDER BY ${order} LIMIT ${limit}`, ...params), now);
  return {
    live: q("m.status = 'live'", 'm.start_time', 10),
    upcoming: q("m.status = 'upcoming'", 'm.start_time', 10),
    results: q("m.status = 'finished' AND m.voided = 0", 'm.start_time DESC', 6),
  };
}
