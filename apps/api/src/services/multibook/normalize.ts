// One odds format for every source, and fixture matching across bookmakers.
//
// Canonical format (what agents and JSON feeds send; see docs/bet-bot.md):
//   { home, away, league?, startTime (ISO), statusId? (0 = not started), fixtureId?, sport? ('football' default, 'basketball'),
//     markets: [{ type: '1x2'|'totals'|'ah'|'btts'|..., period?: 'fulltime'|'p1', line?: number,
//                 outcomes: [{ key: '1'|'x'|'2'|'over'|'under'|'yes'|'no'|'home'|'away', odds: number, active?: boolean }] }] }
import { z } from 'zod';

export interface Outcome {
  key: string; odds: number; active: boolean;
  /** Set when this price stands in for an equivalent market (asian.ts): where it really is at the bookmaker. */
  via?: { marketKey: string; marketType: string; line: number; outcome: string };
}
export interface Market { key: string; type: string; period: string; line: number; outcomes: Record<string, Outcome> }
/** at: when these prices were read (ms), if known. */
export interface BookOdds { markets: Record<string, Market>; at?: number }
export interface Fixture {
  key: string; ids: string[]; league: string; home: string; away: string; startTime: string; statusId: number;
  books: Record<string, BookOdds>;
  /** 'football' when missing. Matches of different sports are never joined. */
  sport?: string;
}

/** Sports the bot handles. In basketball, 'fulltime' markets include overtime (money line, handicap, totals)
 *  and 'regular' ones don't (1X2, which can be a draw, and plain totals): never mixed, so never a false surebet. */
export const SPORTS = ['football', 'basketball', 'tennis'] as const;
export const sportOf = (x: { sport?: string }) => x.sport ?? 'football';

export const DEFAULT_EXCLUDE = '\\b(srl|simulated|virtual|cyber|esports|ebasketball)\\b';

const outcomeSchema = z.object({ key: z.string().trim().min(1).max(20), odds: z.number().min(1.01).max(1000), active: z.boolean().optional() });
const marketSchema = z.object({
  type: z.string().trim().min(1).max(30), period: z.string().trim().max(20).optional(), line: z.number().min(-50).max(500).optional(),
  outcomes: z.array(outcomeSchema).min(2).max(40),
});
export const canonicalFixtureSchema = z.object({
  fixtureId: z.string().max(80).optional(), league: z.string().max(120).optional(),
  home: z.string().trim().min(1).max(100), away: z.string().trim().min(1).max(100),
  startTime: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'startTime must be an ISO date'),
  statusId: z.number().int().optional(), markets: z.array(marketSchema).max(300),
  sport: z.string().regex(/^[a-z]{3,20}$/).optional(),
});
export const canonicalListSchema = z.array(canonicalFixtureSchema).max(3000);
export type CanonicalFixture = z.infer<typeof canonicalFixtureSchema>;

export const marketKey = (type: string, period = 'fulltime', line = 0) => `${type.toLowerCase()}|${period.toLowerCase()}|${line}`;

export function excludeRegex(pattern = DEFAULT_EXCLUDE): RegExp {
  return new RegExp(pattern, 'i');
}
/** SRL, simulated, virtual, cyber and esports fixtures are never matched or bet on. */
export function isExcluded(fx: { league?: string; home?: string; away?: string }, pattern = DEFAULT_EXCLUDE): boolean {
  const re = excludeRegex(pattern);
  return [fx.league, fx.home, fx.away].some((s) => re.test(s ?? ''));
}

const STOP = new Set(['fc', 'cf', 'sc', 'afc', 'ac', 'fk', 'sk', 'cd', 'ud', 'sv', 'bk', 'club', 'the', 'de']);
// Short forms bookmakers use for the same word.
const ALIAS: Record<string, string> = { utd: 'united', man: 'manchester', wed: 'wednesday', athletico: 'atletico' };
export function teamTokens(name: string): Set<string> {
  return new Set(name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).map((w) => ALIAS[w] ?? w));
}
function similar(a: Set<string>, b: Set<string>): boolean {
  if (!a.size || !b.size) return false;
  let same = 0;
  for (const w of a) if (b.has(w)) same += 1;
  return same / (a.size + b.size - same) >= 0.5;
}

