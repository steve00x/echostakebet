// Bet builder: several selections from the same match in one bet, priced as
// ONE event. Legs are correlated (home win + over 2.5 goals tend to go
// together), so multiplying their odds would misprice them. Instead we take
// the match's scoring model, walk the final-score grid and add up the
// probability of every score where all legs win, then apply our margin.
//
// Only markets that are fully decided by the final score with no push are
// allowed, and only before kick-off (the model is a pre-match model).
import { all, one, type DB } from '../db.ts';
import { badRequest, conflict } from '../lib/errors.ts';
import { grade } from '../lib/model.ts';
import { fitPoisson, scoreDist, type ScoreModel } from '../lib/derive.ts';
import { getSettings } from './settings.ts';

export const BUILDER_MARKETS = new Set(['1X2', 'WIN', 'DC', 'OU', 'OUA', 'TOTAL', 'BTTS', 'TTH', 'TTA', 'EXG', 'OE', 'CSH', 'CSA', 'CS', 'WM', 'RBTTS']);
const MAX_LEGS = 6;
const MIN_PROB = 0.004; // longer than ~250/1 is refused

type Poisson = Extract<ScoreModel, { kind: 'poisson' }>;

/** The match's Poisson model: stored by the feed, or fitted now from our own main-market prices. */
export function matchModel(db: DB, matchId: number): Poisson | null {
  const m = one(db, 'SELECT m.model, s.slug FROM matches m JOIN sports s ON s.id = m.sport_id WHERE m.id = ?', matchId);
  if (!m || !['soccer', 'icehockey'].includes(m.slug)) return null;
  if (m.model) {
    const parsed = JSON.parse(m.model) as ScoreModel;
    if (parsed.kind === 'poisson') return parsed;
  }
  const rows = all(
    db,
    `SELECT mk.code AS market, mk.line, o.code, o.odds FROM markets mk JOIN outcomes o ON o.market_id = mk.id
      WHERE mk.match_id = ? AND mk.code IN ('1X2', 'WIN', 'OU', 'TOTAL') AND o.status = 'active'`,
    matchId,
  );
  // Match result: 1X2 (football) or the two-way winner market (ice hockey).
  let x = rows.filter((r) => r.market === '1X2');
  if (x.length !== 3) x = rows.filter((r) => r.market === 'WIN');
  if (x.length < 2) return null;
  const inv = Object.fromEntries(x.map((r) => [r.code, 1 / r.odds]));
  if (!inv['1'] || !inv['2']) return null;
  const sum = inv['1'] + (inv['X'] ?? 0) + inv['2'];
  // Main total: the over/under line whose two sides are closest to even.
  const lines = new Map<number, { over?: number; under?: number }>();
  for (const r of rows.filter((r) => (r.market === 'OU' || r.market === 'TOTAL') && r.line != null && r.line % 1 !== 0)) {
    const e = lines.get(r.line) ?? {};
    if (r.code === 'over') e.over = r.odds;
    if (r.code === 'under') e.under = r.odds;
    lines.set(r.line, e);
  }
  let best: { line: number; pOver: number } | null = null;
  for (const [line, e] of lines) {
    if (!e.over || !e.under) continue;
    const pOver = (1 / e.over) / (1 / e.over + 1 / e.under);
    if (!best || Math.abs(pOver - 0.5) < Math.abs(best.pOver - 0.5)) best = { line, pOver };
  }
  const ot = m.slug === 'icehockey';
  return fitPoisson({ pHome: inv['1'] / sum, pAway: inv['2'] / sum, line: best?.line ?? null, pOver: best?.pOver ?? null, ot }, ot ? 6 : 2.6);
}

export interface BuilderLeg { outcomeId: number; market: string; code: string; line: number | null; odds: number; label: string; marketName: string }

