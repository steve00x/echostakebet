import { describe, expect, it } from 'vitest';
import { isWinner, priceOdds, probabilities, simulateScoring, sportBySlug } from '../src/lib/model.ts';
import { combineOdds, computePayout } from '../../../packages/shared/money.ts';
import { normalizeKenyanPhone, maskPhone } from '../../../packages/shared/phone.ts';
import { crashPointFromSeed, seedHash } from '../src/services/crash.ts';
import { multiplierAt, msForMultiplier } from '../../../packages/shared/crash.ts';
import { seededRng } from './helpers.ts';

describe('money', () => {
  it('splits excise out of the stake and taxes only winnings', () => {
    const p = computePayout(10_000, 2.5); // KES 100 at 2.50
    expect(p.netStake).toBe(8889); // 100 / 1.125
    expect(p.excise).toBe(1111);
    expect(p.gross).toBe(22223);
    expect(p.winnings).toBe(22223 - 8889);
    expect(p.wht).toBe(Math.round((22223 - 8889) * 0.2));
    expect(p.payout).toBe(p.gross - p.wht);
  });

  it('caps the payout', () => {
    expect(computePayout(10_000_000, 1000).gross).toBe(1_000_000_00);
  });

  it('combines odds to two decimals', () => {
    expect(combineOdds([1.5, 2.1, 1.33])).toBe(4.19);
  });
});

describe('phone', () => {
  it('normalises Kenyan formats', () => {
    for (const v of ['0712345678', '+254712345678', '254712345678', '712345678', '0712 345 678']) {
      expect(normalizeKenyanPhone(v)).toBe('254712345678');
    }
    expect(normalizeKenyanPhone('0112345678')).toBe('254112345678');
    expect(normalizeKenyanPhone('0812345678')).toBeNull();
    expect(normalizeKenyanPhone('12345')).toBeNull();
    expect(maskPhone('254712345678')).toBe('071****678');
  });
});

describe('odds model', () => {
  const soccer = sportBySlug('soccer')!;
  const basketball = sportBySlug('basketball')!;

  it('produces coherent pre-match probabilities', () => {
    const p = probabilities(soccer, { strength: 0.3, homeScore: 0, awayScore: 0, clock: 0 }, { OU: 2.5 });
    expect(p['1X2:1']! + p['1X2:X']! + p['1X2:2']!).toBeCloseTo(1, 6);
    expect(p['1X2:1']!).toBeGreaterThan(p['1X2:2']!);
    expect(p['OU:over']! + p['OU:under']!).toBeCloseTo(1, 6);
  });

  it('converges to the result as the clock runs out', () => {
    const p = probabilities(soccer, { strength: 0, homeScore: 2, awayScore: 0, clock: 89.9 }, { OU: 2.5 });
    expect(p['1X2:1']!).toBeGreaterThan(0.99);
    expect(priceOdds(p['1X2:1']!)).toBeNull(); // decided outcomes are suspended
    const b = probabilities(basketball, { strength: 0, homeScore: 100, awayScore: 80, clock: 47.5 }, { TOTAL: 216.5 });
    expect(b['WIN:1']!).toBeGreaterThan(0.99);
  });

  it('prices with a margin and within bounds', () => {
    expect(priceOdds(0.5)).toBe(1.89);
    expect(priceOdds(0.005)).toBeNull();
    expect(priceOdds(0.011)).toBe(85.76);
  });

  it('grades markets', () => {
    expect(isWinner('1X2', '1', null, 2, 1)).toBe(true);
    expect(isWinner('1X2', 'X', null, 1, 1)).toBe(true);
    expect(isWinner('DC', 'X2', null, 0, 1)).toBe(true);
    expect(isWinner('OU', 'over', 2.5, 2, 1)).toBe(true);
    expect(isWinner('OU', 'under', 2.5, 2, 1)).toBe(false);
    expect(isWinner('BTTS', 'yes', null, 1, 0)).toBe(false);
    expect(isWinner('TOTAL', 'under', 216.5, 100, 100)).toBe(true);
  });

  it('simulates plausible soccer scores', () => {
    const rng = seededRng(7);
    let goals = 0;
    for (let i = 0; i < 2000; i++) {
      const s = simulateScoring(soccer, 0, 90, rng);
      goals += s.home + s.away;
    }
    expect(goals / 2000).toBeGreaterThan(2.3);
    expect(goals / 2000).toBeLessThan(3.1);
  });
});

describe('crash fairness', () => {
  it('derives a deterministic crash point from the seed', () => {
    const seed = 'a'.repeat(64);
    expect(crashPointFromSeed(seed)).toBe(crashPointFromSeed(seed));
    expect(seedHash(seed)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('has roughly a 3% house edge', () => {
    let survived2x = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) if (crashPointFromSeed(`seed-${i}`) > 2) survived2x++;
    // P(crash > 2) = 0.97 / 2 = 0.485
    expect(survived2x / N).toBeGreaterThan(0.46);
    expect(survived2x / N).toBeLessThan(0.51);
  });

  it('inverts the multiplier curve', () => {
    expect(multiplierAt(0)).toBe(1);
    expect(multiplierAt(msForMultiplier(2) + 1)).toBe(2);
  });
});
