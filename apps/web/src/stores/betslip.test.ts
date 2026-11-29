import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useBetslip, type Selection } from './betslip';
import { useLive } from './live';
import { kickoff, countdown } from '@/utils/format';

const sel = (outcomeId: number, matchId: number, odds: number): Selection => ({
  outcomeId, matchId, odds, home: 'A', away: 'B', market: '1X2', pick: '1', startTime: 0,
});

describe('betslip store', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('toggles selections and keeps one pick per match', () => {
    const slip = useBetslip();
    slip.toggle(sel(1, 10, 2));
    slip.toggle(sel(2, 11, 1.5));
    expect(slip.count).toBe(2);
    slip.toggle(sel(3, 10, 3.1)); // same match replaces
    expect(slip.selections.map((s) => s.outcomeId)).toEqual([2, 3]);
    slip.toggle(sel(2, 11, 1.5)); // toggle off
    expect(slip.count).toBe(1);
  });

  it('computes total odds and payout with tax', () => {
    const slip = useBetslip();
    slip.toggle(sel(1, 10, 2));
    slip.toggle(sel(2, 11, 1.5));
    slip.stake = 100;
    expect(slip.totalOdds).toBe(3);
    expect(slip.breakdown.netStake).toBe(8889);
    expect(slip.breakdown.payout).toBe(26667 - Math.round((26667 - 8889) * 0.2));
  });

  it('detects odds changes from live updates and accepts them', () => {
    const slip = useBetslip();
    const live = useLive();
    slip.toggle(sel(1, 10, 2));
    live.setOdds(1, 2.4);
    expect(slip.hasChanges).toBe(true);
    expect(slip.items[0]!.dir).toBe('up');
    slip.acceptChanges();
    expect(slip.hasChanges).toBe(false);
    expect(slip.selections[0]!.odds).toBe(2.4);
  });
});

describe('format', () => {
  it('formats kickoff and countdowns', () => {
    const now = Date.UTC(2026, 0, 10, 9, 0); // 12:00 Nairobi
    expect(kickoff(now + 3600_000, now)).toBe('Today 13:00');
    expect(kickoff(now + 86_400_000, now)).toBe('Tomorrow 12:00');
    expect(countdown(65_000)).toBe('1m 05s');
    expect(countdown(0)).toBe('Closed');
  });
});
