// The Asian handicap engine (football, full time).
//
// 1. A goal model per match, fitted to the reference bookmaker's prices with its margin taken out:
//    - the expected number of goals from its goal-total line (over/under),
//    - how those goals split between the teams from its 1X2 (home win minus away win),
//    - then the goal-difference distribution is reshaped so home win, draw and away win match the reference's
//      1X2 exactly (a plain Poisson model gets the draw wrong).
// 2. Exact prices for every handicap and goal-total line: whole lines push (stake back), quarter lines are half
//    the stake on each neighbouring line (−0.75 = half on −0.5, half on −1). The fair price of a bet is the
//    price at which it returns its stake on average.
// 3. Each match's model is checked against every handicap line the reference itself prices: if it is off by
//    more than the tolerance, that match uses only the reference's own lines.
// 4. Value: a bookmaker's handicap or total price against that fair price, after tax, with a safety margin
//    when the fair price comes from the model rather than the reference's own line.
// Plus equivalent markets for surebets: "home win" (1X2) is handicap −0.5 home, "away win" is +0.5 away and
// draw-no-bet is handicap 0; each leg is placed on the market it came from.
import { sportOf, type Fixture, type Market, type Outcome } from './normalize.ts';
import { devig, effectiveOdds, type Pick, type Tax } from './strategy.ts';

const MAX_GOALS = 15;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

function poisson(lambda: number): number[] {
  const p: number[] = [];
  let x = Math.exp(-lambda);
  for (let k = 0; k <= MAX_GOALS; k++) { p.push(x); x *= lambda / (k + 1); }
  return p;
}

export interface GoalModel {
  lambdaHome: number; lambdaAway: number;
  /** P(home goals − away goals = d), d from −MAX_GOALS to MAX_GOALS (index d + MAX_GOALS). */
  diff: number[];
  /** P(total goals = t). */
  total: number[];
}

function distributions(lh: number, la: number) {
  const h = poisson(lh);
  const a = poisson(la);
  const diff = new Array(2 * MAX_GOALS + 1).fill(0) as number[];
  const total = new Array(2 * MAX_GOALS + 1).fill(0) as number[];
  for (let i = 0; i <= MAX_GOALS; i++) for (let j = 0; j <= MAX_GOALS; j++) {
    diff[i - j + MAX_GOALS] += h[i]! * a[j]!;
    total[i + j] += h[i]! * a[j]!;
  }
  return { diff, total };
}

function bisect(f: (x: number) => number, lo: number, hi: number, target: number): number | null {
  let a = lo; let b = hi;
  let fa = f(a) - target; const fb = f(b) - target;
  if (fa * fb > 0) return null;
  for (let i = 0; i < 60; i++) {
    const m = (a + b) / 2;
    const fm = f(m) - target;
    if (fa * fm <= 0) b = m; else { a = m; fa = fm; }
  }
  return (a + b) / 2;
}

/** What a stake of 1 returns per goal count, for a line: [win, push, lose] → weights on odds and on 1. */
type Settle = (x: number) => 1 | 0 | -1;
const sign: Settle = (x) => (x > 1e-9 ? 1 : x < -1e-9 ? -1 : 0);

/**
 * Expected return of a stake of 1 at odds o is A·o + B. For a line: A = P(win) (+ half of P(half win)),
 * B = P(push) + half of P(half win) + half of P(half lose).
 */
function returnCoefs(probs: number[], offset: number, outcomeOf: (value: number, line: number) => number, line: number): { A: number; B: number } {
  const quarter = Math.abs((line * 4) % 2) === 1;
  const lines = quarter ? [line - 0.25, line + 0.25] : [line];
  let A = 0; let B = 0;
  for (let i = 0; i < probs.length; i++) {
    const p = probs[i]!;
    if (!p) continue;
    for (const l of lines) {
      const w = p / lines.length;
      const s = sign(outcomeOf(i - offset, l));
      if (s > 0) A += w; else if (s === 0) B += w;
    }
  }
  return { A, B };
}

