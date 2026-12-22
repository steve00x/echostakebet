// Bet batches. The server never logs in to a bookmaker: each user's own agent, on their own computer
// and in their own logged-in browser, claims bets one at a time and reports what happened.
// Safety: at most maxBetsPerBatch bets (arb legs never split), a circuit breaker after
// maxConsecutiveErrors errors in a row, a failed arb leg cancels its other legs, and one summary per batch.
import { all, one, run, tx, type DB } from '../../db.ts';
import { capBets, type BetOrder } from './strategy.ts';
import { journalBotBet } from './money.ts';

export type BetStatus = 'pending' | 'claimed' | 'placed' | 'error' | 'skipped' | 'dry_run';
export const FINAL: BetStatus[] = ['placed', 'error', 'skipped', 'dry_run'];

export interface BatchSummary {
  batchId: number; dryRun: boolean; status: string; requested: number; attempted: number; deferred: number;
  placed: number; errors: number; skipped: number; dryRunCount: number; pending: number; stakedKes: number;
  halted: string | null; incompleteGroups: string[]; createdAt: number; finishedAt: number | null;
  bets: { id: number; seq: number; bookId: string; groupId: string | null; stake: number; status: BetStatus; detail: string | null; label: string }[];
}

export const betLabel = (b: Pick<BetOrder, 'home' | 'away' | 'marketType' | 'line' | 'outcome' | 'odds' | 'bookId'>) =>
  `${b.home} v ${b.away} · ${b.marketType}${b.line ? ` ${b.line}` : ''} ${b.outcome} @ ${b.odds} (${b.bookId})`;

export interface CreateBatchInput {
  userId: number; scanId: number | null; bets: BetOrder[]; dryRun: boolean; maxBetsPerBatch: number; maxConsecutiveErrors: number;
  /** Why a bet can't go to the agent (reference book, book switched off, agent can't bet there); null = fine. */
  refuse: (b: BetOrder) => string | null;
}

