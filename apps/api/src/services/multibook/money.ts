// Money management for Bet Bot users, and the business dashboard for the CEO.
//
// - Balances: the user's agent reads each bookmaker account's balance when it checks the login (if that
//   site's file says where the balance is). Placing a bet takes its stake off the known balance until the next
//   read. A live bet bigger than a fresh known balance is skipped instead of failing at the bookmaker.
// - Journal: every bet the bot places is written down, and users add bets they place by hand. Users mark
//   each one won, lost, void, half won/lost or cashed out, and see profit and return overall, per
//   bookmaker and per month.
// - Business (admin): tokens sold and money in, tokens owed and spent, users, bets and bookmakers.
import { z } from 'zod';
import { all, one, run, type DB } from '../../db.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import type { BetOrder } from './strategy.ts';

/** A balance older than this is shown but not used to skip bets. */
export const BALANCE_FRESH_MS = 60 * 60e3;

// ---- balances ----

export function saveBalances(db: DB, userId: number, balances: Record<string, number>, now = Date.now()): void {
  for (const [bookId, kes] of Object.entries(balances)) {
    if (!Number.isFinite(kes) || kes < 0 || kes > 1e9) continue;
    run(db, `INSERT INTO mb_balances (user_id, book_id, balance, read_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, book_id) DO UPDATE SET balance = excluded.balance, read_at = excluded.read_at`, userId, bookId, Math.round(kes * 100) / 100, now);
  }
}

export function balancesOf(db: DB, userId: number): Map<string, { balanceKes: number; readAt: number }> {
  return new Map(all(db, 'SELECT book_id, balance, read_at FROM mb_balances WHERE user_id = ?', userId)
    .map((r) => [String(r.book_id), { balanceKes: Number(r.balance), readAt: Number(r.read_at) }]));
}

/** The reason to skip a live bet the account can't cover, judged on a fresh balance only. */
export function shortOfMoney(bal: { balanceKes: number; readAt: number } | undefined, stakeKes: number, bookName: string, now = Date.now()): string | null {
  if (!bal || now - bal.readAt > BALANCE_FRESH_MS || bal.balanceKes >= stakeKes) return null;
  return `not enough money at ${bookName}: KES ${Math.floor(bal.balanceKes).toLocaleString('en-KE')} there, this bet needs KES ${Math.round(stakeKes).toLocaleString('en-KE')}`;
}

// ---- journal ----

export const RESULTS = ['won', 'lost', 'void', 'half_won', 'half_lost', 'cashout'] as const;
export type JournalResult = (typeof RESULTS)[number];

/** What a settled bet paid back (stake included). */
export function returnedFor(result: JournalResult, stake: number, odds: number, cashout?: number): number {
  switch (result) {
    case 'won': return stake * odds;
    case 'lost': return 0;
    case 'void': return stake;
    case 'half_won': return stake / 2 + (stake / 2) * odds;
    case 'half_lost': return stake / 2;
    case 'cashout': return cashout ?? 0;
  }
}