/** Handicap: the line is the home side's (the bot's convention). */
export function handicapCoefs(m: GoalModel, line: number, side: 'home' | 'away') {
  return returnCoefs(m.diff, MAX_GOALS, (d, l) => (side === 'home' ? d + l : -(d + l)), line);
}
export function totalCoefs(m: GoalModel, line: number, side: 'over' | 'under') {
  return returnCoefs(m.total, 0, (t, l) => (side === 'over' ? t - l : l - t), line);
}
/** The price at which a bet returns its stake on average: A·o + B = 1. */
export const fairOddsOf = (c: { A: number; B: number }) => (c.A > 1e-9 ? (1 - c.B) / c.A : Infinity);

/**
 * Fits the model to no-margin prices: 1X2 probabilities and one goal-total line (its no-margin chance of over,
 * pushes left out). null when they can't be met (odd prices).
 */
export function fitGoalModel(p: { home: number; draw: number; away: number }, totals: { line: number; over: number }): GoalModel | null {
  const { line } = totals;
  if (Math.abs((line * 4) % 2) === 1) return null; // a quarter line: use a whole or half line
  // Expected goals: the model's chance of over (pushes left out) matches.
  const overShare = (mu: number) => {
    const t = poisson(mu); // total of two Poissons is Poisson(mu)
    let over = 0; let push = 0;
    for (let k = 0; k <= MAX_GOALS; k++) { if (k > line) over += t[k]!; else if (k === line) push += t[k]!; }
    return over / (1 - push);
  };
  const mu = bisect(overShare, 0.1, 9, totals.over);
  if (mu === null) return null;
  // The split between the teams: home win minus away win matches.
  const edge = (s: number) => { const d = distributions(s * mu, (1 - s) * mu).diff; let x = 0; for (let i = 0; i < d.length; i++) x += d[i]! * Math.sign(i - MAX_GOALS); return x; };
  const s = bisect(edge, 0.01, 0.99, p.home - p.away);
  if (s === null) return null;
  const { diff, total } = distributions(s * mu, (1 - s) * mu);
  // Reshape: home wins, draws and away wins scaled to the reference's 1X2, keeping the shape within each.
  let hw = 0; let aw = 0;
  for (let i = 0; i < diff.length; i++) { if (i > MAX_GOALS) hw += diff[i]!; else if (i < MAX_GOALS) aw += diff[i]!; }
  const adj = diff.map((x, i) => (i > MAX_GOALS ? (x * p.home) / hw : i < MAX_GOALS ? (x * p.away) / aw : p.draw));
  return { lambdaHome: r4(s * mu), lambdaAway: r4((1 - s) * mu), diff: adj, total };
}

/** The reference's no-margin prices for one fixture, and the model fitted to them (null if it can't be). */
export function modelFor(fx: Fixture, ref: string): GoalModel | null {
  const mk = fx.books[ref]?.markets;
  if (!mk || sportOf(fx) !== 'football') return null;
  const x = mk['1x2|fulltime|0']?.outcomes;
  if (!x?.['1']?.active || !x.x?.active || !x['2']?.active) return null;
  const [home, draw, away] = devig([x['1'].odds, x.x.odds, x['2'].odds]) as [number, number, number];
  // The goal line closest to 2.5 that the reference prices both ways (not a quarter line).
  let best: { line: number; over: number } | null = null;
  for (const m of Object.values(mk)) {
    if (m.type !== 'totals' || m.period !== 'fulltime' || Math.abs((m.line * 4) % 2) === 1) continue;
    const o = m.outcomes.over; const u = m.outcomes.under;
    if (!o?.active || !u?.active) continue;
    if (!best || Math.abs(m.line - 2.5) < Math.abs(best.line - 2.5)) best = { line: m.line, over: devig([o.odds, u.odds])[0]! };
  }
  return best ? fitGoalModel({ home, draw, away }, best) : null;
}

/** Largest gap, in chance, between the model and the reference's own handicap lines (0 if it has none). */
export function modelGap(model: GoalModel, fx: Fixture, ref: string): number {
  let gap = 0;
  for (const m of Object.values(fx.books[ref]?.markets ?? {})) {
    if (m.type !== 'ah' || m.period !== 'fulltime') continue;
    const h = m.outcomes.home; const a = m.outcomes.away;
    if (!h?.active || !a?.active) continue;
    // The reference's no-margin chance for home, against the model's (1 / its fair price: pushes left out alike).
    const [ph] = devig([h.odds, a.odds]) as [number, number];
    gap = Math.max(gap, Math.abs(1 / fairOddsOf(handicapCoefs(model, m.line, 'home')) - ph));
  }
  return gap;
}

