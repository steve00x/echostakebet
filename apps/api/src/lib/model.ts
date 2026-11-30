// Pricing + simulation model for fictional matches.
// Poisson sports (soccer, hockey) price from a goal-distribution matrix;
// "normal" sports (basketball, tennis, rugby) use a normal approximation of
// the remaining score difference / total.

export type Rng = () => number;

export interface SportDef {
  slug: string;
  name: string;
  model: 'poisson' | 'normal';
  /** Simulated minutes in a match. */
  duration: number;
  /** poisson: expected total goals. normal: points per minute per team. */
  base: number;
  /** Fixed totals line for poisson sports. */
  totalLine?: number;
}

export const SPORTS: SportDef[] = [
  { slug: 'soccer', name: 'Soccer', model: 'poisson', duration: 90, base: 2.7, totalLine: 2.5 },
  { slug: 'basketball', name: 'Basketball', model: 'normal', duration: 48, base: 2.25 },
  { slug: 'tennis', name: 'Tennis', model: 'normal', duration: 90, base: 0.13 },
  { slug: 'ice-hockey', name: 'Ice Hockey', model: 'poisson', duration: 60, base: 5.6, totalLine: 5.5 },
  { slug: 'rugby', name: 'Rugby', model: 'normal', duration: 80, base: 0.3 },
];

export const sportBySlug = (slug: string) => SPORTS.find((s) => s.slug === slug);

export interface MarketTemplate {
  code: string;
  name: string;
  line: number | null;
  outcomes: { code: string; label: string }[];
}

export function marketTemplates(sport: SportDef): MarketTemplate[] {
  if (sport.model === 'poisson') {
    const line = sport.totalLine ?? 2.5;
    return [
      { code: '1X2', name: '1X2', line: null, outcomes: [{ code: '1', label: '1' }, { code: 'X', label: 'X' }, { code: '2', label: '2' }] },
      { code: 'DC', name: 'Double Chance', line: null, outcomes: [{ code: '1X', label: '1X' }, { code: '12', label: '12' }, { code: 'X2', label: 'X2' }] },
      { code: 'OU', name: `Total Goals ${line}`, line, outcomes: [{ code: 'over', label: `Over ${line}` }, { code: 'under', label: `Under ${line}` }] },
      { code: 'BTTS', name: 'Both Teams To Score', line: null, outcomes: [{ code: 'yes', label: 'Yes' }, { code: 'no', label: 'No' }] },
    ];
  }
  const expTotal = sport.base * 2 * sport.duration;
  const line = Math.floor(expTotal) + 0.5;
  return [
    { code: 'WIN', name: 'Winner', line: null, outcomes: [{ code: '1', label: '1' }, { code: '2', label: '2' }] },
    { code: 'TOTAL', name: `Total ${line}`, line, outcomes: [{ code: 'over', label: `Over ${line}` }, { code: 'under', label: `Under ${line}` }] },
  ];
}

export interface MatchState {
  strength: number;
  homeScore: number;
  awayScore: number;
  clock: number;
}

const poissonPmf = (k: number, l: number) => {
  let p = Math.exp(-l);
  for (let i = 1; i <= k; i++) p *= l / i;
  return p;
};

// Abramowitz-Stegun approximation of the standard normal CDF.
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export function poissonRates(sport: SportDef, strength: number) {
  const half = sport.base / 2;
  return { home: half * Math.exp(0.45 * strength), away: half * Math.exp(-0.45 * strength) };
}

export function normalRates(sport: SportDef, strength: number) {
  return { home: sport.base * (1 + 0.12 * strength), away: sport.base * (1 - 0.12 * strength) };
}

/** Probability per "MARKET:outcome" key given the current state. */
export function probabilities(sport: SportDef, s: MatchState, lines: Record<string, number | null>): Record<string, number> {
  const remainingFrac = Math.max(0, sport.duration - s.clock) / sport.duration;
  if (sport.model === 'poisson') {
    const r = poissonRates(sport, s.strength);
    const lh = r.home * remainingFrac;
    const la = r.away * remainingFrac;
    const line = lines.OU ?? sport.totalLine ?? 2.5;
    const MAX = 12;
    const ph = Array.from({ length: MAX + 1 }, (_, k) => poissonPmf(k, lh));
    const pa = Array.from({ length: MAX + 1 }, (_, k) => poissonPmf(k, la));
    let p1 = 0, pX = 0, p2 = 0, over = 0, btts = 0, total = 0;
    for (let i = 0; i <= MAX; i++) {
      for (let j = 0; j <= MAX; j++) {
        const p = ph[i]! * pa[j]!;
        const h = s.homeScore + i;
        const a = s.awayScore + j;
        total += p;
        if (h > a) p1 += p; else if (h === a) pX += p; else p2 += p;
        if (h + a > line) over += p;
        if (h > 0 && a > 0) btts += p;
      }
    }
    p1 /= total; pX /= total; p2 /= total; over /= total; btts /= total;
    return {
      '1X2:1': p1, '1X2:X': pX, '1X2:2': p2,
      'DC:1X': p1 + pX, 'DC:12': p1 + p2, 'DC:X2': pX + p2,
      'OU:over': over, 'OU:under': 1 - over,
      'BTTS:yes': btts, 'BTTS:no': 1 - btts,
    };
  }
  const r = normalRates(sport, s.strength);
  const remaining = Math.max(0, sport.duration - s.clock);
  const variance = (r.home + r.away) * remaining;
  const meanDiff = s.homeScore - s.awayScore + (r.home - r.away) * remaining;
  const sd = Math.sqrt(variance);
  // Ties are broken by a coin-flip "overtime", so P(tie) splits evenly.
  const pHome = sd < 1e-6 ? (meanDiff > 0 ? 1 : meanDiff < 0 ? 0 : 0.5) : normCdf(meanDiff / sd);
  const line = lines.TOTAL ?? 0;
  const expTotal = s.homeScore + s.awayScore + (r.home + r.away) * remaining;
  const pOver = sd < 1e-6 ? (expTotal > line ? 1 : 0) : 1 - normCdf((line - expTotal) / sd);
  return { 'WIN:1': pHome, 'WIN:2': 1 - pHome, 'TOTAL:over': pOver, 'TOTAL:under': 1 - pOver };
}