export function createBatch(db: DB, input: CreateBatchInput, now = Date.now()): number {
  const { taken, deferred } = capBets(input.bets, input.maxBetsPerBatch);
  return tx(db, () => {
    const { id } = run(db, `INSERT INTO mb_batches (user_id, scan_id, dry_run, status, requested, max_errors, created_at)
      VALUES (?, ?, ?, 'running', ?, ?, ?)`, input.userId, input.scanId, input.dryRun ? 1 : 0, input.bets.length, input.maxConsecutiveErrors, now);
    const refusedGroups = new Set(taken.filter((b) => input.refuse(b)).map((b) => b.groupId));
    taken.forEach((b, seq) => {
      const reason = input.refuse(b) ?? (refusedGroups.has(b.groupId) ? 'another leg of this arb cannot be placed' : null);
      const status: BetStatus = reason ? 'skipped' : input.dryRun ? 'dry_run' : 'pending';
      run(db, `INSERT INTO mb_bets (batch_id, user_id, seq, group_id, book_id, payload, stake, status, detail, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, input.userId, seq, b.groupId, b.bookId, JSON.stringify(b), Math.round(b.stakeKes), status,
      reason ?? (input.dryRun ? 'dry run: not sent' : null), now);
    });
    run(db, 'UPDATE mb_batches SET requested = ? WHERE id = ?', taken.length + deferred.length, id);
    finishIfDone(db, Number(id), now);
    return Number(id);
  });
}

function finishIfDone(db: DB, batchId: number, now: number): boolean {
  const open = one(db, "SELECT COUNT(*) AS n FROM mb_bets WHERE batch_id = ? AND status IN ('pending', 'claimed')", batchId)!;
  if (Number(open.n) > 0) return false;
  run(db, "UPDATE mb_batches SET status = CASE WHEN halted IS NULL THEN 'done' ELSE 'halted' END, finished_at = COALESCE(finished_at, ?) WHERE id = ? AND status = 'running'", now, batchId);
  return true;
}

/** Claimed bets the agent never answered count as errors. */
function expireStale(db: DB, userId: number, staleMs: number, now: number, onDone: (batchId: number) => void): void {
  for (const b of all(db, "SELECT id FROM mb_bets WHERE user_id = ? AND status = 'claimed' AND claimed_at < ?", userId, now - staleMs)) {
    report(db, userId, Number(b.id), { status: 'error', detail: 'agent did not report back in time' }, now, onDone);
  }
}

/** The next bet for this user's agent: oldest running batch, in order, one at a time. */
export function claimNext(db: DB, userId: number, bookIds: string[], staleMs: number, now = Date.now(), onDone: (batchId: number) => void = () => {}) {
  expireStale(db, userId, staleMs, now, onDone);
  return tx(db, () => {
    const batch = one(db, "SELECT * FROM mb_batches WHERE user_id = ? AND status = 'running' ORDER BY id LIMIT 1", userId);
    if (!batch) return null;
    if (one(db, "SELECT 1 FROM mb_bets WHERE batch_id = ? AND status = 'claimed'", batch.id)) return null; // one at a time
    const bet = one(db, "SELECT * FROM mb_bets WHERE batch_id = ? AND status = 'pending' ORDER BY seq LIMIT 1", batch.id);
    if (!bet) return null;
    if (!bookIds.includes(String(bet.book_id))) {
      // This agent can't place at that bookmaker: skip it now rather than block the batch.
      run(db, "UPDATE mb_bets SET status = 'skipped', detail = 'your agent has no adapter for this bookmaker', updated_at = ? WHERE id = ?", now, bet.id);
      cancelGroup(db, Number(batch.id), bet.group_id as string | null, Number(bet.id), now);
      if (finishIfDone(db, Number(batch.id), now)) onDone(Number(batch.id));
      return null;
    }
    run(db, "UPDATE mb_bets SET status = 'claimed', claimed_at = ?, updated_at = ? WHERE id = ?", now, now, bet.id);
    return { betId: Number(bet.id), batchId: Number(batch.id), stake: Number(bet.stake), ...JSON.parse(String(bet.payload)) as BetOrder };
  });
}

function cancelGroup(db: DB, batchId: number, groupId: string | null, exceptId: number, now: number): void {
  if (!groupId) return;
  run(db, `UPDATE mb_bets SET status = 'skipped', detail = 'another leg of this arb failed', updated_at = ?
    WHERE batch_id = ? AND group_id = ? AND id != ? AND status = 'pending'`, now, batchId, groupId, exceptId);
}

export interface ReportInput { status: 'placed' | 'error'; detail?: string }

/** The agent's answer for one bet. Returns false if the bet isn't this user's or was already answered. */
export function report(db: DB, userId: number, betId: number, r: ReportInput, now = Date.now(), onDone: (batchId: number) => void = () => {}): boolean {
  let finishedBatch: number | null = null;
  const ok = tx(db, () => {
    const bet = one(db, "SELECT * FROM mb_bets WHERE id = ? AND user_id = ? AND status = 'claimed'", betId, userId);
    if (!bet) return false;
    const batchId = Number(bet.batch_id);
    run(db, 'UPDATE mb_bets SET status = ?, detail = ?, updated_at = ? WHERE id = ?', r.status, (r.detail ?? '').slice(0, 300) || null, now, betId);
    if (r.status === 'placed') journalBotBet(db, userId, betId, JSON.parse(String(bet.payload)) as BetOrder, Number(bet.stake), now);
    const batch = one(db, 'SELECT * FROM mb_batches WHERE id = ?', batchId)!;
    if (r.status === 'error') {
      cancelGroup(db, batchId, bet.group_id as string | null, betId, now);
      const errors = Number(batch.consecutive_errors) + 1;
      run(db, 'UPDATE mb_batches SET consecutive_errors = ? WHERE id = ?', errors, batchId);
      if (errors >= Number(batch.max_errors)) {
        run(db, 'UPDATE mb_batches SET halted = ? WHERE id = ?', `${errors} errors in a row`, batchId);
        run(db, "UPDATE mb_bets SET status = 'skipped', detail = 'circuit breaker open', updated_at = ? WHERE batch_id = ? AND status = 'pending'", now, batchId);
      }
    } else {
      run(db, 'UPDATE mb_batches SET consecutive_errors = 0 WHERE id = ?', batchId);
    }
    if (finishIfDone(db, batchId, now)) finishedBatch = batchId;
    return true;
  });
  if (finishedBatch !== null) onDone(finishedBatch);
  return ok;
}

export function cancelBatch(db: DB, userId: number, batchId: number, now = Date.now()): boolean {
  const n = run(db, "UPDATE mb_bets SET status = 'skipped', detail = 'cancelled by you', updated_at = ? WHERE batch_id = ? AND user_id = ? AND status = 'pending'", now, batchId, userId);
  if (!n.changes) return false;
  run(db, "UPDATE mb_batches SET halted = COALESCE(halted, 'cancelled') WHERE id = ?", batchId);
  finishIfDone(db, batchId, now);
  return true;
}

export function batchSummary(db: DB, userId: number, batchId: number): BatchSummary | null {
  const b = one(db, 'SELECT * FROM mb_batches WHERE id = ? AND user_id = ?', batchId, userId);
  if (!b) return null;
  const bets = all(db, 'SELECT * FROM mb_bets WHERE batch_id = ? ORDER BY seq', batchId).map((r) => {
    const p = JSON.parse(String(r.payload)) as BetOrder;
    return { id: Number(r.id), seq: Number(r.seq), bookId: String(r.book_id), groupId: (r.group_id as string | null) ?? null,
      stake: Number(r.stake), status: r.status as BetStatus, detail: (r.detail as string | null) ?? null, label: betLabel(p) };
  });
  const count = (s: BetStatus) => bets.filter((x) => x.status === s).length;
  const groups = new Map<string, BetStatus[]>();
  for (const x of bets) if (x.groupId) (groups.get(x.groupId) ?? groups.set(x.groupId, []).get(x.groupId)!).push(x.status);
  const incompleteGroups = [...groups].filter(([, s]) => s.length > 1 && s.includes('placed') && !s.every((y) => y === 'placed')).map(([g]) => g);
  return {
    batchId, dryRun: !!b.dry_run, status: String(b.status), requested: Number(b.requested), attempted: bets.length,
    deferred: Number(b.requested) - bets.length, placed: count('placed'), errors: count('error'), skipped: count('skipped'),
    dryRunCount: count('dry_run'), pending: count('pending') + count('claimed'),
    stakedKes: bets.filter((x) => x.status === 'placed').reduce((s, x) => s + x.stake, 0),
    halted: (b.halted as string | null) ?? null, incompleteGroups, createdAt: Number(b.created_at), finishedAt: (b.finished_at as number | null) ?? null, bets,
  };
}

/** One consolidated message per batch (Telegram and the site's notifications). */
export function formatSummary(s: BatchSummary): string {
  const lines = [
    `${s.dryRun ? '🧪 DRY RUN' : '🚀 LIVE'} batch #${s.batchId}: ${s.attempted} of ${s.requested} bets`,
    s.dryRun ? `${s.dryRunCount} checked, nothing sent to bookmakers` : `✅ ${s.placed} placed · ❌ ${s.errors} errors · ⏭ ${s.skipped} skipped · KES ${s.stakedKes} staked`,
    s.deferred ? `${s.deferred} more left for the next batch (max per batch)` : null,
    s.halted ? `⛔ Stopped: ${s.halted}` : null,
    s.incompleteGroups.length ? `⚠️ ${s.incompleteGroups.length} arb(s) only partly placed: one-sided bet, check now` : null,
  ];
  for (const b of s.bets.filter((x) => x.status === 'error').slice(0, 5)) lines.push(`• ${b.label}: ${b.detail ?? 'error'}`);
  return lines.filter(Boolean).join('\n');
}