/** Validates legs and returns the builder price. Throws a clear error when the combination can't be offered. */
export function priceBuilder(db: DB, outcomeIds: number[], now = Date.now()) {
  const s = getSettings(db);
  if (!s.builderEnabled) throw conflict('BUILDER_OFF', 'Bet builder is not available right now');
  if (outcomeIds.length < 2) throw badRequest('BUILDER_LEGS', 'Pick at least two selections for a bet builder');
  if (outcomeIds.length > MAX_LEGS) throw badRequest('BUILDER_LEGS', `A bet builder can have up to ${MAX_LEGS} selections`);
  const rows = all(
    db,
    `SELECT o.id, o.code, o.odds, o.label, o.status, mk.id AS market_id, mk.code AS market, mk.name AS market_name, mk.line,
            m.id AS match_id, m.status AS match_status, m.start_time, m.suspended_until
       FROM outcomes o JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = o.match_id
      WHERE o.id IN (${outcomeIds.map(() => '?').join(',')})`,
    ...outcomeIds,
  );
  if (rows.length !== outcomeIds.length) throw badRequest('UNKNOWN_SELECTION', 'One or more selections no longer exist');
  const matchId = rows[0]!.match_id as number;
  if (rows.some((r) => r.match_id !== matchId)) throw badRequest('BUILDER_ONE_MATCH', 'All bet builder selections must be from the same match');
  if (rows[0]!.match_status !== 'upcoming' || rows[0]!.start_time <= now) throw conflict('BUILDER_STARTED', 'Bet builder is only available before kick-off');
  if (new Set(rows.map((r) => r.market_id)).size !== rows.length) throw badRequest('BUILDER_SAME_MARKET', 'Pick one selection per market');
  const bad = rows.find((r) => !BUILDER_MARKETS.has(r.market) || (r.line != null && ['OU', 'OUA', 'TOTAL', 'TTH', 'TTA'].includes(r.market) && r.line % 1 === 0));
  if (bad) throw badRequest('BUILDER_MARKET', `“${bad.market_name}” can't be used in a bet builder`);
  if (rows.some((r) => r.status !== 'active' || r.suspended_until > now)) throw conflict('SELECTION_UNAVAILABLE', 'Some selections are suspended');

  const model = matchModel(db, matchId);
  if (!model) throw conflict('BUILDER_UNAVAILABLE', 'Bet builder is not available for this match');

  // Probability that every leg wins, and that every leg except one wins (to spot redundant legs).
  const scores = [...scoreDist(model, 12)].map(([k, prob]) => {
    const [h, a] = k.split('-').map(Number) as [number, number];
    return { prob, wins: rows.map((r) => grade(r.market, r.code, r.line, h, a) === 'won') };
  });
  const pWhere = (skip: number) => scores.reduce((acc, sc) => (sc.wins.every((w, i) => i === skip || w) ? acc + sc.prob : acc), 0);
  const p = pWhere(-1);
  if (p < MIN_PROB) throw conflict('BUILDER_UNLIKELY', 'These selections are very unlikely (or impossible) together. Try a different combination.');
  // A leg that the others already guarantee (e.g. "Home win" + "Home or draw") adds nothing: refuse it.
  for (let i = 0; i < rows.length; i++) {
    if (pWhere(i) - p < 1e-9) {
      const other = rows.find((_, j) => j !== i)!;
      throw badRequest('BUILDER_REDUNDANT', `“${rows[i]!.label}” adds nothing here: your other picks (such as “${other.label}”) already cover it. Remove it or pick something else.`);
    }
  }

  // Fair price with our margin, never better than the plain multi of the same legs.
  const product = rows.reduce((acc, r) => acc * r.odds, 1);
  const odds = Math.max(1.01, Math.min(Math.floor((1 / (p * (1 + s.builderMargin))) * 100) / 100, Math.floor(product * 100) / 100));
  const legs: BuilderLeg[] = rows.map((r) => ({ outcomeId: r.id, market: r.market, code: r.code, line: r.line, odds: r.odds, label: r.label, marketName: r.market_name }));
  return { matchId, odds, legs, probability: p };
}
