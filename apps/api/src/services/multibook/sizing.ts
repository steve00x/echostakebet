// Stake sizing: how much each bet gets.
//
//  - fixed: the bookmaker's own stake if set, otherwise the default stake (as before);
//  - kelly: a fraction of the Kelly stake for value bets, from the bet's edge against the fair odds:
//      f = (odds × p − 1) / (odds − 1), with p = 1 / fair odds; stake = bankroll × fraction × f.
//    Full Kelly swings far too much for estimated edges, so a quarter is the default. Banker bets have no
//    edge estimate and keep the fixed stake.
// Then, for every method:
//  - never more than maxStakePct of the bankroll on one bet, nor more than a bookmaker's own stake if set;
//  - the backtest's advice (learn.ts), when turned on: leave a bet out, or stake ×1.5 where the edge held;
//  - fitted to the money actually in each account (fresh balances only): a bet is lowered to what's left
//    and surebet legs are scaled down together, so every result still returns the same; bets at the same
//    bookmaker add up;
//  - whole shillings, and nothing under the minimum stake.
import type { BetOrder, Pick, StrategyResult } from './strategy.ts';
import type { BotSettings, UserBook } from './service.ts';
import { BALANCE_FRESH_MS } from './money.ts';
import { adviceFor, type LearnProfile } from './learn.ts';

export interface StakingSettings {
  method: 'fixed' | 'kelly'; kellyFraction: number; bankrollKes: number; maxStakePct: number; minStakeKes: number;
  fitBalances: boolean; useLearning: boolean;
}
export const DEFAULT_STAKING: StakingSettings = { method: 'fixed', kellyFraction: 0.25, bankrollKes: 0, maxStakePct: 5, minStakeKes: 10, fitBalances: true, useLearning: false };

const kes = (x: number) => `KES ${Math.round(x).toLocaleString('en-KE')}`;

/** Money in each account, from balances read within the last hour (others are unknown: not limited). */
export function walletOf(balances: Map<string, { balanceKes: number; readAt: number }>, now: number): Map<string, number> {
  const w = new Map<string, number>();
  for (const [id, b] of balances) if (now - b.readAt <= BALANCE_FRESH_MS) w.set(id, Math.max(0, b.balanceKes));
  return w;
}

/** The bankroll Kelly works from: the user's own figure, or what's in their bookmakers now. */
export function bankrollOf(s: BotSettings, books: UserBook[], wallet: Map<string, number>): { kes: number | null; from: 'setting' | 'balances' | null } {
  if (s.staking.bankrollKes > 0) return { kes: s.staking.bankrollKes, from: 'setting' };
  const ids = books.filter((b) => b.role === 'betting' && b.enabled && wallet.has(b.id)).map((b) => b.id);
  if (!ids.length) return { kes: null, from: null };
  return { kes: ids.reduce((a, id) => a + wallet.get(id)!, 0), from: 'balances' };
}

export interface SizedBet extends BetOrder { why: string[] }
export interface Skipped { match: string; pick: string; bookId: string; why: string }
export interface SizingResult { bets: SizedBet[]; skipped: Skipped[]; bankroll: { kes: number | null; from: 'setting' | 'balances' | null }; method: string }

