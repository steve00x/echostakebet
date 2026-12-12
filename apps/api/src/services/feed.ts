// Real-data feed (The Odds API): fixtures, odds and final scores for real
// leagues. Prices are a de-margined bookmaker consensus plus our own margin.
// A scheduler spends API credits where they matter most and never exceeds the
// admin-set daily budget (score checks needed for settlement get priority).
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { bus } from '../lib/events.ts';
import { slugify } from '../lib/names.ts';
import { priceOdds, sportBySlug } from '../lib/model.ts';
import { deriveNormalMarkets, derivePoissonMarkets, fitNormal, fitPoisson, type DerivedMarket, type ScoreModel } from '../lib/derive.ts';
import { OddsApiClient, OddsApiError, oddsCost, type OddsApiEvent, type OddsApiOddsEvent, type OddsApiScore } from '../lib/oddsapi.ts';
import { settleMatch, voidMatch } from './bets.ts';
import { ensureTeam } from './world.ts';
import { getSettings } from './settings.ts';
import { audit } from './users.ts';
import { alertAdmins, type HealthItem } from './admin-alerts.ts';
import type { MatchUpdate, OddsUpdate } from '../../../../packages/shared/types.ts';
import { saveSharp, sharpOf } from './pricecheck.ts';

export interface FeedLeague { key: string; sport: string; category: string; name: string; featured: boolean }

export const FEED_LEAGUES: FeedLeague[] = [
  { key: 'soccer_epl', sport: 'soccer', category: 'England', name: 'Premier League', featured: true },
  { key: 'soccer_spain_la_liga', sport: 'soccer', category: 'Spain', name: 'La Liga', featured: true },
  { key: 'soccer_italy_serie_a', sport: 'soccer', category: 'Italy', name: 'Serie A', featured: true },
  { key: 'soccer_germany_bundesliga', sport: 'soccer', category: 'Germany', name: 'Bundesliga', featured: true },
  { key: 'soccer_france_ligue_one', sport: 'soccer', category: 'France', name: 'Ligue 1', featured: true },
  { key: 'soccer_uefa_champs_league', sport: 'soccer', category: 'Europe', name: 'UEFA Champions League', featured: true },
  { key: 'soccer_uefa_europa_league', sport: 'soccer', category: 'Europe', name: 'UEFA Europa League', featured: false },
  { key: 'soccer_efl_champ', sport: 'soccer', category: 'England', name: 'Championship', featured: false },
  { key: 'soccer_england_league1', sport: 'soccer', category: 'England', name: 'League One', featured: false },
  { key: 'soccer_fa_cup', sport: 'soccer', category: 'England', name: 'FA Cup', featured: false },
  { key: 'soccer_england_efl_cup', sport: 'soccer', category: 'England', name: 'EFL Cup', featured: false },
  { key: 'soccer_england_league2', sport: 'soccer', category: 'England', name: 'League Two', featured: false },
  { key: 'soccer_uefa_europa_conference_league', sport: 'soccer', category: 'Europe', name: 'UEFA Conference League', featured: false },
  { key: 'soccer_spain_copa_del_rey', sport: 'soccer', category: 'Spain', name: 'Copa del Rey', featured: false },
  { key: 'soccer_spain_segunda_division', sport: 'soccer', category: 'Spain', name: 'La Liga 2', featured: false },
  { key: 'soccer_italy_coppa_italia', sport: 'soccer', category: 'Italy', name: 'Coppa Italia', featured: false },
  { key: 'soccer_italy_serie_b', sport: 'soccer', category: 'Italy', name: 'Serie B', featured: false },
  { key: 'soccer_germany_bundesliga2', sport: 'soccer', category: 'Germany', name: 'Bundesliga 2', featured: false },
  { key: 'soccer_france_ligue_two', sport: 'soccer', category: 'France', name: 'Ligue 2', featured: false },
  { key: 'soccer_netherlands_eredivisie', sport: 'soccer', category: 'Netherlands', name: 'Eredivisie', featured: false },
  { key: 'soccer_portugal_primeira_liga', sport: 'soccer', category: 'Portugal', name: 'Primeira Liga', featured: false },
  { key: 'soccer_turkey_super_league', sport: 'soccer', category: 'Turkey', name: 'Süper Lig', featured: false },
  { key: 'soccer_belgium_first_div', sport: 'soccer', category: 'Belgium', name: 'Belgian Pro League', featured: false },
  { key: 'soccer_spl', sport: 'soccer', category: 'Scotland', name: 'Scottish Premiership', featured: false },
  { key: 'soccer_greece_super_league', sport: 'soccer', category: 'Greece', name: 'Greek Super League', featured: false },
  { key: 'soccer_saudi_arabia_pro_league', sport: 'soccer', category: 'Saudi Arabia', name: 'Saudi Pro League', featured: false },
  { key: 'soccer_usa_mls', sport: 'soccer', category: 'USA', name: 'MLS', featured: false },
  { key: 'basketball_nba', sport: 'basketball', category: 'USA', name: 'NBA', featured: true },
  { key: 'basketball_euroleague', sport: 'basketball', category: 'Europe', name: 'EuroLeague', featured: false },
  { key: 'icehockey_nhl', sport: 'ice-hockey', category: 'USA', name: 'NHL', featured: true },
];