// Team tokens per fixture object, so matching hundreds of fixtures doesn't re-tokenize names.
const tokenCache = new WeakMap<object, { home: string; away: string; h: Set<string>; a: Set<string> }>();
function tokensOf(f: Pick<Fixture, 'home' | 'away'>) {
  let t = tokenCache.get(f);
  if (!t || t.home !== f.home || t.away !== f.away) {
    t = { home: f.home, away: f.away, h: teamTokens(f.home), a: teamTokens(f.away) };
    tokenCache.set(f, t);
  }
  return t;
}

/** Same match at two bookmakers: kick-off within 90 minutes and similar team names. */
export function sameFixture(a: Pick<Fixture, 'home' | 'away' | 'startTime' | 'sport'>, b: Pick<Fixture, 'home' | 'away' | 'startTime' | 'sport'>): boolean {
  if (sportOf(a) !== sportOf(b)) return false;
  if (Math.abs(Date.parse(a.startTime) - Date.parse(b.startTime)) > 90 * 60e3) return false;
  const x = tokensOf(a);
  const y = tokensOf(b);
  return similar(x.h, y.h) && similar(x.a, y.a);
}

/** Canonical fixtures from one bookmaker → internal fixtures holding that bookmaker's odds. */
export function fromCanonical(list: CanonicalFixture[], bookId: string, source: string, at?: number): Fixture[] {
  return list.map((f) => {
    const markets: Record<string, Market> = {};
    for (const m of f.markets) {
      const key = marketKey(m.type, m.period, m.line);
      const outcomes: Record<string, Outcome> = {};
      for (const o of m.outcomes) outcomes[o.key.toLowerCase()] = { key: o.key.toLowerCase(), odds: o.odds, active: o.active ?? true };
      markets[key] = { key, type: m.type.toLowerCase(), period: (m.period ?? 'fulltime').toLowerCase(), line: m.line ?? 0, outcomes };
    }
    return {
      key: `${source}:${f.fixtureId ?? `${f.home}|${f.away}|${f.startTime}`}`,
      ids: f.fixtureId ? [`${source}:${f.fixtureId}`] : [],
      league: f.league ?? '', home: f.home, away: f.away, startTime: new Date(f.startTime).toISOString(),
      statusId: f.statusId ?? 0, books: { [bookId]: at === undefined ? { markets } : { markets, at } },
      ...(f.sport && f.sport !== 'football' ? { sport: f.sport } : {}),
    };
  });
}

/** Joins the same match from several bookmakers and sources into one fixture: the first earlier fixture
 *  sharing an id, or with a kick-off within 90 minutes and similar names. Indexed by id and kick-off hour,
 *  so thousands of fixtures merge quickly. */
export function mergeFixtures(lists: Fixture[][]): Fixture[] {
  const out: Fixture[] = [];
  const byId = new Map<string, number>();
  const byHour = new Map<number, number[]>();
  for (const fx of lists.flat()) {
    const hour = Math.floor(Date.parse(fx.startTime) / 3600e3);
    let hit = Infinity;
    for (const id of fx.ids) { const i = byId.get(id); if (i !== undefined && i < hit) hit = i; }
    for (let h = hour - 2; h <= hour + 2; h++) {
      for (const i of byHour.get(h) ?? []) { if (i >= hit) break; if (sameFixture(out[i]!, fx)) { hit = i; break; } }
    }
    if (hit === Infinity) {
      const i = out.push({ ...fx, ids: [...fx.ids], books: { ...fx.books } }) - 1;
      for (const id of fx.ids) if (!byId.has(id)) byId.set(id, i);
      (byHour.get(hour) ?? byHour.set(hour, []).get(hour)!).push(i);
      continue;
    }
    const o = out[hit]!;
    for (const id of fx.ids) if (!o.ids.includes(id)) { o.ids.push(id); if (!byId.has(id)) byId.set(id, hit); }
    for (const [book, odds] of Object.entries(fx.books)) o.books[book] ??= odds;
    if (!o.league) o.league = fx.league;
  }
  return out;
}

export interface FixtureFilters { excludePattern: string; minMinutesToKickoff: number; maxHoursToKickoff: number; sports?: string[] }

/** Removes excluded (SRL / virtual) fixtures, started ones, and ones outside the kick-off window. */
export function filterFixtures(list: Fixture[], f: FixtureFilters, now = Date.now()): Fixture[] {
  return list.filter((fx) => {
    if (isExcluded(fx, f.excludePattern)) return false;
    if (f.sports && !f.sports.includes(sportOf(fx))) return false;
    if (fx.statusId !== 0) return false;
    const mins = (Date.parse(fx.startTime) - now) / 60e3;
    return mins >= f.minMinutesToKickoff && mins <= f.maxHoursToKickoff * 60;
  });
}