/** Called when the agent reports a bet placed: into the journal, and off the known balance. */
export function journalBotBet(db: DB, userId: number, betId: number, order: BetOrder, stake: number, now = Date.now()): void {
  if (one(db, 'SELECT 1 AS x FROM mb_journal WHERE bet_id = ?', betId)) return;
  run(db, `INSERT INTO mb_journal (user_id, source, bet_id, book_id, match, league, kickoff, market, pick, odds, stake, placed_at, sport)
    VALUES (?, 'bot', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, userId, betId, order.bookId, `${order.home} v ${order.away}`, order.league,
    Date.parse(order.startTime) || null, order.marketKey, order.outcome, order.odds, stake, now, order.sport ?? 'football');
  run(db, 'UPDATE mb_balances SET balance = MAX(0, balance - ?) WHERE user_id = ? AND book_id = ?', stake, userId, order.bookId);
}

export const manualBetSchema = z.object({
  bookId: z.string().trim().min(1).max(40),
  match: z.string().trim().min(3).max(120),
  market: z.string().trim().max(60).default(''),
  pick: z.string().trim().min(1).max(60),
  odds: z.number().min(1.01).max(10_000),
  stake: z.number().min(1).max(10_000_000),
  placedAt: z.number().int().optional(),
});

export function addManualBet(db: DB, userId: number, b: z.infer<typeof manualBetSchema>, now = Date.now()) {
  const { id } = run(db, `INSERT INTO mb_journal (user_id, source, book_id, match, market, pick, odds, stake, placed_at)
    VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, ?)`, userId, b.bookId, b.match, b.market, b.pick, b.odds, b.stake, b.placedAt ?? now);
  return Number(id);
}

export const settleSchema = z.object({ result: z.enum(RESULTS).nullable(), cashoutKes: z.number().min(0).max(1e9).optional() });

export function settleJournal(db: DB, userId: number, id: number, s: z.infer<typeof settleSchema>, now = Date.now()): void {
  const row = one(db, 'SELECT * FROM mb_journal WHERE id = ? AND user_id = ?', id, userId);
  if (!row) throw notFound('Bet not found');
  if (s.result === 'cashout' && s.cashoutKes === undefined) throw badRequest('CASHOUT_AMOUNT', 'Say how much the cash-out paid.');
  const returned = s.result === null ? null : Math.round(returnedFor(s.result, Number(row.stake), Number(row.odds), s.cashoutKes) * 100) / 100;
  run(db, 'UPDATE mb_journal SET result = ?, returned = ?, settled_at = ?, settled_by = ? WHERE id = ?', s.result, returned, s.result === null ? null : now, s.result === null ? null : 'user', id);
}

export function deleteManualBet(db: DB, userId: number, id: number): void {
  const n = run(db, "DELETE FROM mb_journal WHERE id = ? AND user_id = ? AND source = 'manual'", id, userId).changes;
  if (!n) throw notFound('Only bets you added by hand can be deleted');
}

interface Sum { bets: number; staked: number; returned: number; profit: number; roiPct: number }
const sumOf = (rows: { stake: number; returned: number }[]): Sum => {
  const staked = rows.reduce((a, r) => a + r.stake, 0);
  const returned = rows.reduce((a, r) => a + r.returned, 0);
  return { bets: rows.length, staked: Math.round(staked), returned: Math.round(returned), profit: Math.round(returned - staked), roiPct: staked ? Math.round(((returned - staked) / staked) * 1000) / 10 : 0 };
};

export function moneyView(db: DB, userId: number, now = Date.now()) {
  const rows = all(db, 'SELECT * FROM mb_journal WHERE user_id = ? ORDER BY placed_at DESC, id DESC', userId).map((r) => ({
    id: Number(r.id), source: String(r.source) as 'bot' | 'manual', bookId: String(r.book_id), match: String(r.match), league: r.league ? String(r.league) : '',
    kickoff: r.kickoff ? Number(r.kickoff) : null, market: String(r.market ?? ''), pick: String(r.pick), odds: Number(r.odds), stake: Number(r.stake),
    placedAt: Number(r.placed_at), result: (r.result as JournalResult | null) ?? null, returned: r.returned === null ? null : Number(r.returned),
    settledBy: (r.settled_by as 'auto' | 'user' | null) ?? null, score: r.score ? String(r.score) : null, finalScore: r.final_score ? String(r.final_score) : null,
  }));
  const settled = rows.filter((r) => r.result !== null).map((r) => ({ ...r, returned: r.returned ?? 0 }));
  const open = rows.filter((r) => r.result === null);
  const group = (key: (r: (typeof settled)[number]) => string) => {
    const m = new Map<string, typeof settled>();
    for (const r of settled) { const k = key(r); m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.entries()].map(([name, list]) => ({ name, ...sumOf(list) }));
  };
  const month = (t: number) => new Date(t + 3 * 3600e3).toISOString().slice(0, 7);
  const balances = [...balancesOf(db, userId).entries()].map(([bookId, b]) => ({ bookId, ...b, fresh: now - b.readAt <= BALANCE_FRESH_MS }));
  return {
    balances,
    totalBalanceKes: Math.round(balances.reduce((a, b) => a + b.balanceKes, 0)),
    openStakeKes: Math.round(open.reduce((a, r) => a + r.stake, 0)),
    summary: sumOf(settled),
    bot: sumOf(settled.filter((r) => r.source === 'bot')),
    manual: sumOf(settled.filter((r) => r.source === 'manual')),
    byBook: group((r) => r.bookId).sort((a, b) => b.bets - a.bets),
    byMonth: group((r) => month(r.placedAt)).sort((a, b) => a.name.localeCompare(b.name)),
    bets: rows.slice(0, 200),
  };
}

// ---- business dashboard (admin) ----

const DAY = 864e5;

export function businessView(db: DB, now = Date.now()) {
  const kesSince = (t: number) => Math.round(-Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS n FROM ledger WHERE kind = 'bot_tokens' AND created_at >= ?", t)!.n) / 100);
  const count = (sql: string, ...a: (number | string)[]) => Number(one(db, sql, ...a)!.n ?? 0);
  // Tokens sold per day, the last 30 days (Kenyan days).
  const perDay = new Map<string, { kes: number; packs: number; bets: number }>();
  for (let i = 29; i >= 0; i--) perDay.set(new Date(now - i * DAY + 3 * 3600e3).toISOString().slice(0, 10), { kes: 0, packs: 0, bets: 0 });
  const dayOf = (t: number) => new Date(t + 3 * 3600e3).toISOString().slice(0, 10);
  for (const r of all(db, "SELECT amount, created_at FROM ledger WHERE kind = 'bot_tokens' AND created_at >= ?", now - 30 * DAY)) {
    const d = perDay.get(dayOf(Number(r.created_at)));
    if (d) { d.kes += -Number(r.amount) / 100; d.packs += 1; }
  }
  for (const r of all(db, "SELECT updated_at FROM mb_bets WHERE status = 'placed' AND updated_at >= ?", now - 30 * DAY)) {
    const d = perDay.get(dayOf(Number(r.updated_at)));
    if (d) d.bets += 1;
  }
  const packs = all(db, "SELECT note, COUNT(*) AS n, SUM(delta) AS tokens FROM mb_token_log WHERE kind = 'purchase' GROUP BY note ORDER BY n DESC")
    .map((r) => ({ name: String(r.note).replace(/^Bought /, ''), sold: Number(r.n) }));
  const token = (kind: string) => count('SELECT COALESCE(SUM(delta), 0) AS n FROM mb_token_log WHERE kind = ?', kind);
  const betStatus = (since: number) => Object.fromEntries(all(db, 'SELECT status, COUNT(*) AS n FROM mb_bets WHERE updated_at >= ? GROUP BY status', since).map((r) => [String(r.status), Number(r.n)]));
  const week = betStatus(now - 7 * DAY);
  const tried = (week.placed ?? 0) + (week.error ?? 0);
  const books = all(db, `SELECT b.id, b.name,
      (SELECT COUNT(*) FROM mb_user_books u WHERE u.book_id = b.id AND u.enabled = 1) AS users,
      (SELECT COUNT(*) FROM mb_bets x WHERE x.book_id = b.id AND x.status = 'placed' AND x.updated_at >= ?) AS bets,
      (SELECT COALESCE(SUM(stake), 0) FROM mb_bets x WHERE x.book_id = b.id AND x.status = 'placed' AND x.updated_at >= ?) AS staked
    FROM mb_books b WHERE b.role = 'betting'`, now - 30 * DAY, now - 30 * DAY)
    .map((r) => ({ id: String(r.id), name: String(r.name), users: Number(r.users), bets30d: Number(r.bets), staked30dKes: Number(r.staked) }))
    .filter((b) => b.users || b.bets30d).sort((a, b) => b.users - a.users || b.bets30d - a.bets30d);
  const buyers = all(db, `SELECT u.id, u.phone, u.username, -SUM(l.amount) AS cents, COUNT(*) AS n, MAX(l.created_at) AS last
    FROM ledger l JOIN users u ON u.id = l.user_id WHERE l.kind = 'bot_tokens' GROUP BY u.id ORDER BY cents DESC LIMIT 10`)
    .map((r) => ({ userId: Number(r.id), name: r.username ? String(r.username) : String(r.phone), spentKes: Math.round(Number(r.cents) / 100), packs: Number(r.n), lastAt: Number(r.last) }));
  return {
    revenue: { todayKes: kesSince(now - ((now + 3 * 3600e3) % DAY)), weekKes: kesSince(now - 7 * DAY), monthKes: kesSince(now - 30 * DAY), allKes: kesSince(0) },
    tokens: {
      owedNow: count('SELECT COALESCE(SUM(balance), 0) AS n FROM mb_tokens'),
      sold: token('purchase'), given: token('grant'), taken: -token('remove'),
      spentOnBets: -(token('hold') + token('refund')),
      packs,
    },
    users: {
      withBot: count('SELECT COUNT(DISTINCT user_id) AS n FROM mb_user_books WHERE enabled = 1'),
      agentsOnline: count('SELECT COUNT(DISTINCT user_id) AS n FROM mb_agents WHERE revoked_at IS NULL AND last_seen >= ?', now - 120_000),
      agentsToday: count('SELECT COUNT(DISTINCT user_id) AS n FROM mb_agents WHERE revoked_at IS NULL AND last_seen >= ?', now - DAY),
      paying: count("SELECT COUNT(DISTINCT user_id) AS n FROM ledger WHERE kind = 'bot_tokens'"),
      payingThisMonth: count("SELECT COUNT(DISTINCT user_id) AS n FROM ledger WHERE kind = 'bot_tokens' AND created_at >= ?", now - 30 * DAY),
      autoBet: count("SELECT COUNT(*) AS n FROM mb_settings WHERE json_extract(settings, '$.surebets.auto.enabled') = 1"),
    },
    bets: {
      placedToday: count("SELECT COUNT(*) AS n FROM mb_bets WHERE status = 'placed' AND updated_at >= ?", now - ((now + 3 * 3600e3) % DAY)),
      placedWeek: week.placed ?? 0, failedWeek: week.error ?? 0, failRatePct: tried ? Math.round(((week.error ?? 0) / tried) * 100) : 0,
      stakedWeekKes: count("SELECT COALESCE(SUM(stake), 0) AS n FROM mb_bets WHERE status = 'placed' AND updated_at >= ?", now - 7 * DAY),
      dryRunsWeek: week.dry_run ?? 0,
    },
    perDay: [...perDay.entries()].map(([day, d]) => ({ day, ...d, kes: Math.round(d.kes) })),
    books, buyers,
  };
}