const MIN = 60_000;
const HOUR = 60 * MIN;
const MARKETS = ['h2h', 'totals', 'spreads'];
const ODDS_COST = oddsCost(MARKETS.length);
// Per-match extras: only markets that can be settled from the final score.
const EXTRA_MARKETS = ['btts', 'alternate_totals'];
const EXTRA_REGION = 'uk'; // the deepest coverage for these markets
const EXTRA_COST = oddsCost(EXTRA_MARKETS.length);
const EXTRA_LEAGUES = new Set(['soccer_epl', 'soccer_spain_la_liga', 'soccer_italy_serie_a', 'soccer_germany_bundesliga', 'soccer_france_ligue_one', 'soccer_uefa_champs_league']);
const EXTRA_BUDGET_SHARE = 0.4; // extras may use at most this share of the daily budget
// Markets owned by each kind of refresh (a refresh only suspends markets it owns).
const LEAGUE_SCOPE = new Set(['1X2', 'WIN', 'DC', 'DNB', 'OU', 'TOTAL', 'AH']);
// Model-derived markets (feed extras feed into BTTS / OUA prices).
const DERIVED_SCOPE = new Set(['BTTS', 'OUA', 'AHA', 'TTH', 'TTA', 'EXG', 'OE', 'CSH', 'CSA', 'WM', 'RBTTS', 'CS']);
const SCORES_COST = 2; // with daysFrom (1-3) so completed games are included
const QUOTA_RESERVE = 50; // never spend the provider balance below this
// Unfinished this long after kick-off => postponed/abandoned. The scores feed looks back
// at most 3 days, so results are chased that long before giving up.
const STALE_MS = 3 * 24 * HOUR;
const SCORES_EVERY = 10 * MIN; // score checks while a league has matches in play

export const leaguesFor = (keys: string[]) => (keys.length ? FEED_LEAGUES.filter((l) => keys.includes(l.key)) : FEED_LEAGUES);

/** Creates sports/categories/competitions for the configured leagues. Returns key -> competition row. */
export function ensureFeedCompetitions(db: DB, leagues: FeedLeague[]): Map<string, Row> {
  const out = new Map<string, Row>();
  tx(db, () => {
    for (const l of leagues) {
      const sport = one(db, 'SELECT id FROM sports WHERE slug = ?', l.sport);
      if (!sport) continue;
      let c = one(db, 'SELECT * FROM competitions WHERE external_key = ?', l.key);
      if (!c) {
        run(db, 'INSERT OR IGNORE INTO categories (sport_id, name) VALUES (?, ?)', sport.id, l.category);
        const cat = one(db, 'SELECT id FROM categories WHERE sport_id = ? AND name = ?', sport.id, l.category)!;
        let slug = slugify(l.name);
        if (one(db, 'SELECT 1 FROM competitions WHERE slug = ?', slug)) slug = slugify(`${l.category} ${l.name}`);
        const { id } = run(
          db, 'INSERT INTO competitions (sport_id, category_id, slug, name, featured, teams, external_key) VALUES (?, ?, ?, ?, ?, ?, ?)',
          sport.id, cat.id, slug, l.name, l.featured ? 1 : 0, '[]', l.key,
        );
        c = one(db, 'SELECT * FROM competitions WHERE id = ?', id)!;
      }
      out.set(l.key, c);
    }
  });
  return out;
}

// ---------- Pricing ----------

export interface Consensus {
  h2h: Record<string, number> | null; // code -> fair probability
  totals: { line: number; over: number; under: number } | null;
  /** Main handicap: `line` is the home team's handicap. */
  spread?: { line: number; home: number; away: number } | null;
  books: number;
}

/** Whole or half lines only: quarter (Asian split) lines would need half-win settlement. */
const settleableLine = (l: number) => Number.isFinite(l) && Math.abs(l * 2 - Math.round(l * 2)) < 1e-9;

/** Picks the most quoted line and averages de-margined two-way prices at that line. */
function twoWayAtMainLine(rows: { line: number; a: number; b: number }[]) {
  if (!rows.length) return null;
  const count = new Map<number, number>();
  for (const r of rows) count.set(r.line, (count.get(r.line) ?? 0) + 1);
  const line = [...count.entries()].sort((x, y) => y[1] - x[1] || Math.abs(x[0]) - Math.abs(y[0]))[0]![0];
  const at = rows.filter((r) => r.line === line);
  return { line, a: at.reduce((s, r) => s + r.a, 0) / at.length, b: at.reduce((s, r) => s + r.b, 0) / at.length };
}

