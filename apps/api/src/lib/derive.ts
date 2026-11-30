// Derived markets. A scoring model is fitted to the bookmaker consensus for the
// main markets (match result + totals), then every market that can be settled
// from the final score is priced from that model - the standard way books
// offer deep markets without a separate price feed for each one.
//
//  - Football / ice hockey: independent Poisson goals (hockey adds an
//    overtime goal to the winner when regulation ends level, as final scores do).
//  - Basketball: normal approximation of the margin and the total.
import { normCdf } from './model.ts';

export interface DerivedOutcome { code: string; label: string; p: number }
export interface DerivedMarket { code: string; name: string; line: number | null; sort: number; outcomes: DerivedOutcome[] }

export type ScoreModel =
  | { kind: 'poisson'; lh: number; la: number; ot: boolean }
  | { kind: 'normal'; margin: number; total: number | null; sdMargin: number; sdTotal: number };

const pmf = (k: number, l: number) => {
  let p = Math.exp(-l);
  for (let i = 1; i <= k; i++) p *= l / i;
  return p;
};

function bisect(f: (x: number) => number, target: number, lo: number, hi: number, increasing = true): number {
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if ((f(mid) < target) === increasing) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export const normInv = (p: number) => bisect(normCdf, Math.min(0.999999, Math.max(0.000001, p)), -10, 10);

/** Final-score distribution: Map key "h-a" -> probability. */
export function scoreDist(m: Extract<ScoreModel, { kind: 'poisson' }>, max = 12): Map<string, number> {
  const out = new Map<string, number>();
  const add = (h: number, a: number, p: number) => out.set(`${h}-${a}`, (out.get(`${h}-${a}`) ?? 0) + p);
  const ph = Array.from({ length: max + 1 }, (_, k) => pmf(k, m.lh));
  const pa = Array.from({ length: max + 1 }, (_, k) => pmf(k, m.la));
  let total = 0;
  for (let i = 0; i <= max; i++) for (let j = 0; j <= max; j++) total += ph[i]! * pa[j]!;
  // Overtime winner: share of the extra goal follows each side's scoring rate.
  const homeOt = m.lh / (m.lh + m.la);
  for (let i = 0; i <= max; i++) {
    for (let j = 0; j <= max; j++) {
      const p = (ph[i]! * pa[j]!) / total;
      if (m.ot && i === j) {
        add(i + 1, j, p * homeOt);
        add(i, j + 1, p * (1 - homeOt));
      } else add(i, j, p);
    }
  }
  return out;
}

const sumWhere = (d: Map<string, number>, pred: (h: number, a: number) => boolean) => {
  let s = 0;
  for (const [k, p] of d) {
    const [h, a] = k.split('-').map(Number) as [number, number];
    if (pred(h, a)) s += p;
  }
  return s;
};

/**
 * Fits Poisson goal rates to the consensus: the total from the over/under
 * line (a sum of Poissons is Poisson, independent of the split), then the
 * home share from the match-result probabilities.
 */
export function fitPoisson(
  input: { pHome: number; pAway: number; line: number | null; pOver: number | null; ot: boolean },
  defaultTotal: number,
): Extract<ScoreModel, { kind: 'poisson' }> {
  const mu =
    input.line != null && input.pOver != null
      ? bisect((m) => 1 - Array.from({ length: Math.floor(input.line!) + 1 }, (_, k) => pmf(k, m)).reduce((a, b) => a + b, 0), input.pOver, 0.05, 20)
      : defaultTotal;
  const target = input.ot ? input.pHome : input.pHome / (input.pHome + input.pAway);
  const share = (r: number) => {
    const d = scoreDist({ kind: 'poisson', lh: r * mu, la: (1 - r) * mu, ot: input.ot }, 10);
    const h = sumWhere(d, (x, y) => x > y);
    const a = sumWhere(d, (x, y) => x < y);
    return input.ot ? h : h / (h + a);
  };
  const r = bisect(share, target, 0.02, 0.98);
  return { kind: 'poisson', lh: r * mu, la: (1 - r) * mu, ot: input.ot };
}

const signed = (l: number) => (l > 0 ? `+${l}` : String(l));
/** Two-way with push on whole lines: price each side conditional on no push. */
const noPush = (win: number, lose: number) => ({ win: win / (win + lose), lose: lose / (win + lose) });
const sensible = (ps: number[], min = 0.04) => Math.min(...ps) >= min;

interface Teams { home: string; away: string }

/** Every final-score market for football / ice hockey. */
export function derivePoissonMarkets(
  m: Extract<ScoreModel, { kind: 'poisson' }>,
  teams: Teams,
  opts: { mainTotal: number | null; mainHandicap: number | null; goalsWord: string; csMax: number; overrides?: { btts?: { yes: number; no: number } | null; lines?: { line: number; over: number; under: number }[] } },
): DerivedMarket[] {
  const d = scoreDist(m, m.ot ? 15 : 12);
  const { home, away } = teams;
  const out: DerivedMarket[] = [];
  const P = (pred: (h: number, a: number) => boolean) => sumWhere(d, pred);
  let sort = 10;

  // Both teams to score (+ feed override)
  const btts = opts.overrides?.btts ?? { yes: P((h, a) => h > 0 && a > 0), no: P((h, a) => !(h > 0 && a > 0)) };
  out.push({ code: 'BTTS', name: 'Both Teams To Score', line: null, sort: sort++, outcomes: [{ code: 'yes', label: 'Yes', p: btts.yes }, { code: 'no', label: 'No', p: btts.no }] });

  // Alternative totals (feed lines override the model at the same line)
  const feedLines = new Map((opts.overrides?.lines ?? []).map((l) => [l.line, l]));
  for (const line of [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5]) {
    if (line === opts.mainTotal) continue;
    const f = feedLines.get(line);
    const over = f ? f.over : P((h, a) => h + a > line);
    const under = f ? f.under : 1 - over;
    if (!sensible([over, under], 0.05)) continue;
    out.push({ code: 'OUA', name: `Total ${opts.goalsWord} ${line}`, line, sort: sort++, outcomes: [{ code: 'over', label: `Over ${line}`, p: over }, { code: 'under', label: `Under ${line}`, p: under }] });
  }

  // Team totals
  for (const [code, team, side] of [['TTH', home, 'h'], ['TTA', away, 'a']] as const) {
    for (const line of [0.5, 1.5, 2.5, 3.5, 4.5]) {
      const over = P((h, a) => (side === 'h' ? h : a) > line);
      if (!sensible([over, 1 - over], 0.06)) continue;
      out.push({ code, name: `${team} Total ${opts.goalsWord} ${line}`, line, sort: sort++, outcomes: [{ code: 'over', label: `Over ${line}`, p: over }, { code: 'under', label: `Under ${line}`, p: 1 - over }] });
    }
  }

  // Exact total goals
  const capGoals = m.ot ? 8 : 6;
  out.push({
    code: 'EXG', name: `Exact Total ${opts.goalsWord}`, line: capGoals, sort: sort++,
    outcomes: [
      ...Array.from({ length: capGoals }, (_, n) => ({ code: String(n), label: String(n), p: P((h, a) => h + a === n) })),
      { code: `${capGoals}+`, label: `${capGoals}+`, p: P((h, a) => h + a >= capGoals) },
    ],
  });

  // Odd / even
  const odd = P((h, a) => (h + a) % 2 === 1);
  out.push({ code: 'OE', name: `Odd/Even ${opts.goalsWord}`, line: null, sort: sort++, outcomes: [{ code: 'odd', label: 'Odd', p: odd }, { code: 'even', label: 'Even', p: 1 - odd }] });

  // Clean sheets
  out.push({ code: 'CSH', name: `${home} Clean Sheet`, line: null, sort: sort++, outcomes: [{ code: 'yes', label: 'Yes', p: P((_h, a) => a === 0) }, { code: 'no', label: 'No', p: P((_h, a) => a > 0) }] });
  out.push({ code: 'CSA', name: `${away} Clean Sheet`, line: null, sort: sort++, outcomes: [{ code: 'yes', label: 'Yes', p: P((h) => h === 0) }, { code: 'no', label: 'No', p: P((h) => h > 0) }] });

  // Winning margin
  const wm: DerivedOutcome[] = [
    { code: 'H1', label: `${home} by 1`, p: P((h, a) => h - a === 1) },
    { code: 'H2', label: `${home} by 2`, p: P((h, a) => h - a === 2) },
    { code: 'H3+', label: `${home} by 3+`, p: P((h, a) => h - a >= 3) },
    ...(m.ot ? [] : [{ code: 'D', label: 'Draw', p: P((h, a) => h === a) }]),
    { code: 'A1', label: `${away} by 1`, p: P((h, a) => a - h === 1) },
    { code: 'A2', label: `${away} by 2`, p: P((h, a) => a - h === 2) },
    { code: 'A3+', label: `${away} by 3+`, p: P((h, a) => a - h >= 3) },
  ];
  out.push({ code: 'WM', name: 'Winning Margin', line: null, sort: sort++, outcomes: wm });

  // Result + both teams to score (football only: a regulation draw is a real outcome)
  if (!m.ot) {
    const r = (res: '1' | 'X' | '2', yes: boolean) =>
      P((h, a) => (res === '1' ? h > a : res === '2' ? h < a : h === a) && (h > 0 && a > 0) === yes);
    out.push({
      code: 'RBTTS', name: 'Result & Both Teams To Score', line: null, sort: sort++,
      outcomes: [
        { code: '1y', label: `${home} & Yes`, p: r('1', true) }, { code: '1n', label: `${home} & No`, p: r('1', false) },
        { code: 'Xy', label: 'Draw & Yes', p: r('X', true) }, { code: 'Xn', label: 'Draw & No', p: r('X', false) },
        { code: '2y', label: `${away} & Yes`, p: r('2', true) }, { code: '2n', label: `${away} & No`, p: r('2', false) },
      ],
    });
  }

  // Alternative handicaps (home line), excluding the main line
  for (const line of [-3.5, -2.5, -2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2, 2.5, 3.5]) {
    if (line === opts.mainHandicap) continue;
    const { win, lose } = noPush(P((h, a) => h - a + line > 0), P((h, a) => h - a + line < 0));
    if (!sensible([win, lose], 0.06)) continue;
    out.push({
      code: 'AHA', name: `Handicap ${home} ${signed(line)}`, line, sort: sort++,
      outcomes: [{ code: '1', label: `${home} ${signed(line)}`, p: win }, { code: '2', label: `${away} ${signed(-line)}`, p: lose }],
    });
  }

  // Correct score: grid 0..csMax each side, everything else is "Other"
  const cs: DerivedOutcome[] = [];
  for (let h = 0; h <= opts.csMax; h++) for (let a = 0; a <= opts.csMax; a++) cs.push({ code: `${h}-${a}`, label: `${h}-${a}`, p: d.get(`${h}-${a}`) ?? 0 });
  cs.push({ code: 'other', label: 'Any other', p: P((h, a) => h > opts.csMax || a > opts.csMax) });
  out.push({ code: 'CS', name: 'Correct Score', line: opts.csMax, sort: 99, outcomes: cs });

  return out;
}

/** Final-score markets for basketball from a normal model of margin and total. */
export function deriveNormalMarkets(m: Extract<ScoreModel, { kind: 'normal' }>, teams: Teams, opts: { mainHandicap: number | null; mainTotal: number | null }): DerivedMarket[] {
  const { home, away } = teams;
  const out: DerivedMarket[] = [];
  let sort = 10;
  // P(margin > x) for an integer-valued margin, with continuity correction.
  const marginAbove = (x: number) => 1 - normCdf((Math.floor(x) + 0.5 - m.margin) / m.sdMargin);
  const marginEquals = (x: number) => (Number.isInteger(x) ? normCdf((x + 0.5 - m.margin) / m.sdMargin) - normCdf((x - 0.5 - m.margin) / m.sdMargin) : 0);
  const pZero = marginEquals(0);
  // No draws in basketball (overtime): spread the tie mass evenly.
  const marginBand = (lo: number, hi: number) => (normCdf((hi + 0.5 - m.margin) / m.sdMargin) - normCdf((lo - 0.5 - m.margin) / m.sdMargin)) / (1 - pZero);

  const base = opts.mainHandicap ?? -Math.round(m.margin * 2) / 2;
  for (const off of [-10, -7.5, -5, -2.5, 2.5, 5, 7.5, 10]) {
    const line = base + off;
    if (line === opts.mainHandicap) continue;
    // Home covers when margin + line > 0, i.e. margin > -line.
    const win = marginAbove(-line);
    const push = marginEquals(-line);
    const { win: w, lose: l } = noPush(win, 1 - win - push);
    if (!sensible([w, l], 0.06)) continue;
    out.push({ code: 'AHA', name: `Handicap ${home} ${signed(line)}`, line, sort: sort++, outcomes: [{ code: '1', label: `${home} ${signed(line)}`, p: w }, { code: '2', label: `${away} ${signed(-line)}`, p: l }] });
  }

  if (m.total != null) {
    const totalOver = (line: number, mean: number, sd: number) => 1 - normCdf((line - mean) / sd);
    const mainT = opts.mainTotal ?? Math.round(m.total) + 0.5;
    for (const off of [-15, -10, -5, 5, 10, 15]) {
      const line = mainT + off;
      const over = totalOver(line, m.total, m.sdTotal);
      if (!sensible([over, 1 - over], 0.06)) continue;
      out.push({ code: 'OUA', name: `Total ${line}`, line, sort: sort++, outcomes: [{ code: 'over', label: `Over ${line}`, p: over }, { code: 'under', label: `Under ${line}`, p: 1 - over }] });
    }
    const sdTeam = m.sdTotal * 0.62;
    for (const [code, team, mean] of [['TTH', home, (m.total + m.margin) / 2], ['TTA', away, (m.total - m.margin) / 2]] as const) {
      const centre = Math.round(mean) + 0.5;
      for (const off of [-5, 0, 5]) {
        const line = centre + off;
        const over = totalOver(line, mean, sdTeam);
        if (!sensible([over, 1 - over], 0.06)) continue;
        out.push({ code, name: `${team} Total ${line}`, line, sort: sort++, outcomes: [{ code: 'over', label: `Over ${line}`, p: over }, { code: 'under', label: `Under ${line}`, p: 1 - over }] });
      }
    }
    out.push({ code: 'OE', name: 'Odd/Even Total', line: null, sort: sort++, outcomes: [{ code: 'odd', label: 'Odd', p: 0.5 }, { code: 'even', label: 'Even', p: 0.5 }] });
  }

  const bands: [number, number | null][] = [[1, 5], [6, 10], [11, 15], [16, 20], [21, null]];
  const wm: DerivedOutcome[] = [];
  for (const [side, team, sign] of [['H', home, 1], ['A', away, -1]] as const) {
    for (const [lo, hi] of bands) {
      const p = sign === 1
        ? (hi == null ? (1 - normCdf((lo - 0.5 - m.margin) / m.sdMargin)) / (1 - pZero) : marginBand(lo, hi))
        : (hi == null ? normCdf((-lo + 0.5 - m.margin) / m.sdMargin) / (1 - pZero) : marginBand(-hi, -lo));
      wm.push({ code: `${side}${lo}${hi == null ? '+' : `-${hi}`}`, label: `${team} by ${lo}${hi == null ? '+' : `-${hi}`}`, p });
    }
  }
  out.push({ code: 'WM', name: 'Winning Margin', line: null, sort: sort++, outcomes: wm });
  return out;
}

/** Fits the basketball normal model from the main handicap / winner price and the total. */
export function fitNormal(
  input: { handicap: number | null; pHandicapHome: number | null; pHome: number; line: number | null; pOver: number | null },
  sd: { margin: number; total: number },
): Extract<ScoreModel, { kind: 'normal' }> {
  // P(margin + L > 0) = p  =>  margin mean = -L + sd * z(p)
  const margin = input.handicap != null && input.pHandicapHome != null
    ? -input.handicap + sd.margin * normInv(input.pHandicapHome)
    : sd.margin * normInv(input.pHome);
  const total = input.line != null && input.pOver != null ? input.line + sd.total * normInv(input.pOver) : null;
  return { kind: 'normal', margin, total, sdMargin: sd.margin, sdTotal: sd.total };
}
