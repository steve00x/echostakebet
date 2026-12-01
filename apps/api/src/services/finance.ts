// Admin money dashboard: income by product, bonus cost, taxes owed, cash flow
// and player activity for a period. All amounts are integer cents.
import { all, one, type DB } from '../db.ts';
import { getSettings } from './settings.ts';
import { computePayout } from '../../../../packages/shared/money.ts';

const DAY = 86_400_000;
const EAT = 3 * 3600_000;
const dayStart = (ts: number) => Math.floor((ts + EAT) / DAY) * DAY - EAT;
const dayKey = (ts: number) => new Date(ts + EAT).toISOString().slice(0, 10);
const DAY_SQL = `strftime('%Y-%m-%d', (created_at + ${EAT}) / 1000, 'unixepoch')`;

export const PRODUCTS = ['sports', 'crash', 'virtuals', 'casino'] as const;
export type Product = (typeof PRODUCTS)[number];

// Which product a ledger row belongs to, from its reference.
const PRODUCT_SQL = `CASE WHEN ref LIKE 'crash:%' THEN 'crash' WHEN ref LIKE 'virtual:%' THEN 'virtuals' WHEN ref LIKE 'casino:%' OR ref LIKE 'ludo:%' THEN 'casino' ELSE 'sports' END`;
const STAKE = "('bet_stake','crash_stake','virtual_stake','casino_stake')";
const RETURN = "('bet_payout','cashout','bet_refund','crash_payout','virtual_payout','casino_payout')";