/** De-margins each bookmaker's prices and averages the fair probabilities. */
export function consensus(ev: OddsApiOddsEvent, threeWay: boolean): Consensus {
  const codeOf = (name: string) => (name === ev.home_team ? '1' : name === ev.away_team ? '2' : name.toLowerCase() === 'draw' ? 'X' : null);
  const want = threeWay ? ['1', 'X', '2'] : ['1', '2'];
  const sums: Record<string, number> = {};
  let h2hBooks = 0;
  const lineCount = new Map<number, number>();
  const totals: { line: number; over: number; under: number }[] = [];
  const spreads: { line: number; a: number; b: number }[] = [];

  for (const b of ev.bookmakers) {
    const h2h = b.markets.find((m) => m.key === 'h2h');
    if (h2h) {
      const imp: Record<string, number> = {};
      for (const o of h2h.outcomes) {
        const c = codeOf(o.name);
        if (c && o.price > 1) imp[c] = 1 / o.price;
      }
      if (want.every((c) => imp[c]) && Object.keys(imp).length === want.length) {
        const total = want.reduce((s, c) => s + imp[c]!, 0);
        for (const c of want) sums[c] = (sums[c] ?? 0) + imp[c]! / total;
        h2hBooks++;
      }
    }
    const tot = b.markets.find((m) => m.key === 'totals');
    const over = tot?.outcomes.find((o) => o.name === 'Over');
    const under = tot?.outcomes.find((o) => o.name === 'Under');
    if (over && under && over.point != null && over.point === under.point && settleableLine(over.point) && over.price > 1 && under.price > 1) {
      const t = 1 / over.price + 1 / under.price;
      totals.push({ line: over.point, over: 1 / over.price / t, under: 1 / under.price / t });
      lineCount.set(over.point, (lineCount.get(over.point) ?? 0) + 1);
    }
    const sp = b.markets.find((m) => m.key === 'spreads');
    const sh = sp?.outcomes.find((o) => o.name === ev.home_team);
    const sa = sp?.outcomes.find((o) => o.name === ev.away_team);
    if (sh && sa && sh.point != null && sa.point === -sh.point && settleableLine(sh.point) && sh.price > 1 && sa.price > 1) {
      const t = 1 / sh.price + 1 / sa.price;
      spreads.push({ line: sh.point, a: 1 / sh.price / t, b: 1 / sa.price / t });
    }
  }
  const spread = twoWayAtMainLine(spreads);

  let total: Consensus['totals'] = null;
  if (totals.length) {
    // Most quoted line; ties go to the line closest to an even market.
    const line = [...lineCount.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
    const at = totals.filter((t) => t.line === line);
    total = { line, over: at.reduce((s, t) => s + t.over, 0) / at.length, under: at.reduce((s, t) => s + t.under, 0) / at.length };
  }
  return {
    h2h: h2hBooks ? Object.fromEntries(want.map((c) => [c, sums[c]! / h2hBooks])) : null,
    totals: total,
    spread: spread ? { line: spread.line, home: spread.a, away: spread.b } : null,
    books: Math.max(h2hBooks, totals.length),
  };
}

export interface ExtraConsensus {
  btts: { yes: number; no: number } | null;
  /** Alternative goal lines (excluding the main line), fair over/under probabilities. */
  lines: { line: number; over: number; under: number }[];
}

/** Consensus for per-match extra markets (BTTS, alternative totals). Needs >= 2 books per price. */
export function extraConsensus(ev: OddsApiOddsEvent, mainLine: number | null): ExtraConsensus {
  const btts: { yes: number; no: number }[] = [];
  const byLine = new Map<number, { over: number; under: number }[]>();
  for (const b of ev.bookmakers) {
    const m = b.markets.find((x) => x.key === 'btts');
    const yes = m?.outcomes.find((o) => o.name === 'Yes');
    const no = m?.outcomes.find((o) => o.name === 'No');
    if (yes && no && yes.price > 1 && no.price > 1) {
      const t = 1 / yes.price + 1 / no.price;
      btts.push({ yes: 1 / yes.price / t, no: 1 / no.price / t });
    }
    const alt = b.markets.find((x) => x.key === 'alternate_totals');
    for (const o of alt?.outcomes ?? []) {
      if (o.name !== 'Over' || o.point == null || !settleableLine(o.point) || o.point % 1 === 0) continue;
      const u = alt!.outcomes.find((x) => x.name === 'Under' && x.point === o.point);
      if (!u || o.price <= 1 || u.price <= 1) continue;
      const t = 1 / o.price + 1 / u.price;
      const list = byLine.get(o.point) ?? [];
      list.push({ over: 1 / o.price / t, under: 1 / u.price / t });
      byLine.set(o.point, list);
    }
  }
  const avg = <T extends Record<string, number>>(rows: T[], k: keyof T) => rows.reduce((s, r) => s + r[k]!, 0) / rows.length;
  return {
    btts: btts.length >= 2 ? { yes: avg(btts, 'yes'), no: avg(btts, 'no') } : null,
    lines: [...byLine.entries()]
      .filter(([line, rows]) => rows.length >= 2 && line !== mainLine && line >= 0.5 && line <= 5.5)
      .map(([line, rows]) => ({ line, over: avg(rows, 'over'), under: avg(rows, 'under') }))
      // Near-certain lines (e.g. Over 0.5 at 1.01) add nothing for players.
      .filter((l) => Math.min(l.over, l.under) >= 0.08)
      .sort((x, y) => x.line - y.line),
  };
}

type DesiredMarket = DerivedMarket;

const signed = (l: number) => (l > 0 ? `+${l}` : String(l));

function desiredMarkets(sportSlug: string, c: Consensus, teams: { home: string; away: string }): DesiredMarket[] {
  const three = sportBySlug(sportSlug)?.model === 'poisson' && sportSlug === 'soccer';
  const out: DesiredMarket[] = [];
  if (c.h2h) {
    if (three) {
      const { '1': h, X: d, '2': a } = c.h2h as Record<'1' | 'X' | '2', number>;
      out.push({ code: '1X2', name: '1X2', line: null, sort: 0, outcomes: [{ code: '1', label: '1', p: h }, { code: 'X', label: 'X', p: d }, { code: '2', label: '2', p: a }] });
      out.push({ code: 'DC', name: 'Double Chance', line: null, sort: 1, outcomes: [{ code: '1X', label: '1X', p: h + d }, { code: '12', label: '12', p: h + a }, { code: 'X2', label: 'X2', p: d + a }] });
      // Draw No Bet is exact from 1X2: the draw is refunded, so remove it and renormalise.
      out.push({ code: 'DNB', name: 'Draw No Bet', line: null, sort: 2, outcomes: [{ code: '1', label: '1', p: h / (h + a) }, { code: '2', label: '2', p: a / (h + a) }] });
    } else {
      out.push({ code: 'WIN', name: 'Winner (incl. overtime)', line: null, sort: 0, outcomes: [{ code: '1', label: '1', p: c.h2h['1']! }, { code: '2', label: '2', p: c.h2h['2']! }] });
    }
  }
  if (c.totals) {
    const code = three ? 'OU' : 'TOTAL';
    const name = three ? `Total Goals ${c.totals.line}` : `Total ${c.totals.line}`;
    out.push({ code, name, line: c.totals.line, sort: 3, outcomes: [{ code: 'over', label: `Over ${c.totals.line}`, p: c.totals.over }, { code: 'under', label: `Under ${c.totals.line}`, p: c.totals.under }] });
  }
  if (c.spread) {
    const l = c.spread.line;
    out.push({
      code: 'AH', name: `Handicap ${teams.home} ${signed(l)}`, line: l, sort: 4,
      outcomes: [{ code: '1', label: `${teams.home} ${signed(l)}`, p: c.spread.home }, { code: '2', label: `${teams.away} ${signed(-l)}`, p: c.spread.away }],
    });
  }
  return out;
}

interface StoredModel { model: ScoreModel; mainTotal: number | null; mainHandicap: number | null }

/** Fits the sport's scoring model to the consensus (null when there is no match-result price). */
function fitModel(sportSlug: string, leagueKey: string | null, c: Consensus): StoredModel | null {
  if (!c.h2h) return null;
  const mainTotal = c.totals?.line ?? null;
  const mainHandicap = c.spread?.line ?? null;
  if (sportSlug === 'basketball') {
    const sd = leagueKey === 'basketball_nba' ? { margin: 12.5, total: 18 } : { margin: 11, total: 15 };
    return {
      model: fitNormal({ handicap: mainHandicap, pHandicapHome: c.spread?.home ?? null, pHome: c.h2h['1']!, line: mainTotal, pOver: c.totals?.over ?? null }, sd),
      mainTotal, mainHandicap,
    };
  }
  if (sportSlug === 'soccer' || sportSlug === 'ice-hockey') {
    const ot = sportSlug === 'ice-hockey';
    return {
      model: fitPoisson({ pHome: c.h2h['1']!, pAway: c.h2h['2']!, line: mainTotal, pOver: c.totals?.over ?? null, ot }, ot ? 6 : 2.6),
      mainTotal, mainHandicap,
    };
  }
  return null;
}

/** Re-prices every derived market from the stored model (+ any feed extras). */
function writeDerived(db: DB, matchId: number, margin: number, suspendAll: boolean): OddsUpdate[] {
  const m = one(db, 'SELECT m.home, m.away, m.model, m.extras, s.slug AS sport FROM matches m JOIN sports s ON s.id = m.sport_id WHERE m.id = ?', matchId);
  if (!m?.model) return [];
  const stored = JSON.parse(m.model) as StoredModel;
  const extras = m.extras ? (JSON.parse(m.extras) as ExtraConsensus) : null;
  const teams = { home: m.home as string, away: m.away as string };
  const markets: DesiredMarket[] =
    stored.model.kind === 'normal'
      ? deriveNormalMarkets(stored.model, teams, { mainHandicap: stored.mainHandicap, mainTotal: stored.mainTotal })
      : derivePoissonMarkets(stored.model, teams, {
          mainTotal: stored.mainTotal, mainHandicap: stored.mainHandicap, goalsWord: 'Goals', csMax: stored.model.ot ? 5 : 4,
          overrides: { btts: extras?.btts ?? null, lines: extras?.lines ?? [] },
        });
  return writeMarkets(db, matchId, markets, DERIVED_SCOPE, margin, suspendAll);
}

/**
 * Writes prices for a match. Markets are keyed by (code, line): when the main
 * totals line moves, the old line is suspended (existing bets still settle on it).
 * Derived markets are re-priced from a model fitted to the same consensus.
 */
export function applyOdds(db: DB, matchId: number, sportSlug: string, c: Consensus, margin: number, suspendAll = false, opts: { leagueKey?: string | null; derivedMargin?: number } = {}): OddsUpdate[] {
  const m = one(db, 'SELECT home, away FROM matches WHERE id = ?', matchId)!;
  const changes = writeMarkets(db, matchId, desiredMarkets(sportSlug, c, { home: m.home, away: m.away }), LEAGUE_SCOPE, margin, suspendAll);
  const fitted = fitModel(sportSlug, opts.leagueKey ?? null, c);
  if (fitted) {
    run(db, 'UPDATE matches SET model = ? WHERE id = ?', JSON.stringify(fitted), matchId);
    changes.push(...writeDerived(db, matchId, opts.derivedMargin ?? margin, suspendAll));
  }
  return changes;
}

/** Stores per-match feed prices (BTTS, goal lines); they override the model for those markets. */
export function applyExtraOdds(db: DB, matchId: number, e: ExtraConsensus, margin: number, suspendAll = false): OddsUpdate[] {
  run(db, 'UPDATE matches SET extras = ? WHERE id = ?', JSON.stringify(e), matchId);
  return writeDerived(db, matchId, margin, suspendAll);
}

function writeMarkets(db: DB, matchId: number, desired: DesiredMarket[], scope: Set<string>, margin: number, suspendAll: boolean): OddsUpdate[] {
  const changes: OddsUpdate[] = [];
  const existing = all(db, 'SELECT * FROM markets WHERE match_id = ?', matchId).filter((mk) => scope.has(mk.code));
  const touched = new Set<number>();
  const setOutcome = db.prepare('UPDATE outcomes SET odds = ?, status = ? WHERE id = ?');

  for (const d of desired) {
    let mk = existing.find((m) => m.code === d.code && (m.line ?? null) === d.line);
    if (!mk) {
      const { id } = run(db, 'INSERT INTO markets (match_id, code, name, line, sort) VALUES (?, ?, ?, ?, ?)', matchId, d.code, d.name, d.line, d.sort);
      mk = { id, code: d.code };
      for (const o of d.outcomes) {
        const price = priceOdds(o.p, margin);
        const status = price && !suspendAll ? 'active' : 'suspended';
        const r = run(db, 'INSERT INTO outcomes (market_id, match_id, code, label, odds, status) VALUES (?, ?, ?, ?, ?, ?)', id, matchId, o.code, o.label, price ?? 1.01, status);
        changes.push({ id: r.id, odds: price ?? 1.01, status });
      }
    } else {
      if (mk.sort !== d.sort) run(db, 'UPDATE markets SET sort = ? WHERE id = ?', d.sort, mk.id);
      const outs = all(db, 'SELECT * FROM outcomes WHERE market_id = ?', mk.id);
      for (const o of d.outcomes) {
        const row = outs.find((x) => x.code === o.code);
        if (!row || row.status === 'won' || row.status === 'lost' || row.status === 'void') continue;
        const price = priceOdds(o.p, margin);
        const odds = price ?? row.odds;
        const status = price && !suspendAll ? 'active' : 'suspended';
        if (odds !== row.odds || status !== row.status) {
          setOutcome.run(odds, status, row.id);
          changes.push({ id: row.id, odds, status });
        }
      }
    }
    touched.add(mk.id as number);
  }
  // Markets no longer quoted (or superseded lines) are suspended.
  for (const m of existing) {
    if (touched.has(m.id)) continue;
    for (const o of all(db, "SELECT id, odds FROM outcomes WHERE market_id = ? AND status = 'active'", m.id)) {
      setOutcome.run(o.odds, 'suspended', o.id);
      changes.push({ id: o.id, odds: o.odds, status: 'suspended' });
    }
  }
  return changes;
}

export function suspendMatchOutcomes(db: DB, matchId: number): OddsUpdate[] {
  const rows = all(db, "SELECT id, odds FROM outcomes WHERE match_id = ? AND status = 'active'", matchId);
  run(db, "UPDATE outcomes SET status = 'suspended' WHERE match_id = ? AND status = 'active'", matchId);
  return rows.map((r) => ({ id: r.id, odds: r.odds, status: 'suspended' as const }));
}

// ---------- Fixtures & scores ----------

function addTeamToCompetition(db: DB, comp: Row, name: string) {
  const teams = JSON.parse(comp.teams) as string[];
  if (!teams.includes(name)) {
    teams.push(name);
    comp.teams = JSON.stringify(teams);
    run(db, 'UPDATE competitions SET teams = ? WHERE id = ?', comp.teams, comp.id);
  }
  ensureTeam(db, comp.sport_id, comp.id, name, { squad: false });
}

/** Inserts or updates fixtures from the events endpoint. Returns match ids keyed by external id. */
export function upsertEvents(db: DB, comp: Row, events: OddsApiEvent[]): Map<string, number> {
  const ids = new Map<string, number>();
  tx(db, () => {
    for (const ev of events) {
      const start = Date.parse(ev.commence_time);
      if (Number.isNaN(start)) continue;
      const existing = one(db, 'SELECT id, status, start_time FROM matches WHERE external_id = ?', ev.id);
      if (existing) {
        if (existing.status === 'upcoming' && existing.start_time !== start) run(db, 'UPDATE matches SET start_time = ? WHERE id = ?', start, existing.id);
        ids.set(ev.id, existing.id);
        continue;
      }
      addTeamToCompetition(db, comp, ev.home_team);
      addTeamToCompetition(db, comp, ev.away_team);
      const { id } = run(
        db,
        `INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, strength, source, external_id)
         VALUES (?, ?, ?, ?, ?, 'upcoming', 0, 'oddsapi', ?)`,
        comp.sport_id, comp.id, ev.home_team, ev.away_team, start, ev.id,
      );
      ids.set(ev.id, id);
    }
  });
  return ids;
}

export function applyOddsEvents(db: DB, comp: Row, events: OddsApiOddsEvent[], now: number): OddsUpdate[] {
  const sport = one(db, 'SELECT slug FROM sports WHERE id = ?', comp.sport_id)!.slug as string;
  const s = getSettings(db);
  const ids = upsertEvents(db, comp, events);
  const changes: OddsUpdate[] = [];
  tx(db, () => {
    for (const ev of events) {
      const id = ids.get(ev.id);
      if (!id) continue;
      const m = one(db, 'SELECT status FROM matches WHERE id = ?', id)!;
      if (m.status === 'finished') continue;
      const c = consensus(ev, sport === 'soccer');
      saveSharp(db, id, sharpOf(ev, sport === 'soccer'), now); // for the price check
      const live = m.status === 'live' || Date.parse(ev.commence_time) <= now;
      changes.push(...applyOdds(db, id, sport, c, s.oddsMargin, live && !s.feedInPlay, { leagueKey: comp.external_key ?? null, derivedMargin: s.oddsMargin + s.derivedExtraMargin }));
    }
  });
  return changes;
}

const parseScore = (s: OddsApiScore, team: string) => {
  const v = s.scores?.find((x) => x.name === team)?.score;
  const n = v == null ? NaN : Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};

/** Updates live scores and settles completed matches. */
export function applyScores(db: DB, scores: OddsApiScore[], now: number): MatchUpdate[] {
  const updates: MatchUpdate[] = [];
  for (const s of scores) {
    const m = one(db, 'SELECT m.*, sp.slug AS sport_slug FROM matches m JOIN sports sp ON sp.id = m.sport_id WHERE m.external_id = ?', s.id);
    if (!m || m.status === 'finished') continue;
    const h = parseScore(s, m.home);
    const a = parseScore(s, m.away);
    if (s.completed) {
      if (h == null || a == null) continue; // completed without a score - leave for the stale check
      const duration = sportBySlug(m.sport_slug)?.duration ?? 90;
      tx(db, () => {
        run(db, "UPDATE matches SET status = 'finished', home_score = ?, away_score = ?, clock = ?, finished_at = ? WHERE id = ?", h, a, duration, now, m.id);
        // Two-way "Winner" markets cannot be graded on a level final score (e.g. a shoot-out not reflected).
        if (h === a) run(db, "UPDATE outcomes SET status = 'void' WHERE match_id = ? AND market_id IN (SELECT id FROM markets WHERE match_id = ? AND code = 'WIN')", m.id, m.id);
        settleMatch(db, m.id, now);
      });
      updates.push({ id: m.id, status: 'finished', minute: duration, homeScore: h, awayScore: a, suspended: false });
    } else if (h != null && a != null && (h !== m.home_score || a !== m.away_score)) {
      run(db, "UPDATE matches SET home_score = ?, away_score = ?, status = 'live' WHERE id = ?", h, a, m.id);
      updates.push({ id: m.id, status: 'live', minute: Math.floor(m.clock), homeScore: h, awayScore: a, suspended: false });
    }
  }
  return updates;
}

/** Approximate match clock for real fixtures (the feed has no official minute). */
export function approxClock(sportSlug: string, elapsedMin: number): number {
  if (elapsedMin <= 0) return 0;
  if (sportSlug === 'soccer') return elapsedMin <= 45 ? elapsedMin : elapsedMin <= 60 ? 45 : Math.min(90, elapsedMin - 15);
  // Basketball/hockey stoppages stretch play to roughly 2.4x real time.
  return Math.min(sportBySlug(sportSlug)?.duration ?? 60, elapsedMin / 2.4);
}

const staleLogged = new Set<number>();

/** Credit-free housekeeping: kick-offs, clocks, in-play suspension, stale fixtures. */
export function localTick(db: DB, now: number) {
  const odds: OddsUpdate[] = [];
  const matches: MatchUpdate[] = [];
  const s = getSettings(db);
  for (const m of all(db, "SELECT m.*, sp.slug AS sport_slug FROM matches m JOIN sports sp ON sp.id = m.sport_id WHERE m.source = 'oddsapi' AND m.status IN ('upcoming','live') AND m.start_time <= ?", now)) {
    // Only matches that went live (so scores were asked for) can be voided as stale.
    if (m.status === 'live' && now - m.start_time > STALE_MS) {
      try {
        voidMatch(db, m.id, now);
        audit(db, null, 'feed_match_voided', { matchId: m.id, reason: 'No final score from feed' }, null, now);
        matches.push({ id: m.id, status: 'finished', minute: 0, homeScore: m.home_score, awayScore: m.away_score, suspended: false });
      } catch (e) {
        // e.g. part of an open jackpot: left for an admin to resolve. Logged once, not every tick.
        if (!staleLogged.has(m.id)) {
          staleLogged.add(m.id);
          audit(db, null, 'feed_match_stale', { matchId: m.id, error: e instanceof Error ? e.message : String(e) }, null, now);
        }
      }
      continue;
    }
    const clock = approxClock(m.sport_slug, (now - m.start_time) / MIN);
    if (m.status === 'upcoming') {
      run(db, "UPDATE matches SET status = 'live', clock = ? WHERE id = ?", clock, m.id);
      if (!s.feedInPlay) odds.push(...suspendMatchOutcomes(db, m.id));
      matches.push({ id: m.id, status: 'live', minute: Math.floor(clock), homeScore: m.home_score, awayScore: m.away_score, suspended: !s.feedInPlay });
    } else if (Math.floor(clock) !== Math.floor(m.clock)) {
      run(db, 'UPDATE matches SET clock = ? WHERE id = ?', clock, m.id);
      matches.push({ id: m.id, status: 'live', minute: Math.floor(clock), homeScore: m.home_score, awayScore: m.away_score, suspended: !s.feedInPlay });
    }
  }
  return { odds, matches };
}

// ---------- Scheduler ----------

interface LeagueState { lastEvents: number; lastOdds: number; lastScores: number; error: string | null; nextOddsAt: number }

const EAT = 3 * HOUR;
const dayOf = (ts: number) => new Date(ts + EAT).toISOString().slice(0, 10);

export class Feed {
  db: DB;
  client: OddsApiClient;
  leagues: FeedLeague[];
  comps = new Map<string, Row>();
  state = new Map<string, LeagueState>();
  /** matchId -> when per-match extras were last fetched. */
  extrasAt = new Map<number, number>();
  timer: NodeJS.Timeout | null = null;
  running = false;
  lastError: string | null = null;

  constructor(db: DB, client: OddsApiClient, leagues: FeedLeague[]) {
    this.db = db;
    this.client = client;
    this.leagues = leagues;
  }

  init() {
    this.comps = ensureFeedCompetitions(this.db, this.leagues);
    for (const l of this.leagues) this.state.set(l.key, { lastEvents: 0, lastOdds: 0, lastScores: 0, error: null, nextOddsAt: 0 });
  }

  start(intervalMs = 30_000) {
    this.init();
    const step = () => this.tick(Date.now()).catch((e) => console.error('[feed] tick failed', e));
    step();
    this.timer = setInterval(step, intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // Daily spend is persisted so restarts don't reset the budget.
  spentToday(now = Date.now()): number {
    const r = one(this.db, "SELECT value FROM settings WHERE key = 'feed.spend'");
    const v = r ? (JSON.parse(r.value) as { day: string; credits: number }) : null;
    return v && v.day === dayOf(now) ? v.credits : 0;
  }

  private spend(credits: number, now: number) {
    if (!credits) return;
    // A new day: keep yesterday's total (last 14 days) to forecast how long the credits last.
    const prev = one(this.db, "SELECT value FROM settings WHERE key = 'feed.spend'");
    const p = prev ? (JSON.parse(prev.value) as { day: string; credits: number }) : null;
    if (p && p.day !== dayOf(now)) {
      const hist = this.spendHistory().filter((h) => h.day !== p.day);
      hist.push(p);
      run(this.db, "INSERT INTO settings (key, value) VALUES ('feed.spendHistory', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(hist.slice(-14)));
    }
    const value = JSON.stringify({ day: dayOf(now), credits: this.spentToday(now) + credits });
    run(this.db, "INSERT INTO settings (key, value) VALUES ('feed.spend', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", value);
  }

  spendHistory(): { day: string; credits: number }[] {
    const r = one(this.db, "SELECT value FROM settings WHERE key = 'feed.spendHistory'");
    try {
      return r ? (JSON.parse(r.value) as { day: string; credits: number }[]) : [];
    } catch {
      return [];
    }
  }

  /** Credits left at the provider (remembered across restarts), the usual daily spend, and how many days that lasts. */
  credits(now = Date.now()) {
    let remaining = this.client.quota.remaining;
    let at = this.client.quota.at;
    if (remaining != null) {
      run(this.db, "INSERT INTO settings (key, value) VALUES ('feed.quota', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ remaining, at }));
    } else {
      const saved = one(this.db, "SELECT value FROM settings WHERE key = 'feed.quota'");
      if (saved) ({ remaining, at } = JSON.parse(saved.value) as { remaining: number; at: number });
    }
    const hist = this.spendHistory().slice(-7);
    // No history yet: assume the daily budget gets used.
    const perDay = hist.length ? Math.round(hist.reduce((s, h) => s + h.credits, 0) / hist.length) : Math.max(this.spentToday(now), getSettings(this.db).feedDailyBudget);
    return { remaining: remaining ?? null, at: at ?? null, perDay, daysLeft: remaining != null && perDay > 0 ? Math.floor(remaining / perDay) : null };
  }

  /** Warns admins (trading) when credits run low: without them odds go stale and results stop settling bets. */
  creditsHealth(now = Date.now()): HealthItem | null {
    const s = getSettings(this.db);
    const c = this.credits(now);
    if (c.remaining == null || s.oddsCreditsAlert <= 0 || c.remaining >= s.oddsCreditsAlert) return null;
    const out = c.remaining <= QUOTA_RESERVE;
    return {
      kind: 'odds_credits', level: out ? 'bad' : 'warn', need: 'trading', link: '/admin/feed',
      title: out ? 'Odds API credits are used up' : 'Odds API credits running low',
      text: out
        ? 'Odds have stopped updating and new results may not settle bets. Top up the Odds API plan.'
        : `${c.remaining.toLocaleString('en-KE')} credits left${c.daysLeft != null ? `, about ${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'} at ${c.perDay} a day` : ''}. When they run out, odds stop updating and results stop settling bets. Top up the plan or lower the daily credit budget in Settings.`,
    };
  }

  private canSpend(credits: number, now: number, critical = false): boolean {
    const remaining = this.client.quota.remaining;
    if (remaining != null && remaining - credits < (critical ? 0 : QUOTA_RESERVE)) return false;
    const budget = getSettings(this.db).feedDailyBudget;
    // Settlement checks may overrun the daily budget by 50% rather than leave bets unsettled.
    return this.spentToday(now) + credits <= (critical ? Math.ceil(budget * 1.5) : budget);
  }

  private publish(odds: OddsUpdate[], matches: MatchUpdate[]) {
    if (odds.length) bus.publish('odds', odds);
    if (matches.length) bus.publish('matches', matches);
  }

  /** How soon a league's odds need refreshing, given its next kick-off. */
  private oddsInterval(compId: number, now: number): number | null {
    const next = one(this.db, "SELECT MIN(start_time) AS t FROM matches WHERE competition_id = ? AND status = 'upcoming' AND start_time > ?", compId, now)?.t as number | null;
    const live = Number(one(this.db, "SELECT COUNT(*) AS n FROM matches WHERE competition_id = ? AND status = 'live'", compId)!.n);
    if (live && getSettings(this.db).feedInPlay) return 10 * MIN;
    if (next == null) return null;
    const until = next - now;
    if (until < 2 * HOUR) return 30 * MIN;
    if (until < 24 * HOUR) return HOUR;
    if (until < 72 * HOUR) return 6 * HOUR;
    return 24 * HOUR;
  }

  async tick(now: number): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const local = localTick(this.db, now);
      this.publish(local.odds, local.matches);
      if (!this.client.configured) {
        this.lastError = 'ODDS_API_KEY is not set';
        return;
      }

      // 1) Settlement first: leagues with started-but-unfinished matches.
      for (const l of this.leagues) {
        const comp = this.comps.get(l.key);
        const st = this.state.get(l.key);
        if (!comp || !st) continue;
        const p = one(this.db, "SELECT COUNT(*) AS n, MIN(start_time) AS oldest FROM matches WHERE competition_id = ? AND status = 'live'", comp.id)!;
        const pending = Number(p.n);
        if (pending && now - st.lastScores >= SCORES_EVERY && this.canSpend(SCORES_COST, now, true)) {
          // Look back far enough to reach the oldest unsettled match (the feed allows 1-3 days).
          const daysFrom = Math.min(3, Math.max(1, Math.ceil((now - Number(p.oldest)) / (24 * HOUR))));
          await this.call(l, st, now, SCORES_COST, async () => {
            const updates = applyScores(this.db, await this.client.scores(l.key, daysFrom), now);
            this.publish([], updates);
            st.lastScores = now;
          });
        }
      }

      // 2) Fixtures (free) every 30 minutes.
      for (const l of this.leagues) {
        const comp = this.comps.get(l.key);
        const st = this.state.get(l.key);
        if (!comp || !st || now - st.lastEvents < 30 * MIN) continue;
        await this.call(l, st, now, 0, async () => {
          upsertEvents(this.db, comp, await this.client.events(l.key));
          st.lastEvents = now;
        });
      }

      // 3) Odds, most urgent league first, within budget.
      const due = this.leagues
        .map((l) => {
          const comp = this.comps.get(l.key);
          const st = this.state.get(l.key);
          const every = comp ? this.oddsInterval(comp.id, now) : null;
          return { l, comp, st, every, dueAt: st && every != null ? st.lastOdds + every : Infinity };
        })
        .filter((x) => x.comp && x.st && x.every != null && x.dueAt <= now)
        // Soonest kick-offs first; at the same urgency the big (featured) leagues go first,
        // so when credits are short it's the smaller leagues that wait.
        .sort((a, b) => a.every! - b.every! || Number(b.l.featured) - Number(a.l.featured) || a.dueAt - b.dueAt);
      for (const d of due) {
        d.st!.nextOddsAt = d.dueAt;
        if (!this.canSpend(ODDS_COST, now)) {
          d.st!.error = 'Waiting for credit budget';
          continue;
        }
        await this.call(d.l, d.st!, now, ODDS_COST, async () => {
          const changes = applyOddsEvents(this.db, d.comp!, await this.client.odds(d.l.key, MARKETS), now);
          this.publish(changes, []);
          d.st!.lastOdds = now;
        });
      }

      // 4) Per-match extras (BTTS, alternative goal lines) for featured leagues, last and capped.
      await this.extras(now);

      const low = this.creditsHealth(now);
      if (low) alertAdmins(this.db, 'odds_credits', low.title, low.text, low.link, now, low.need);
    } finally {
      this.running = false;
    }
  }

  /** Matches in featured leagues that need extras: once inside 24h of kick-off, again inside 3h. */
  private extrasDue(now: number) {
    const keys = this.leagues.filter((l) => EXTRA_LEAGUES.has(l.key)).map((l) => this.comps.get(l.key)?.id).filter((x): x is number => x != null);
    if (!keys.length) return [];
    return all(
      this.db,
      `SELECT m.id, m.external_id, m.start_time, c.external_key, (SELECT line FROM markets mk WHERE mk.match_id = m.id AND mk.code = 'OU' ORDER BY mk.id DESC LIMIT 1) AS main_line
       FROM matches m JOIN competitions c ON c.id = m.competition_id
       WHERE m.status = 'upcoming' AND m.source = 'oddsapi' AND m.start_time BETWEEN ? AND ? AND m.competition_id IN (${keys.map(() => '?').join(',')})
       ORDER BY m.start_time`,
      now, now + 24 * HOUR, ...keys,
    ).filter((m) => {
      const last = this.extrasAt.get(m.id);
      if (!last) return true;
      return m.start_time - now < 3 * HOUR && m.start_time - last >= 3 * HOUR;
    });
  }

  private async extras(now: number) {
    const budget = getSettings(this.db).feedDailyBudget;
    for (const m of this.extrasDue(now)) {
      const extraSpent = this.extraSpentToday(now);
      if (extraSpent + EXTRA_COST > budget * EXTRA_BUDGET_SHARE || !this.canSpend(EXTRA_COST, now)) return;
      const league = this.leagues.find((l) => l.key === m.external_key)!;
      const st = this.state.get(league.key)!;
      await this.call(league, st, now, EXTRA_COST, async () => {
        const ev = await this.client.eventOdds(league.key, m.external_id, EXTRA_MARKETS, EXTRA_REGION);
        const s = getSettings(this.db);
        this.publish(applyExtraOdds(this.db, m.id, extraConsensus(ev, m.main_line), s.oddsMargin + s.derivedExtraMargin), []);
      });
      this.extrasAt.set(m.id, now);
      this.addExtraSpend(this.client.quota.last ?? EXTRA_COST, now);
    }
  }

  extraSpentToday(now = Date.now()): number {
    const r = one(this.db, "SELECT value FROM settings WHERE key = 'feed.extraSpend'");
    const v = r ? (JSON.parse(r.value) as { day: string; credits: number }) : null;
    return v && v.day === dayOf(now) ? v.credits : 0;
  }

  private addExtraSpend(credits: number, now: number) {
    const value = JSON.stringify({ day: dayOf(now), credits: this.extraSpentToday(now) + credits });
    run(this.db, "INSERT INTO settings (key, value) VALUES ('feed.extraSpend', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", value);
  }

  private async call(l: FeedLeague, st: LeagueState, now: number, cost: number, fn: () => Promise<void>) {
    try {
      await fn();
      this.spend(this.client.quota.last ?? cost, now);
      st.error = null;
      this.lastError = null;
    } catch (e) {
      const msg = e instanceof OddsApiError ? `${e.status}: ${e.message}` : e instanceof Error ? e.message : String(e);
      st.error = msg;
      this.lastError = `${l.name}: ${msg}`;
      if (e instanceof OddsApiError && e.status && e.status !== 404) this.spend(this.client.quota.last ?? 0, now);
      console.error(`[feed] ${l.key}: ${msg}`);
    }
  }

  /** Admin "sync now": fixtures + odds for one league, ignoring the schedule (still respects the provider reserve). */
  async syncNow(key: string, now = Date.now()) {
    const l = this.leagues.find((x) => x.key === key);
    const comp = this.comps.get(key);
    const st = this.state.get(key);
    if (!l || !comp || !st) throw new Error('Unknown league');
    if (!this.canSpend(ODDS_COST, now, true)) throw new Error('Not enough credits');
    await this.call(l, st, now, 0, async () => {
      upsertEvents(this.db, comp, await this.client.events(l.key));
      st.lastEvents = now;
    });
    await this.call(l, st, now, ODDS_COST, async () => {
      this.publish(applyOddsEvents(this.db, comp, await this.client.odds(l.key, MARKETS), now), []);
      st.lastOdds = now;
    });
    if (st.error) throw new Error(st.error);
  }

  status(now = Date.now()) {
    const s = getSettings(this.db);
    return {
      configured: this.client.configured,
      quota: this.client.quota,
      spentToday: this.spentToday(now),
      credits: this.credits(now),
      creditsAlert: s.oddsCreditsAlert,
      extraSpentToday: this.extraSpentToday(now),
      dailyBudget: s.feedDailyBudget,
      inPlay: s.feedInPlay,
      margin: s.oddsMargin,
      lastError: this.lastError,
      leagues: this.leagues.map((l) => {
        const comp = this.comps.get(l.key);
        const st = this.state.get(l.key)!;
        const counts = comp
          ? one(this.db, "SELECT SUM(status = 'upcoming') AS upcoming, SUM(status = 'live') AS live, SUM(status = 'finished') AS finished FROM matches WHERE competition_id = ?", comp.id)!
          : { upcoming: 0, live: 0, finished: 0 };
        const every = comp ? this.oddsInterval(comp.id, now) : null;
        return {
          key: l.key, name: l.name, sport: l.sport, slug: comp?.slug ?? null,
          upcoming: Number(counts.upcoming ?? 0), live: Number(counts.live ?? 0), finished: Number(counts.finished ?? 0),
          lastEvents: st?.lastEvents || null, lastOdds: st?.lastOdds || null, lastScores: st?.lastScores || null,
          oddsEveryMin: every == null ? null : every / MIN,
          nextOddsAt: every == null ? null : (st?.lastOdds ?? 0) + every,
          error: st?.error ?? null,
        };
      }),
    };
  }
}
