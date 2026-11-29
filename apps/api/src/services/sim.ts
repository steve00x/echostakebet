// Match simulation shared by the live engine and the season-history generator.
// Advances a match between two clock points and emits timeline events and
// (for football) running match statistics.
import { normalRates, poissonRates, type Rng, type SportDef } from '../lib/model.ts';

export interface MatchStats {
  possession: number; // home %, away = 100 - home
  shots: [number, number];
  onTarget: [number, number];
  corners: [number, number];
  fouls: [number, number];
  yellow: [number, number];
  red: [number, number];
}

export interface SimPlayer {
  id: number;
  position: 'GK' | 'DF' | 'MF' | 'FW';
  squad_index: number;
}

export interface SimEvent {
  minute: number;
  type: 'goal' | 'yellow' | 'red' | 'period';
  side: 'home' | 'away' | null;
  playerId: number | null;
  assistId: number | null;
  detail: string | null;
}

export interface SimState {
  homeScore: number;
  awayScore: number;
  stats: MatchStats | null;
}

export const emptyStats = (): MatchStats => ({
  possession: 50, shots: [0, 0], onTarget: [0, 0], corners: [0, 0], fouls: [0, 0], yellow: [0, 0], red: [0, 0],
});

export function samplePoisson(l: number, rng: Rng): number {
  if (l <= 0) return 0;
  const L = Math.exp(-l);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng();
  } while (p > L && k < 60);
  return k - 1;
}

const SCORE_WEIGHT = { GK: 0, DF: 0.12, MF: 0.3, FW: 0.58 };
const ASSIST_WEIGHT = { GK: 0.01, DF: 0.2, MF: 0.5, FW: 0.29 };
const CARD_WEIGHT = { GK: 0.05, DF: 0.45, MF: 0.38, FW: 0.12 };

function pick(players: SimPlayer[], weights: Record<string, number>, rng: Rng, exclude?: number): SimPlayer | null {
  const pool = players.filter((p) => p.squad_index < 11 && p.id !== exclude);
  const total = pool.reduce((n, p) => n + (weights[p.position] ?? 0), 0);
  if (!total) return null;
  let r = rng() * total;
  for (const p of pool) {
    r -= weights[p.position] ?? 0;
    if (r <= 0) return p;
  }
  return pool.at(-1) ?? null;
}

function periodMarks(sport: SportDef): { at: number; label: string }[] {
  if (sport.slug === 'soccer') return [{ at: 45, label: 'Half-time' }];
  if (sport.slug === 'ice-hockey') return [{ at: 20, label: 'End of 1st period' }, { at: 40, label: 'End of 2nd period' }];
  if (sport.slug === 'basketball') return [{ at: 24, label: 'Half-time' }];
  if (sport.slug === 'rugby') return [{ at: 40, label: 'Half-time' }];
  return [];
}

/**
 * Advances play from `from` to `to` (simulated minutes), mutating `state`.
 * Squads are optional; without them goals have no scorer.
 */
export function advance(
  sport: SportDef,
  strength: number,
  state: SimState,
  from: number,
  to: number,
  rng: Rng,
  squads: { home: SimPlayer[]; away: SimPlayer[] } | null,
): SimEvent[] {
  const d = to - from;
  if (d <= 0) return [];
  const events: SimEvent[] = [];
  const minuteIn = () => Math.min(sport.duration, Math.max(1, Math.ceil(from + rng() * d)));

  if (from === 0) events.push({ minute: 0, type: 'period', side: null, playerId: null, assistId: null, detail: 'Kick-off' });

  if (sport.model === 'poisson') {
    const r = poissonRates(sport, strength);
    for (const side of ['home', 'away'] as const) {
      const goals = samplePoisson(((side === 'home' ? r.home : r.away) / sport.duration) * d, rng);
      for (let g = 0; g < goals; g++) {
        const team = squads?.[side] ?? [];
        const scorer = pick(team, SCORE_WEIGHT, rng);
        const assist = scorer && rng() < 0.72 ? pick(team, ASSIST_WEIGHT, rng, scorer.id) : null;
        if (side === 'home') state.homeScore++;
        else state.awayScore++;
        events.push({ minute: minuteIn(), type: 'goal', side, playerId: scorer?.id ?? null, assistId: assist?.id ?? null, detail: null });
        if (state.stats) {
          const i = side === 'home' ? 0 : 1;
          state.stats.shots[i]++;
          state.stats.onTarget[i]++;
        }
      }
    }
  } else {
    const r = normalRates(sport, strength);
    state.homeScore += samplePoisson(r.home * d, rng);
    state.awayScore += samplePoisson(r.away * d, rng);
  }

  // Football statistics and discipline.
  if (state.stats && sport.slug === 'soccer') {
    const s = state.stats;
    const tilt = Math.exp(0.35 * strength);
    const per = d / 90;
    const shots: [number, number] = [samplePoisson(10.5 * tilt * per, rng), samplePoisson((10.5 / tilt) * per, rng)];
    for (const i of [0, 1] as const) {
      s.shots[i] += shots[i];
      for (let k = 0; k < shots[i]; k++) if (rng() < 0.3) s.onTarget[i]++;
      s.corners[i] += samplePoisson(5 * (i === 0 ? tilt : 1 / tilt) * per, rng);
      s.fouls[i] += samplePoisson(11 * per, rng);
    }
    const target = Math.max(32, Math.min(68, 50 + 9 * strength));
    s.possession = Math.round(Math.max(25, Math.min(75, s.possession + (target - s.possession) * Math.min(1, 0.15 * d) + (rng() - 0.5) * 4)));
    for (const side of ['home', 'away'] as const) {
      const i = side === 'home' ? 0 : 1;
      const yellows = samplePoisson(1.9 * per, rng);
      for (let k = 0; k < yellows; k++) {
        const p = pick(squads?.[side] ?? [], CARD_WEIGHT, rng);
        s.yellow[i]++;
        events.push({ minute: minuteIn(), type: 'yellow', side, playerId: p?.id ?? null, assistId: null, detail: null });
      }
      if (rng() < 0.06 * per) {
        const p = pick(squads?.[side] ?? [], CARD_WEIGHT, rng);
        s.red[i]++;
        events.push({ minute: minuteIn(), type: 'red', side, playerId: p?.id ?? null, assistId: null, detail: null });
      }
    }
  }

  for (const m of periodMarks(sport)) {
    if (from < m.at && to >= m.at) events.push({ minute: m.at, type: 'period', side: null, playerId: null, assistId: null, detail: m.label });
  }
  return events.sort((a, b) => a.minute - b.minute);
}

/** Two-way sports cannot end level: a coin-flip "overtime" decides it. */
export function breakTie(sport: SportDef, state: SimState, rng: Rng): void {
  if (sport.model === 'normal' && state.homeScore === state.awayScore) {
    if (rng() < 0.5) state.homeScore++;
    else state.awayScore++;
  }
}

export const fullTimeEvent = (sport: SportDef): SimEvent => ({
  minute: sport.duration, type: 'period', side: null, playerId: null, assistId: null, detail: 'Full-time',
});