export function financeReport(db: DB, days = 30, now = Date.now()) {
  const from = dayStart(now) - (days - 1) * DAY;
  const to = now + 1;

  // ---- Income by product (cash basis: stakes taken minus winnings and refunds paid) ----
  const byProductRows = all(
    db,
    `SELECT ${PRODUCT_SQL} AS product,
            COALESCE(SUM(CASE WHEN kind IN ${STAKE} THEN -amount END), 0) AS stakes,
            COALESCE(SUM(CASE WHEN kind IN ${RETURN} THEN amount END), 0) AS returns,
            COUNT(DISTINCT CASE WHEN kind IN ${STAKE} THEN user_id END) AS players
       FROM ledger WHERE created_at >= ? AND created_at < ? AND (kind IN ${STAKE} OR kind IN ${RETURN})
      GROUP BY product`,
    from, to,
  );
  const byProduct = PRODUCTS.map((p) => {
    const r = byProductRows.find((x) => x.product === p);
    const stakes = Number(r?.stakes ?? 0);
    const returns = Number(r?.returns ?? 0);
    return { product: p, stakes, returns, ggr: stakes - returns, margin: stakes ? (stakes - returns) / stakes : null, players: Number(r?.players ?? 0) };
  });
  const stakes = byProduct.reduce((a, p) => a + p.stakes, 0);
  const returns = byProduct.reduce((a, p) => a + p.returns, 0);
  const ggr = stakes - returns;

  // ---- Bonuses: free bets cost us only their winnings ----
  const bonus = one(
    db,
    `SELECT COALESCE(SUM(payout), 0) AS paid, COUNT(*) AS n FROM bets
      WHERE free_bet_id IS NOT NULL AND status IN ('won', 'cashed_out') AND settled_at >= ? AND settled_at < ?`,
    from, to,
  )!;
  const issued = one(db, 'SELECT COALESCE(SUM(amount), 0) AS v, COUNT(*) AS n FROM free_bets WHERE created_at >= ? AND created_at < ?', from, to)!;
  const adjustments = Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS v FROM ledger WHERE kind = 'adjustment' AND created_at >= ? AND created_at < ?", from, to)!.v);

  // ---- Taxes owed to KRA: excise on stakes, withholding tax on winnings ----
  const rates = getSettings(db);
  const exciseOf = (stake: number) => stake - Math.round(stake / (1 + rates.exciseRate));
  const sportsTax = one(db, 'SELECT COALESCE(SUM(excise), 0) AS excise FROM bets WHERE free_bet_id IS NULL AND created_at >= ? AND created_at < ?', from, to)!;
  const sportsWht = one(db, 'SELECT COALESCE(SUM(wht), 0) AS wht FROM bets WHERE settled_at >= ? AND settled_at < ?', from, to)!;
  const vTax = one(db, 'SELECT COALESCE(SUM(excise), 0) AS excise FROM virtual_bets WHERE created_at >= ? AND created_at < ?', from, to)!;
  const vWht = one(db, 'SELECT COALESCE(SUM(wht), 0) AS wht FROM virtual_bets WHERE settled_at >= ? AND settled_at < ?', from, to)!;
  const cWht = one(db, 'SELECT COALESCE(SUM(wht), 0) AS wht FROM casino_rounds WHERE settled_at >= ? AND settled_at < ?', from, to)!;
  let crashWht = 0;
  for (const b of all(db, "SELECT stake, cashout_at FROM crash_bets WHERE status = 'cashed_out' AND cashout_at > 1 AND created_at >= ? AND created_at < ?", from, to)) {
    crashWht += computePayout(b.stake, b.cashout_at, { excise: rates.exciseRate, wht: rates.whtRate }).wht;
  }
  // Crash and casino stakes include excise at the current rate (taken from the ledger).
  const stakesOf = (p: Product) => byProduct.find((x) => x.product === p)!.stakes;
  const excise = Number(sportsTax.excise) + Number(vTax.excise) + exciseOf(stakesOf('crash')) + exciseOf(stakesOf('casino'));
  const wht = Number(sportsWht.wht) + Number(vWht.wht) + Number(cWht.wht) + crashWht;

  // ---- Cash flow ----
  const cash = one(
    db,
    `SELECT COALESCE(SUM(CASE WHEN direction = 'deposit' AND status = 'completed' THEN amount END), 0) AS deposits,
            COALESCE(SUM(CASE WHEN direction = 'deposit' AND status = 'completed' THEN 1 END), 0) AS depositCount,
            COALESCE(SUM(CASE WHEN direction = 'withdrawal' AND status = 'completed' THEN amount END), 0) AS withdrawals,
            COALESCE(SUM(CASE WHEN direction = 'withdrawal' AND status = 'completed' THEN 1 END), 0) AS withdrawalCount
       FROM payments WHERE created_at >= ? AND created_at < ?`,
    from, to,
  )!;
  const pendingOut = one(db, "SELECT COALESCE(SUM(amount), 0) AS v, COUNT(*) AS n, COALESCE(SUM(review_status = 'held'), 0) AS held FROM payments WHERE direction = 'withdrawal' AND status = 'pending'")!;
  const balances = Number(one(db, 'SELECT COALESCE(SUM(amount), 0) AS v FROM ledger')!.v);
  const openBets = one(db, "SELECT COUNT(*) AS n, COALESCE(SUM(potential_win), 0) AS v FROM bets WHERE status = 'open'")!;

  // ---- Players ----
  const active = Number(one(db, `SELECT COUNT(DISTINCT user_id) AS n FROM ledger WHERE kind IN ${STAKE} AND created_at >= ? AND created_at < ?`, from, to)!.n);
  const signups = Number(one(db, 'SELECT COUNT(*) AS n FROM users WHERE created_at >= ? AND created_at < ? AND deleted_at IS NULL', from, to)!.n);
  const firstDeposits = Number(one(
    db,
    `SELECT COUNT(*) AS n FROM (SELECT user_id, MIN(created_at) AS first FROM payments WHERE direction = 'deposit' AND status = 'completed' GROUP BY user_id) WHERE first >= ? AND first < ?`,
    from, to,
  )!.n);

  // ---- Daily series ----
  const dailyLedger = new Map(all(
    db,
    `SELECT ${DAY_SQL} AS day,
            COALESCE(SUM(CASE WHEN kind IN ${STAKE} THEN -amount END), 0) AS stakes,
            COALESCE(SUM(CASE WHEN kind IN ${RETURN} THEN amount END), 0) AS returns,
            COUNT(DISTINCT CASE WHEN kind IN ${STAKE} THEN user_id END) AS players
       FROM ledger WHERE created_at >= ? AND created_at < ? GROUP BY day`,
    from, to,
  ).map((r) => [String(r.day), r]));
  const dailyCash = new Map(all(
    db,
    `SELECT ${DAY_SQL} AS day,
            COALESCE(SUM(CASE WHEN direction = 'deposit' THEN amount END), 0) AS deposits,
            COALESCE(SUM(CASE WHEN direction = 'withdrawal' THEN amount END), 0) AS withdrawals
       FROM payments WHERE status = 'completed' AND created_at >= ? AND created_at < ? GROUP BY day`,
    from, to,
  ).map((r) => [String(r.day), r]));
  const daily = Array.from({ length: days }, (_, i) => {
    const day = dayKey(from + i * DAY);
    const l = dailyLedger.get(day);
    const c = dailyCash.get(day);
    const st = Number(l?.stakes ?? 0);
    const rt = Number(l?.returns ?? 0);
    return { day, stakes: st, ggr: st - rt, players: Number(l?.players ?? 0), deposits: Number(c?.deposits ?? 0), withdrawals: Number(c?.withdrawals ?? 0) };
  });

  return {
    days, from, to: now,
    totals: {
      stakes, returns, ggr, margin: stakes ? ggr / stakes : null,
      excise, wht, netRevenue: ggr - excise - wht,
      bonusCost: Number(bonus.paid), bonusWins: Number(bonus.n), freeBetsIssued: Number(issued.v), freeBetsIssuedCount: Number(issued.n),
      adjustments,
    },
    byProduct,
    cash: {
      deposits: Number(cash.deposits), depositCount: Number(cash.depositCount),
      withdrawals: Number(cash.withdrawals), withdrawalCount: Number(cash.withdrawalCount),
      net: Number(cash.deposits) - Number(cash.withdrawals),
      pendingWithdrawals: Number(pendingOut.v), pendingWithdrawalCount: Number(pendingOut.n), heldWithdrawalCount: Number(pendingOut.held),
      playerBalances: balances, openBets: Number(openBets.n), openBetLiability: Number(openBets.v),
    },
    players: { active, signups, firstDeposits },
    daily,
  };
}