export const MARGIN = 0.06;

/** Converts a probability to decimal odds, or null when the outcome is (nearly) decided. */
export function priceOdds(p: number, margin = MARGIN): number | null {
  if (!(p > 0.01 && p < 0.985)) return null;
  const o = 1 / (p * (1 + margin));
  return Math.min(100, Math.max(1.01, Math.round(o * 100) / 100));
}

export type Grade = 'won' | 'lost' | 'void';

/**
 * Grades an outcome from the final score. Every supported market can be settled
 * from the final score alone. Pushes (exact whole-number lines, a draw in
 * Draw No Bet, a level two-way "Winner") are void and the stake is returned.
 */
export function grade(market: string, outcome: string, line: number | null, h: number, a: number): Grade {
  const r = (won: boolean): Grade => (won ? 'won' : 'lost');
  switch (market) {
    case '1X2':
      return r(outcome === '1' ? h > a : outcome === '2' ? h < a : h === a);
    case 'WIN':
      return h === a ? 'void' : r(outcome === '1' ? h > a : h < a);
    case 'DNB':
      return h === a ? 'void' : r(outcome === '1' ? h > a : h < a);
    case 'DC':
      return r(outcome === '1X' ? h >= a : outcome === '12' ? h !== a : h <= a);
    case 'OU':
    case 'OUA':
    case 'TOTAL': {
      const total = h + a;
      const l = line ?? 0;
      return total === l ? 'void' : r(outcome === 'over' ? total > l : total < l);
    }
    case 'AH':
    case 'AHA': {
      // Line is the home handicap: home covers when (h - a) + line > 0.
      const adj = h - a + (line ?? 0);
      return adj === 0 ? 'void' : r(outcome === '1' ? adj > 0 : adj < 0);
    }
    case 'BTTS':
      return r(outcome === 'yes' ? h > 0 && a > 0 : !(h > 0 && a > 0));
    case 'TTH':
    case 'TTA': {
      const goals = market === 'TTH' ? h : a;
      const l = line ?? 0;
      return goals === l ? 'void' : r(outcome === 'over' ? goals > l : goals < l);
    }
    case 'EXG': {
      // Codes "0".."n-1" are exact; "n+" means n or more.
      const total = h + a;
      return r(outcome.endsWith('+') ? total >= Number.parseInt(outcome, 10) : total === Number(outcome));
    }
    case 'OE':
      return r(outcome === 'odd' ? (h + a) % 2 === 1 : (h + a) % 2 === 0);
    case 'CSH':
      return r(outcome === 'yes' ? a === 0 : a > 0);
    case 'CSA':
      return r(outcome === 'yes' ? h === 0 : h > 0);
    case 'CS': {
      // Line is the grid size: "other" wins when either side scored more than it.
      if (outcome === 'other') return r(h > (line ?? 4) || a > (line ?? 4));
      return r(outcome === `${h}-${a}`);
    }
    case 'WM': {
      if (outcome === 'D') return r(h === a);
      const m = /^([HA])(\d+)(?:-(\d+)|(\+))?$/.exec(outcome);
      if (!m) return 'lost';
      const margin = m[1] === 'H' ? h - a : a - h;
      const lo = Number(m[2]);
      if (m[4]) return r(margin >= lo); // "3+", "21+"
      if (m[3]) return r(margin >= lo && margin <= Number(m[3])); // band "1-5"
      return r(margin === lo); // exact "1", "2"
    }
    case 'RBTTS': {
      const res = outcome[0];
      const yes = outcome[1] === 'y';
      const resultOk = res === '1' ? h > a : res === '2' ? h < a : h === a;
      return r(resultOk && (h > 0 && a > 0) === yes);
    }
    default:
      return 'lost';
  }
}

/** Whether an outcome won, given the final score. */
export const isWinner = (market: string, outcome: string, line: number | null, h: number, a: number): boolean =>
  grade(market, outcome, line, h, a) === 'won';

function samplePoisson(l: number, rng: Rng): number {
  const L = Math.exp(-l);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng();
  } while (p > L && k < 50);
  return k - 1;
}

/** Simulates scoring over `dMinutes` of play. */
export function simulateScoring(sport: SportDef, strength: number, dMinutes: number, rng: Rng) {
  if (dMinutes <= 0) return { home: 0, away: 0 };
  if (sport.model === 'poisson') {
    const r = poissonRates(sport, strength);
    return {
      home: samplePoisson((r.home / sport.duration) * dMinutes, rng),
      away: samplePoisson((r.away / sport.duration) * dMinutes, rng),
    };
  }
  const r = normalRates(sport, strength);
  return { home: samplePoisson(r.home * dMinutes, rng), away: samplePoisson(r.away * dMinutes, rng) };
}

export function randomStrength(rng: Rng): number {
  // Skewed slightly towards home advantage.
  return (rng() + rng() - 1) * 1.6 + 0.15;
}