/** Stakes for a scan's picks (value or banker); arb legs keep their split. Balances are fitted later. */
export function sizeScan(result: StrategyResult, s: BotSettings, books: UserBook[], wallet: Map<string, number>, profile: LearnProfile | null): SizingResult {
  const st = s.staking;
  const bankroll = bankrollOf(s, books, wallet);
  const byId = new Map(books.map((b) => [b.id, b]));
  const skipped: Skipped[] = [];
  const common = (x: Pick | Extract<StrategyResult, { mode: 'arb' }>['arbs'][number]) => ({ home: x.home, away: x.away, league: x.league, startTime: x.startTime,
    marketKey: x.marketKey, marketType: x.marketType, period: x.period, line: x.line, ...(x.sport ? { sport: x.sport } : {}) });
  if (result.mode === 'arb') {
    const bets = result.arbs.flatMap((a) => a.legs.map((l) => ({ pickId: `${a.arbId}:${l.outcome}`, groupId: a.arbId, bookId: l.bookId,
      stakeKes: l.stakeKes, minOdds: l.odds, outcome: l.outcome, odds: l.odds, ...common(a),
      // A leg priced from an equivalent market is bet on that market (where the price really is).
      ...(l.via ? { marketKey: l.via.marketKey, marketType: l.via.marketType, line: l.via.line, outcome: l.via.outcome } : {}),
      why: [l.via ? `surebet split of ${kes(a.totalStakeKes)}; bet as ${l.via.marketType.toUpperCase()} ${l.via.outcome}` : `surebet split of ${kes(a.totalStakeKes)}`] })));
    return { bets, skipped, bankroll, method: 'surebet' };
  }
  const bets: SizedBet[] = [];
  for (const p of result.picks) {
    const why: string[] = [];
    const own = byId.get(p.bookId)?.stakeOverrideKes ?? null;
    let stake = own ?? s.defaultStakeKes;
    const match = `${p.home} v ${p.away}`;
    if (st.method === 'kelly' && p.fairOdds && bankroll.kes) {
      const prob = 1 / p.fairOdds;
      const f = (p.odds * prob - 1) / (p.odds - 1);
      if (f <= 0) { skipped.push({ match, pick: p.outcome, bookId: p.bookId, why: 'no edge left at these odds' }); continue; }
      stake = bankroll.kes * st.kellyFraction * f;
      why.push(`Kelly ×${st.kellyFraction}: ${(st.kellyFraction * f * 100).toFixed(1)}% of ${kes(bankroll.kes)} (edge ${((p.odds * prob - 1) * 100).toFixed(1)}%)`);
      if (own !== null && stake > own) { stake = own; why.push(`capped at your ${kes(own)} for this bookmaker`); }
    } else {
      why.push(own !== null ? `your stake for this bookmaker` : `default stake`);
      if (st.method === 'kelly') why.push(p.fairOdds ? 'Kelly needs a bankroll: set one, or let the agent read your balances' : 'banker bets have no edge estimate: fixed stake');
    }
    if (st.useLearning) {
      const a = adviceFor(profile, { league: p.league, marketType: p.marketType, odds: p.odds, bookId: p.bookId });
      if (a.multiplier === 0) { skipped.push({ match, pick: p.outcome, bookId: p.bookId, why: a.why! }); continue; }
      if (a.multiplier !== 1) { stake *= a.multiplier; why.push(a.why!); }
    }
    if (bankroll.kes && stake > (bankroll.kes * st.maxStakePct) / 100) {
      stake = (bankroll.kes * st.maxStakePct) / 100;
      why.push(`capped at ${st.maxStakePct}% of the bankroll`);
    }
    stake = Math.floor(stake);
    if (stake < st.minStakeKes) { skipped.push({ match, pick: p.outcome, bookId: p.bookId, why: `stake ${kes(stake)} is under your minimum of ${kes(st.minStakeKes)}` }); continue; }
    bets.push({ pickId: p.pickId, groupId: p.pickId, bookId: p.bookId, stakeKes: stake, minOdds: p.odds, outcome: p.outcome, odds: p.odds, ...common(p), why });
  }
  return { bets, skipped, bankroll, method: st.method };
}

/**
 * Fits bets to the money in each account, in order, so bets at the same bookmaker add up. A single bet is
 * lowered to what's left; a group (surebet legs) is scaled down together. `wallet` is used up as it goes.
 */
export function fitToBalances<T extends BetOrder & { why?: string[] }>(bets: T[], wallet: Map<string, number>, minStakeKes: number, names: (id: string) => string = (x) => x): { bets: T[]; skipped: Skipped[] } {
  const groups = new Map<string, T[]>();
  for (const b of bets) (groups.get(b.groupId) ?? groups.set(b.groupId, []).get(b.groupId)!).push(b);
  const out: T[] = [];
  const skipped: Skipped[] = [];
  for (const legs of groups.values()) {
    const need = new Map<string, number>();
    for (const l of legs) need.set(l.bookId, (need.get(l.bookId) ?? 0) + l.stakeKes);
    let scale = 1;
    for (const [id, n] of need) if (wallet.has(id) && n > 0) scale = Math.min(scale, wallet.get(id)! / n);
    const sized = legs.map((l) => ({ ...l, stakeKes: scale < 1 ? Math.floor(l.stakeKes * scale) : l.stakeKes }));
    const short = sized.find((l) => l.stakeKes < minStakeKes);
    const first = legs[0]!;
    if (short) {
      skipped.push({ match: `${first.home} v ${first.away}`, pick: legs.length > 1 ? 'surebet' : first.outcome, bookId: short.bookId,
        why: `not enough money at ${names(short.bookId)}: KES ${Math.floor(wallet.get(short.bookId) ?? 0).toLocaleString('en-KE')} left` });
      continue;
    }
    if (scale < 1) {
      const note = legs.length > 1 ? `scaled to ${Math.round(scale * 100)}% to fit your balances` : `lowered to the money left at ${names(first.bookId)}`;
      for (const l of sized) l.why = [...(l.why ?? []), note];
    }
    for (const l of sized) if (wallet.has(l.bookId)) wallet.set(l.bookId, wallet.get(l.bookId)! - l.stakeKes);
    out.push(...sized);
  }
  return { bets: out, skipped };
}