export interface AsianCfg {
  /** Reference bookmakers in order (the first that prices the match is used). */
  references: string[];
  minEvPct: number; maxEvPct: number;
  /** Extra edge asked when the fair price comes from the model, not the reference's own line. */
  modelExtraEvPct: number;
  /** The model is not used for a match whose reference handicap lines it misses by more than this (chance, %). */
  tolerancePct: number;
  /** Handicap lines up to this far from 0, goal totals up to this far from 2.5. */
  maxLine: number;
  /** Goal totals too, not only handicaps. */
  totals: boolean;
  applyTax: boolean;
  /**
   * 'protection': only the lines that insure against a draw or a narrow result: 0 (draw no bet), +0.25 and +0.5
   * (double chance) for either team, and −1 for a heavy favourite. 'all': every line.
   */
  lines: 'all' | 'protection';
  /** A team whose win price at the reference is this or shorter is a heavy favourite: −1 instead of a win bet. */
  heavyFavouriteOdds: number;
}
export const DEFAULT_ASIAN: AsianCfg = {
  references: ['pinnacle'], minEvPct: 3, maxEvPct: 25, modelExtraEvPct: 2, tolerancePct: 2, maxLine: 2.5, totals: true, applyTax: true,
  lines: 'all', heavyFavouriteOdds: 1.35,
};

/** The lines a protection bettor uses, from one team's side (its own handicap). */
export const PROTECTION_LINES = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5] as const;

/** What a line does, in plain words, from the backed team's side. */
export function lineNote(sideLine: number): string {
  switch (sideLine) {
    case -1: return 'wins if they win by 2+; stake back on a 1-goal win';
    case -0.75: return 'wins by 2+; half-win on a 1-goal win';
    case -0.5: return 'same as a straight win (1X2)';
    case -0.25: return 'wins if they win; half the stake back on a draw';
    case 0: return 'draw no bet: stake back on a draw';
    case 0.25: return 'wins if they win; half-win on a draw';
    case 0.5: return 'double chance: wins on a win or a draw';
    default: return sideLine < 0 ? `must win by more than ${-sideLine} goals` : `wins unless they lose by more than ${sideLine} goals`;
  }
}

interface Ctx {
  fx: Fixture; ref: string; model: GoalModel | null;
  /** The reference's 1X2 prices for each team's win. */
  winOdds: { home: number; away: number };
}

function contextFor(fx: Fixture, cfg: AsianCfg): Ctx | null {
  if (sportOf(fx) !== 'football') return null;
  const ref = cfg.references.find((r) => fx.books[r]?.markets['1x2|fulltime|0']);
  if (!ref) return null;
  const x = fx.books[ref]!.markets['1x2|fulltime|0']!.outcomes;
  const fitted = modelFor(fx, ref);
  const model = fitted && modelGap(fitted, fx, ref) * 100 <= cfg.tolerancePct ? fitted : null;
  return { fx, ref, model, winOdds: { home: x['1']?.odds ?? Infinity, away: x['2']?.odds ?? Infinity } };
}

/** Is this line, from this team's side, one the protection setting keeps? */
function protects(c: Ctx, cfg: AsianCfg, side: 'home' | 'away', sideLine: number): boolean {
  if (sideLine === 0 || sideLine === 0.25 || sideLine === 0.5) return true;
  return sideLine === -1 && c.winOdds[side] <= cfg.heavyFavouriteOdds;
}

/** Fair price and the share of the stake that comes back for one side of a line, or null. */
function fairFor(c: Ctx, key: string, type: 'ah' | 'totals', line: number, side: string): { fair: number; B: number; own: boolean } | null {
  const sides = type === 'ah' ? ['home', 'away'] : ['over', 'under'];
  const coefs = c.model ? (type === 'ah' ? handicapCoefs(c.model, line, side as 'home' | 'away') : totalCoefs(c.model, line, side as 'over' | 'under')) : null;
  const own = c.fx.books[c.ref]!.markets[key];
  // The reference's own line, if it prices it (and it isn't one it only has as an equivalent).
  if (own && sides.every((s) => own.outcomes[s]?.active && !own.outcomes[s]!.via)) {
    const p = devig(sides.map((s) => own.outcomes[s]!.odds));
    const fair = 1 / p[sides.indexOf(side)]!;
    // Pushes and half results come from the model; without one only half lines (nothing comes back) can be judged.
    if (!coefs && Math.abs(line % 1) !== 0.5) return null;
    return { fair, B: coefs ? coefs.B : 0, own: true };
  }
  if (!coefs) return null;
  const fair = fairOddsOf(coefs);
  return Number.isFinite(fair) ? { fair, B: coefs.B, own: false } : null;
}

