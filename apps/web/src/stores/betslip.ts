import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { ApiError, get, newIdempotencyKey, post } from '@/api/client';
import type { Bet, FreeBet } from '@/api/types';
import { combineOdds, computePayout, toCents } from '@shared/money';
import { load, save } from '@/utils/storage';
import { useLive } from './live';
import { useUi } from './ui';

export interface Selection {
  outcomeId: number;
  matchId: number;
  home: string;
  away: string;
  market: string;
  pick: string;
  /** Odds the user has seen and accepted. */
  odds: number;
  startTime: number;
}

const KEY = 'echostake-betslip';

export const useBetslip = defineStore('betslip', () => {
  const saved = load<{ selections: Selection[]; stake: number; acceptAny: boolean }>(KEY, { selections: [], stake: 100, acceptAny: false });
  const selections = ref<Selection[]>(Array.isArray(saved.selections) ? saved.selections : []);
  const stake = ref<number>(Number(saved.stake) || 100);
  const acceptAny = ref<boolean>(!!saved.acceptAny);
  const placing = ref(false);
  const error = ref<string | null>(null);
  const unavailable = ref<Set<number>>(new Set());
  const lastBet = ref<Bet | null>(null);
  let idemKey = newIdempotencyKey();
  /** The player's unused free bets, and the one chosen as this bet's stake (if any). */
  const freeBets = ref<FreeBet[]>([]);
  const freeBetId = ref<number | null>(null);
  const freeBet = computed(() => freeBets.value.find((f) => f.id === freeBetId.value) ?? null);

  async function loadFreeBets() {
    try {
      freeBets.value = (await get<{ active: FreeBet[] }>('/bonuses')).active;
      if (freeBetId.value && !freeBet.value) freeBetId.value = null;
    } catch {
      freeBets.value = [];
      freeBetId.value = null;
    }
  }

  const live = useLive();

  watch([selections, stake, acceptAny, freeBetId], () => {
    save(KEY, { selections: selections.value, stake: stake.value, acceptAny: acceptAny.value });
    idemKey = newIdempotencyKey();
    error.value = null;
  }, { deep: true });

  const items = computed(() =>
    selections.value.map((s) => {
      const l = live.outcomes.get(s.outcomeId);
      const current = l?.odds ?? s.odds;
      const status = unavailable.value.has(s.outcomeId) ? 'suspended' : l?.status ?? 'active';
      return { ...s, current, status, changed: Math.abs(current - s.odds) > 0.001, dir: current > s.odds ? 'up' : current < s.odds ? 'down' : null };
    }),
  );

  const count = computed(() => selections.value.length);
  const totalOdds = computed(() => combineOdds(items.value.map((i) => i.current)));
  const hasChanges = computed(() => items.value.some((i) => i.changed));
  const hasUnavailable = computed(() => items.value.some((i) => i.status !== 'active'));
  const breakdown = computed(() => {
    const tax = useUi().config.tax;
    const fb = freeBet.value;
    if (!fb) return { ...computePayout(toCents(stake.value || 0), count.value ? totalOdds.value : 0, tax), free: false };
    // A free bet pays the winnings only (the stake was ours) and has no excise.
    const gross = Math.round(fb.amount * (count.value ? totalOdds.value : 0));
    const winnings = Math.max(0, gross - fb.amount);
    const wht = Math.round(winnings * tax.wht);
    return { stake: fb.amount, excise: 0, netStake: fb.amount, gross, winnings, wht, payout: winnings - wht, free: true };
  });

  const isSelected = (outcomeId: number) => selections.value.some((s) => s.outcomeId === outcomeId);

  /** Adds a selection, replacing any other pick from the same match; removes it if already selected. */
  function toggle(sel: Selection) {
    if (isSelected(sel.outcomeId)) {
      remove(sel.outcomeId);
      return;
    }
    const ui = useUi();
    const rest = selections.value.filter((s) => s.matchId !== sel.matchId);
    if (rest.length >= ui.config.stake.maxSelections) {
      ui.toast(`Maximum ${ui.config.stake.maxSelections} selections`, 'error');
      return;
    }
    selections.value = [...rest, sel];
  }

  function remove(outcomeId: number) {
    selections.value = selections.value.filter((s) => s.outcomeId !== outcomeId);
    unavailable.value.delete(outcomeId);
  }

  function clear() {
    selections.value = [];
    unavailable.value = new Set();
  }

  function acceptChanges() {
    selections.value = items.value.map(({ outcomeId, matchId, home, away, market, pick, current, startTime }) => ({
      outcomeId, matchId, home, away, market, pick, odds: current, startTime,
    }));
  }

  function removeUnavailable() {
    const ok = new Set(items.value.filter((i) => i.status === 'active').map((i) => i.outcomeId));
    selections.value = selections.value.filter((s) => ok.has(s.outcomeId));
    unavailable.value = new Set();
  }

  async function place(): Promise<{ bet: Bet; balance: number } | null> {
    if (placing.value || !count.value) return null;
    placing.value = true;
    error.value = null;
    try {
      const r = await post<{ bet: Bet; balance: number }>('/bets', {
        selections: selections.value.map((s) => ({ outcomeId: s.outcomeId, odds: s.odds })),
        stake: freeBet.value ? freeBet.value.amount / 100 : stake.value,
        acceptOddsChanges: acceptAny.value,
        idempotencyKey: idemKey,
        freeBetId: freeBetId.value,
      });
      lastBet.value = r.bet;
      if (freeBetId.value) {
        freeBetId.value = null;
        void loadFreeBets();
      }
      clear();
      return r;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ODDS_CHANGED') {
        const changes = (e.details as { changes: { outcomeId: number; odds: number }[] }).changes;
        for (const c of changes) live.setOdds(c.outcomeId, c.odds);
      }
      if (e instanceof ApiError && e.code === 'SELECTION_UNAVAILABLE') {
        unavailable.value = new Set((e.details as { outcomeIds: number[] }).outcomeIds);
      }
      error.value = e instanceof Error ? e.message : 'Could not place bet';
      throw e;
    } finally {
      placing.value = false;
    }
  }

  /** A code for the selections in the slip (before betting). */
  async function shareCode(): Promise<string> {
    return (await post<{ code: string }>('/share', { outcomeIds: selections.value.map((s) => s.outcomeId) })).code;
  }
  /** A code for a bet already placed (the same one every time). */
  async function shareBet(betId: number): Promise<string> {
    return (await post<{ code: string }>(`/bets/${betId}/share`)).code;
  }

  async function share(): Promise<string> {
    const { code } = await post<{ code: string }>('/share', { outcomeIds: selections.value.map((s) => s.outcomeId) });
    return `${location.origin}/share/${code}`;
  }

  async function loadShared(code: string): Promise<number> {
    const r = await get<{ selections: { outcomeId: number; matchId: number; home: string; away: string; market: string; pick: string; odds: number; available: boolean }[] }>(`/share/${encodeURIComponent(code)}`);
    const usable = r.selections.filter((s) => s.available);
    selections.value = usable.map((s) => ({ outcomeId: s.outcomeId, matchId: s.matchId, home: s.home, away: s.away, market: s.market, pick: s.pick, odds: s.odds, startTime: 0 }));
    return usable.length;
  }

  return {
    selections, stake, acceptAny, placing, error, lastBet, items, count, totalOdds, hasChanges, hasUnavailable, breakdown,
    freeBets, freeBetId, freeBet, loadFreeBets,
    isSelected, toggle, remove, clear, acceptChanges, removeUnavailable, place, share, shareCode, shareBet, loadShared,
  };
});
