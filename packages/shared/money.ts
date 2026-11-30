// Shared money / tax maths. All amounts are integer cents (KES * 100).
export interface TaxRates {
  /** Excise duty on stake (stake includes the duty). */
  excise: number;
  /** Withholding tax on net winnings. */
  wht: number;
}

// Demo defaults; real rates are set by regulation and must come from config in production.
export const DEFAULT_RATES: TaxRates = { excise: 0.125, wht: 0.2 };

export const MIN_STAKE_KES = 10;
export const MAX_STAKE_KES = 100_000;
export const MAX_SELECTIONS = 30;
export const MAX_PAYOUT_CENTS = 1_000_000_00; // KES 1,000,000

export const toCents = (kes: number): number => Math.round(kes * 100);
export const round2 = (n: number): number => Math.round(n * 100) / 100;

export function combineOdds(odds: number[]): number {
  return round2(odds.reduce((acc, o) => acc * o, 1));
}

export interface PayoutBreakdown {
  stake: number;
  excise: number;
  netStake: number;
  gross: number;
  winnings: number;
  wht: number;
  payout: number;
}

export function computePayout(
  stakeCents: number,
  totalOdds: number,
  rates: TaxRates = DEFAULT_RATES,
  maxPayoutCents: number = MAX_PAYOUT_CENTS,
): PayoutBreakdown {
  const netStake = Math.round(stakeCents / (1 + rates.excise));
  const excise = stakeCents - netStake;
  const gross = Math.min(Math.round(netStake * totalOdds), maxPayoutCents);
  const winnings = Math.max(0, gross - netStake);
  const wht = Math.round(winnings * rates.wht);
  return { stake: stakeCents, excise, netStake, gross, winnings, wht, payout: gross - wht };
}

const fmt = new Intl.NumberFormat('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 });
/** "KES 100" for whole shillings, "KES 89.60" when there are cents. */
export function formatKES(cents: number): string {
  return `KES ${Math.round(cents) % 100 === 0 ? whole.format(Math.round(cents) / 100) : fmt.format(cents / 100)}`;
}
/** Always two decimals: wallet balances, statements and receipts. */
export function formatKESExact(cents: number): string {
  return `KES ${fmt.format(cents / 100)}`;
}