/** Expected profit, %, of a stake at these odds: A·odds + B − 1 with A·fair + B = 1. */
const evOf = (eff: number, f: { fair: number; B: number }) => (((1 - f.B) / f.fair) * eff + f.B - 1) * 100;

/** Best price for one side of a market among the bookmakers (equivalent markets included, marked with via). */
function bestPrice(fx: Fixture, books: string[], key: string, side: string) {
  let top: { bookId: string; odds: number; via?: Via } | null = null;
  for (const bk of books) {
    const o = fx.books[bk]?.markets[key]?.outcomes[side] as (Outcome & { via?: Via }) | undefined;
    if (o?.active && (!top || o.odds > top.odds)) top = { bookId: bk, odds: o.odds, ...(o.via ? { via: o.via } : {}) };
  }
  return top;
}

/** Value bets on handicap (and goal-total) lines at the given bookmakers. */
export function asianValue(fixtures: Fixture[], cfg: AsianCfg, books: string[], tax: Tax): Pick[] {
  const picks: Pick[] = [];
  const soft = books.filter((b) => !cfg.references.includes(b));
  // Draw no bet, double chance and 1X2 prices stand in for the handicap lines they equal.
  for (const fx of withEquivalents(fixtures)) {
    const c = contextFor(fx, cfg);
    if (!c) continue;
    const seen = new Set<string>();
    for (const b of soft) {
      for (const m of Object.values(fx.books[b]?.markets ?? {})) {
        if (m.period !== 'fulltime' || seen.has(m.key)) continue;
        const isAh = m.type === 'ah';
        if (!isAh && !(cfg.totals && cfg.lines === 'all' && m.type === 'totals')) continue;
        if (isAh ? Math.abs(m.line) > cfg.maxLine : Math.abs(m.line - 2.5) > cfg.maxLine) continue;
        seen.add(m.key);
        const sides = isAh ? (['home', 'away'] as const) : (['over', 'under'] as const);
        for (const side of sides) {
          const sideLine = isAh ? (side === 'home' ? m.line : -m.line) : m.line;
          if (isAh && cfg.lines === 'protection' && !protects(c, cfg, side as 'home' | 'away', sideLine)) continue;
          const top = bestPrice(fx, soft, m.key, side);
          if (!top) continue;
          const f = fairFor(c, m.key, isAh ? 'ah' : 'totals', m.line, side);
          if (!f) continue;
          const eff = cfg.applyTax ? effectiveOdds(top.odds, tax) : top.odds;
          const ev = evOf(eff, f);
          const need = cfg.minEvPct + (f.own ? 0 : cfg.modelExtraEvPct);
          if (ev < need || ev > cfg.maxEvPct) continue;
          picks.push({
            pickId: `${fx.key}:${m.key}:${side}:${top.bookId}`, fixtureKey: fx.key, league: fx.league, home: fx.home, away: fx.away, startTime: fx.startTime,
            marketKey: m.key, marketType: m.type, period: m.period, line: m.line, outcome: side, bookId: top.bookId, odds: top.odds,
            impliedProb: r2(1 / top.odds), evPct: r2(ev), fairOdds: r2(f.fair), references: [f.own ? c.ref : `${c.ref} (model)`],
            ...(top.via ? { via: top.via } : {}), ...(isAh ? { note: lineNote(sideLine) } : {}),
          });
        }
      }
    }
  }
  return picks.sort((a, b) => (b.evPct ?? 0) - (a.evPct ?? 0));
}

