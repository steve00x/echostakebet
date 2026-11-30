// Original provably-fair crash game. The seed hash is published before betting
// opens; the seed is revealed when the round ends so players can verify:
//   crashPoint = crashPointFromSeed(serverSeed), sha256(serverSeed) === seedHash.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict } from '../lib/errors.ts';
import { bus } from '../lib/events.ts';
import { getSettings, taxOf } from './settings.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { CRASH_HMAC_MESSAGE, CRASH_MAX, crashPointFromHmacHex, multiplierAt } from '../../../../packages/shared/crash.ts';
import { computePayout, toCents } from '../../../../packages/shared/money.ts';
import { maskPhone } from '../../../../packages/shared/phone.ts';
import type { CrashStateDTO } from '../../../../packages/shared/types.ts';

export const CRASH_LIMITS = { minStakeKes: 10, maxStakeKes: 20_000, minAuto: 1.01, maxAuto: CRASH_MAX, slots: 2 };
export type CrashSlot = 0 | 1;
const DAY = 86_400_000;

export function crashPointFromSeed(seed: string): number {
  return crashPointFromHmacHex(createHmac('sha256', seed).update(CRASH_HMAC_MESSAGE).digest('hex'));
}

export const seedHash = (seed: string) => createHash('sha256').update(seed).digest('hex');

export class CrashGame {
  db: DB;
  bettingMs: number;
  pauseMs: number;
  round: Row | null = null;
  phase: 'betting' | 'running' | 'crashed' = 'betting';
  timer: NodeJS.Timeout | null = null;
  nextRoundAt = 0;

  constructor(db: DB, opts: { bettingMs?: number; pauseMs?: number } = {}) {
    this.db = db;
    this.bettingMs = opts.bettingMs ?? 7000;
    this.pauseMs = opts.pauseMs ?? 3500;
  }

  /** Refunds bets from rounds interrupted by a restart. */
  recover(now = Date.now()): void {
    tx(this.db, () => {
      const stale = all(this.db, "SELECT cb.* FROM crash_bets cb JOIN crash_rounds r ON r.id = cb.round_id WHERE r.crashed_at IS NULL AND cb.status = 'active'");
      for (const b of stale) {
        run(this.db, "UPDATE crash_bets SET status = 'cashed_out', cashout_at = 1, payout = stake WHERE id = ?", b.id);
        post(this.db, b.user_id, b.stake, 'bet_refund', `crash:${b.round_id}`, `Crash round #${b.round_id} interrupted - refunded`, now);
      }
      run(this.db, 'UPDATE crash_rounds SET crashed_at = ? WHERE crashed_at IS NULL', now);
    });
  }

  start(): void {
    this.recover();
    this.newRound(Date.now());
    this.timer = setInterval(() => {
      try {
        this.tick(Date.now());
      } catch (e) {
        console.error('[crash] tick failed', e);
      }
    }, 100);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  newRound(now: number): void {
    const seed = randomBytes(32).toString('hex');
    const { id } = run(
      this.db,
      'INSERT INTO crash_rounds (server_seed, seed_hash, crash_point, betting_ends_at) VALUES (?, ?, ?, ?)',
      seed, seedHash(seed), crashPointFromSeed(seed), now + this.bettingMs,
    );
    this.round = one(this.db, 'SELECT * FROM crash_rounds WHERE id = ?', id)!;
    this.phase = 'betting';
    this.publish(now);
  }

  tick(now: number): void {
    const r = this.round;
    if (!r) return;
    if (this.phase === 'betting' && now >= r.betting_ends_at) {
      r.started_at = now;
      run(this.db, 'UPDATE crash_rounds SET started_at = ? WHERE id = ?', now, r.id);
      this.phase = 'running';
      this.publish(now);
      return;
    }
    if (this.phase === 'running') {
      const m = multiplierAt(now - r.started_at);
      const autos = all(
        this.db,
        "SELECT * FROM crash_bets WHERE round_id = ? AND status = 'active' AND auto_cashout IS NOT NULL AND auto_cashout <= ? AND auto_cashout < ?",
        r.id, m, r.crash_point,
      );
      for (const b of autos) this.settleCashout(b, b.auto_cashout, now);
      if (autos.length) this.publishPlayers();
      if (m >= r.crash_point) this.crash(now);
      return;
    }
    if (this.phase === 'crashed' && now >= this.nextRoundAt) this.newRound(now);
  }

  crash(now: number): void {
    const r = this.round!;
    tx(this.db, () => {
      run(this.db, 'UPDATE crash_rounds SET crashed_at = ? WHERE id = ?', now, r.id);
      run(this.db, "UPDATE crash_bets SET status = 'lost' WHERE round_id = ? AND status = 'active'", r.id);
    });
    r.crashed_at = now;
    this.phase = 'crashed';
    this.nextRoundAt = now + this.pauseMs;
    this.publish(now);
    this.publishPlayers();
  }

  state(now = Date.now()): CrashStateDTO {
    const r = this.round!;
    const revealed = this.phase === 'crashed';
    return {
      roundId: r.id,
      phase: this.phase,
      seedHash: r.seed_hash,
      bettingEndsAt: r.betting_ends_at,
      startedAt: r.started_at ?? null,
      crashPoint: revealed ? r.crash_point : null,
      serverSeed: revealed ? r.server_seed : null,
      serverNow: now,
    };
  }

  players() {
    if (!this.round) return [];
    return all(
      this.db,
      'SELECT cb.stake, cb.cashout_at, cb.payout, cb.status, u.phone FROM crash_bets cb JOIN users u ON u.id = cb.user_id WHERE cb.round_id = ? ORDER BY cb.stake DESC, cb.id LIMIT 100',
      this.round.id,
    ).map((p) => ({ player: maskPhone(p.phone), stake: p.stake, cashoutAt: p.cashout_at, payout: p.payout, status: p.status }));
  }

  /** Biggest cash-outs in the last day, by payout or by multiplier. */
  top(by: 'wins' | 'multiplier', now = Date.now(), limit = 20) {
    const order = by === 'wins' ? 'cb.payout DESC' : 'cb.cashout_at DESC, cb.payout DESC';
    return all(
      this.db,
      `SELECT cb.round_id, cb.stake, cb.cashout_at, cb.payout, cb.created_at, u.phone,
              CASE WHEN r.crashed_at IS NOT NULL THEN r.crash_point END AS crash_point
         FROM crash_bets cb JOIN users u ON u.id = cb.user_id JOIN crash_rounds r ON r.id = cb.round_id
        WHERE cb.status = 'cashed_out' AND cb.created_at >= ? AND cb.cashout_at > 1
        ORDER BY ${order} LIMIT ?`,
      now - DAY, limit,
    ).map((b) => ({
      roundId: b.round_id, player: maskPhone(b.phone), stake: b.stake, cashoutAt: b.cashout_at,
      payout: b.payout, crashPoint: b.crash_point, at: b.created_at,
    }));
  }

  /**
   * A player's settled crash bets: finished rounds, plus cash-outs in the round
   * still in flight. The crash point stays hidden until that round ends.
   */
  myHistory(userId: number, limit = 30) {
    return all(
      this.db,
      `SELECT cb.round_id, cb.slot, cb.stake, cb.auto_cashout, cb.cashout_at, cb.payout, cb.status, cb.created_at,
              CASE WHEN r.crashed_at IS NOT NULL THEN r.crash_point END AS crash_point
         FROM crash_bets cb JOIN crash_rounds r ON r.id = cb.round_id
        WHERE cb.user_id = ? AND (r.crashed_at IS NOT NULL OR cb.status = 'cashed_out') ORDER BY cb.id DESC LIMIT ?`,
      userId, limit,
    ).map((b) => ({
      roundId: b.round_id, slot: b.slot, stake: b.stake, autoCashout: b.auto_cashout, cashoutAt: b.cashout_at,
      payout: b.payout, status: b.status, crashPoint: b.crash_point, at: b.created_at,
    }));
  }

  /** Verification data for one round; the seed is revealed only after it ends. */
  roundInfo(id: number) {
    const r = one(this.db, 'SELECT * FROM crash_rounds WHERE id = ?', id);
    if (!r) return null;
    const done = r.crashed_at != null;
    const bets = one(this.db, 'SELECT COUNT(*) AS n, COALESCE(SUM(stake), 0) AS staked, COALESCE(SUM(payout), 0) AS paid FROM crash_bets WHERE round_id = ?', id)!;
    return {
      roundId: r.id, seedHash: r.seed_hash, serverSeed: done ? r.server_seed : null, crashPoint: done ? r.crash_point : null,
      startedAt: r.started_at, crashedAt: r.crashed_at, bets: bets.n, staked: bets.staked, paid: bets.paid,
    };
  }

  history(limit = 20) {
    return all(this.db, 'SELECT id, crash_point, server_seed, seed_hash FROM crash_rounds WHERE crashed_at IS NOT NULL AND started_at IS NOT NULL ORDER BY id DESC LIMIT ?', limit).map((r) => ({
      roundId: r.id, crashPoint: r.crash_point, serverSeed: r.server_seed, seedHash: r.seed_hash,
    }));
  }

  /** The player's bets in the current round, one per slot used. */
  myBets(userId: number) {
    if (!this.round) return [];
    const roundId = this.round.id;
    return all(this.db, 'SELECT slot, stake, auto_cashout, cashout_at, payout, status FROM crash_bets WHERE round_id = ? AND user_id = ? ORDER BY slot', roundId, userId).map((b) => ({
      roundId, slot: b.slot as CrashSlot, stake: b.stake as number, autoCashout: b.auto_cashout as number | null,
      cashoutAt: b.cashout_at as number | null, payout: b.payout as number, status: b.status as string,
    }));
  }

  myBet(userId: number, slot: CrashSlot = 0) {
    return this.myBets(userId).find((b) => b.slot === slot) ?? null;
  }

  placeBet(userId: number, stakeKes: number, autoCashout: number | null, slot: CrashSlot = 0, now = Date.now()) {
    const user = getActiveUser(this.db, userId);
    assertNotExcluded(user, now);
    if (!getSettings(this.db).crashEnabled) throw conflict('CRASH_PAUSED', 'Crash is temporarily unavailable');
    if (this.phase !== 'betting' || !this.round || now >= this.round.betting_ends_at) {
      throw conflict('BETTING_CLOSED', 'Betting is closed for this round. Wait for the next one.');
    }
    if (stakeKes < CRASH_LIMITS.minStakeKes || stakeKes > CRASH_LIMITS.maxStakeKes) {
      throw badRequest('INVALID_STAKE', `Stake between KES ${CRASH_LIMITS.minStakeKes} and KES ${CRASH_LIMITS.maxStakeKes.toLocaleString()}`);
    }
    if (autoCashout != null && (autoCashout < CRASH_LIMITS.minAuto || autoCashout > CRASH_LIMITS.maxAuto)) {
      throw badRequest('INVALID_AUTO', `Auto cash-out must be between ${CRASH_LIMITS.minAuto}x and ${CRASH_LIMITS.maxAuto}x`);
    }
    const stake = toCents(stakeKes);
    const roundId = this.round.id;
    tx(this.db, () => {
      if (one(this.db, 'SELECT id FROM crash_bets WHERE round_id = ? AND user_id = ? AND slot = ?', roundId, userId, slot)) {
        throw conflict('ALREADY_BET', 'You already have this bet in the round');
      }
      if (balance(this.db, userId) < stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
      run(this.db, 'INSERT INTO crash_bets (round_id, user_id, stake, auto_cashout, created_at, slot) VALUES (?, ?, ?, ?, ?, ?)', roundId, userId, stake, autoCashout, now, slot);
      post(this.db, userId, -stake, 'crash_stake', `crash:${roundId}`, `Crash round #${roundId} stake${slot ? ' (bet 2)' : ''}`, now);
    });
    this.publishPlayers();
    return this.myBet(userId, slot);
  }

  /** Cancels a bet before take-off and refunds the stake. */
  cancelBet(userId: number, slot: CrashSlot = 0, now = Date.now()) {
    const r = this.round;
    if (!r || this.phase !== 'betting' || now >= r.betting_ends_at) throw conflict('BETTING_CLOSED', 'Too late to cancel: the round has started');
    tx(this.db, () => {
      const b = one(this.db, "SELECT * FROM crash_bets WHERE round_id = ? AND user_id = ? AND slot = ? AND status = 'active'", r.id, userId, slot);
      if (!b) throw conflict('NO_ACTIVE_BET', 'You have no bet to cancel');
      run(this.db, 'DELETE FROM crash_bets WHERE id = ?', b.id);
      post(this.db, userId, b.stake, 'bet_refund', `crash:${r.id}`, `Crash round #${r.id} bet cancelled`, now);
    });
    this.publishPlayers();
  }

  cashout(userId: number, slot: CrashSlot = 0, now = Date.now()) {
    const r = this.round;
    if (!r || this.phase !== 'running') throw conflict('NOT_RUNNING', 'The round is not in flight');
    const b = one(this.db, "SELECT * FROM crash_bets WHERE round_id = ? AND user_id = ? AND slot = ? AND status = 'active'", r.id, userId, slot);
    if (!b) throw conflict('NO_ACTIVE_BET', 'You have no active bet in this round');
    const m = multiplierAt(now - r.started_at);
    if (m >= r.crash_point) {
      this.crash(now);
      throw conflict('TOO_LATE', `Crashed at ${r.crash_point.toFixed(2)}x`);
    }
    this.settleCashout(b, m, now);
    this.publishPlayers();
    return this.myBet(userId, slot);
  }

  private settleCashout(b: Row, m: number, now: number): void {
    const p = computePayout(b.stake, m, taxOf(getSettings(this.db)));
    tx(this.db, () => {
      const r = this.db.prepare("UPDATE crash_bets SET status = 'cashed_out', cashout_at = ?, payout = ? WHERE id = ? AND status = 'active'").run(m, p.payout, b.id);
      if (Number(r.changes) === 1) post(this.db, b.user_id, p.payout, 'crash_payout', `crash:${b.round_id}`, `Crash round #${b.round_id}${b.slot ? ' bet 2' : ''} cashed out at ${m.toFixed(2)}x`, now);
    });
  }

  private publish(now: number): void {
    bus.publish('crash:state', this.state(now));
  }

  private publishPlayers(): void {
    bus.publish('crash:players', this.players());
  }
}