// ---- the line chooser: one match, every protection line, what each pays ----------------------------------
export interface LineRow {
  /** The backed team's own handicap. */
  line: number; note: string;
  best: { bookId: string; odds: number; via?: Via } | null;
  fairOdds: number | null; evPct: number | null; fromModel: boolean;
  /** What a stake of 1 returns if the backed team wins by 2+, wins by 1, draws, loses by 1, loses by 2+ (at the best odds). */
  pays: [number, number, number, number, number] | null;
}
export interface MatchLines {
  key: string; league: string; home: string; away: string; startTime: string;
  /** Chances from the model, the home side's view: win by 2+, by 1, draw, lose by 1, lose by 2+. */
  chances: [number, number, number, number, number];
  /** The reference's win prices. */
  winOdds: { home: number; away: number };
  /** heavy: a favourite at heavyFavouriteOdds or shorter; even: little between them; clear: a favourite, not heavy. */
  shape: 'heavy' | 'even' | 'clear';
  sides: { side: 'home' | 'away'; team: string; favourite: boolean; lines: LineRow[]; suggested: number | null; why: string }[];
}

/** Return of a stake of 1 at odds o, by goal margin (backed side's view), for one line. */
function paysFor(sideLine: number, odds: number): [number, number, number, number, number] {
  const one = (d: number, l: number) => { const v = d + l; return v > 1e-9 ? odds : v < -1e-9 ? 0 : 1; };
  const quarter = Math.abs((sideLine * 4) % 2) === 1;
  const at = (d: number) => (quarter ? (one(d, sideLine - 0.25) + one(d, sideLine + 0.25)) / 2 : one(d, sideLine));
  return [2, 1, 0, -1, -2].map((d) => r2(at(d))) as [number, number, number, number, number];
}

/**
 * Every protection line for both teams of each football match with a model, the best price at the user's
 * bookmakers (draw no bet and double chance included), its edge, and what it pays per result. Each team gets the
 * line that suits the match, by the usual rules, with the best edge among them:
 * a heavy favourite −1 (a 1-goal win refunds), an even match 0 (draw no bet), a clear favourite 0 or −0.25,
 * the other side +0.5 (double chance) or +0.25.
 */
export function asianLines(fixtures: Fixture[], cfg: AsianCfg, books: string[], tax: Tax, now = Date.now()): MatchLines[] {
  const out: MatchLines[] = [];
  const soft = books.filter((b) => !cfg.references.includes(b));
  for (const fx of withEquivalents(fixtures)) {
    if (!(Date.parse(fx.startTime) > now)) continue;
    const c = contextFor(fx, cfg);
    if (!c?.model) continue;
    const d = c.model.diff; const M = MAX_GOALS;
    let w2 = 0; let l2 = 0;
    for (let i = 0; i < d.length; i++) { if (i - M >= 2) w2 += d[i]!; else if (i - M <= -2) l2 += d[i]!; }
    const chances = [w2, d[M + 1]!, d[M]!, d[M - 1]!, l2].map((x) => r2(x * 100) / 100) as MatchLines['chances'];
    const fav: 'home' | 'away' = c.winOdds.home <= c.winOdds.away ? 'home' : 'away';
    const pw = (s: 'home' | 'away') => 1 / c.winOdds[s];
    const shape: MatchLines['shape'] = c.winOdds[fav] <= cfg.heavyFavouriteOdds ? 'heavy' : Math.abs(pw('home') - pw('away')) < 0.12 ? 'even' : 'clear';
    const sides = (['home', 'away'] as const).map((side) => {
      const lines: LineRow[] = PROTECTION_LINES.map((sideLine) => {
        const line = side === 'home' ? sideLine : -sideLine;
        const key = marketKeyOf(line);
        const best = bestPrice(fx, soft, key, side);
        const f = fairFor(c, key, 'ah', line, side);
        const eff = best ? (cfg.applyTax ? effectiveOdds(best.odds, tax) : best.odds) : null;
        return { line: sideLine, note: lineNote(sideLine), best, fairOdds: f ? r2(f.fair) : null, evPct: f && eff ? r2(evOf(eff, f)) : null,
          fromModel: f ? !f.own : true, pays: best ? paysFor(sideLine, best.odds) : null };
      });
      const favourite = side === fav;
      const want = shape === 'heavy' ? (favourite ? [-1] : [0.5, 0.25]) : shape === 'even' ? [0, 0.25] : favourite ? [0, -0.25] : [0.5, 0.25];
      const why = shape === 'heavy'
        ? (favourite ? `priced ${c.winOdds[side].toFixed(2)} to win: −1 pays more and refunds a 1-goal win` : 'big underdog: +0.5 (double chance) or +0.25')
        : shape === 'even' ? 'little between them: draw no bet (0) or +0.25'
          : favourite ? 'favourite, not heavy: draw no bet (0) or −0.25' : 'underdog: +0.5 (double chance) or +0.25';
      const ok = lines.filter((l) => want.includes(l.line) && l.evPct !== null && l.best);
      const top = ok.sort((a, b) => b.evPct! - a.evPct!)[0];
      return { side, team: side === 'home' ? fx.home : fx.away, favourite, lines, suggested: top ? top.line : null, why };
    });
    out.push({ key: fx.key, league: fx.league, home: fx.home, away: fx.away, startTime: fx.startTime, chances, winOdds: c.winOdds, shape, sides });
  }
  return out.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
}
const marketKeyOf = (line: number) => `ah|fulltime|${line === 0 ? 0 : line}`;

// ---- equivalent markets for surebets ----------------------------------------------------------------------
/** Where a price really comes from, when it stands in for another market. */
export interface Via { marketKey: string; marketType: string; line: number; outcome: string }

/** Football full time: 1X2 home win = handicap −0.5 home; away win = +0.5 away; draw no bet = handicap 0;
 *  double chance 1X = +0.5 home, X2 = −0.5 (away +0.5). */
const EQUIV: { from: string; fromType: string; outcome: string; to: { key: string; line: number; side: 'home' | 'away' } }[] = [
  { from: '1x2|fulltime|0', fromType: '1x2', outcome: '1', to: { key: 'ah|fulltime|-0.5', line: -0.5, side: 'home' } },
  { from: '1x2|fulltime|0', fromType: '1x2', outcome: '2', to: { key: 'ah|fulltime|0.5', line: 0.5, side: 'away' } },
  { from: 'dnb|fulltime|0', fromType: 'dnb', outcome: '1', to: { key: 'ah|fulltime|0', line: 0, side: 'home' } },
  { from: 'dnb|fulltime|0', fromType: 'dnb', outcome: '2', to: { key: 'ah|fulltime|0', line: 0, side: 'away' } },
  // Double chance: home or draw = home +0.5; draw or away = away +0.5 (the home side's line −0.5).
  { from: 'dc|fulltime|0', fromType: 'dc', outcome: '1x', to: { key: 'ah|fulltime|0.5', line: 0.5, side: 'home' } },
  { from: 'dc|fulltime|0', fromType: 'dc', outcome: 'x2', to: { key: 'ah|fulltime|-0.5', line: -0.5, side: 'away' } },
];

/**
 * Copies of the fixtures where each bookmaker's 1X2 and draw-no-bet prices also stand in as the equivalent
 * handicap sides (football, full time), marked with where they come from. A bookmaker's own handicap price is
 * kept when it is at least as good.
 */
export function withEquivalents(fixtures: Fixture[]): Fixture[] {
  return fixtures.map((fx) => {
    if (sportOf(fx) !== 'football') return fx;
    let changed = false;
    const books: Fixture['books'] = {};
    for (const [b, bo] of Object.entries(fx.books)) {
      let markets = bo.markets;
      for (const e of EQUIV) {
        const src = bo.markets[e.from]?.outcomes[e.outcome];
        if (!src?.active) continue;
        const cur = markets[e.to.key];
        const have = cur?.outcomes[e.to.side];
        if (have?.active && have.odds >= src.odds) continue;
        if (markets === bo.markets) markets = { ...bo.markets };
        const out: Outcome & { via?: Via } = { key: e.to.side, odds: src.odds, active: true, via: { marketKey: e.from, marketType: e.fromType, line: 0, outcome: e.outcome } };
        const m: Market = cur ? { ...cur, outcomes: { ...cur.outcomes, [e.to.side]: out } } : { key: e.to.key, type: 'ah', period: 'fulltime', line: e.to.line, outcomes: { [e.to.side]: out } };
        markets[e.to.key] = m;
        changed = true;
      }
      books[b] = markets === bo.markets ? bo : { ...bo, markets };
    }
    return changed ? { ...fx, books } : fx;
  });
}
