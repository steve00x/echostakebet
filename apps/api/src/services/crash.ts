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
import { CRASH_MAX, multiplierAt } from '../../../../packages/shared/crash.ts';
import { computePayout, toCents } from '../../../../packages/shared/money.ts';
import { maskPhone } from '../../../../packages/shared/phone.ts';
import type { CrashStateDTO } from '../../../../packages/shared/types.ts';

export const CRASH_LIMITS = { minStakeKes: 10, maxStakeKes: 20_000, minAuto: 1.01, maxAuto: CRASH_MAX };
const HOUSE_EDGE = 0.03;

export function crashPointFromSeed(seed: string): number {
  const h = createHmac('sha256', seed).update('echostake-crash').digest('hex');
  const r = parseInt(h.slice(0, 13), 16) / 2 ** 52; // uniform [0, 1)
  const point = Math.floor((100 * (1 - HOUSE_EDGE)) / (1 - r)) / 100;
  return Math.min(CRASH_MAX, Math.max(1, point));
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
      'SELECT cb.stake, cb.cashout_at, cb.payout, cb.status, u.phone FROM crash_bets cb JOIN users u ON u.id = cb.user_id WHERE cb.round_id = ? ORDER BY cb.stake DESC LIMIT 50',
      this.round.id,
    ).map((p) => ({ player: maskPhone(p.phone), stake: p.stake, cashoutAt: p.cashout_at, payout: p.payout, status: p.status }));
  }

  history(limit = 20) {
    return all(this.db, 'SELECT id, crash_point, server_seed, seed_hash FROM crash_rounds WHERE crashed_at IS NOT NULL AND started_at IS NOT NULL ORDER BY id DESC LIMIT ?', limit).map((r) => ({
      roundId: r.id, crashPoint: r.crash_point, serverSeed: r.server_seed, seedHash: r.seed_hash,
    }));
  }

  myBet(userId: number) {
    if (!this.round) return null;
    const b = one(this.db, 'SELECT stake, auto_cashout, cashout_at, payout, status FROM crash_bets WHERE round_id = ? AND user_id = ?', this.round.id, userId);
    return b ? { roundId: this.round.id, stake: b.stake, autoCashout: b.auto_cashout, cashoutAt: b.cashout_at, payout: b.payout, status: b.status } : null;
  }

  placeBet(userId: number, stakeKes: number, autoCashout: number | null, now = Date.now()) {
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
      if (one(this.db, 'SELECT id FROM crash_bets WHERE round_id = ? AND user_id = ?', roundId, userId)) {
        throw conflict('ALREADY_BET', 'You already have a bet in this round');
      }
      if (balance(this.db, userId) < stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
      run(this.db, 'INSERT INTO crash_bets (round_id, user_id, stake, auto_cashout, created_at) VALUES (?, ?, ?, ?, ?)', roundId, userId, stake, autoCashout, now);
      post(this.db, userId, -stake, 'crash_stake', `crash:${roundId}`, `Crash round #${roundId} stake`, now);
    });
    this.publishPlayers();
    return this.myBet(userId);
  }

  cashout(userId: number, now = Date.now()) {
    const r = this.round;
    if (!r || this.phase !== 'running') throw conflict('NOT_RUNNING', 'The round is not in flight');
    const b = one(this.db, "SELECT * FROM crash_bets WHERE round_id = ? AND user_id = ? AND status = 'active'", r.id, userId);
    if (!b) throw conflict('NO_ACTIVE_BET', 'You have no active bet in this round');
    const m = multiplierAt(now - r.started_at);
    if (m >= r.crash_point) {
      this.crash(now);
      throw conflict('TOO_LATE', `Crashed at ${r.crash_point.toFixed(2)}x`);
    }
    this.settleCashout(b, m, now);
    this.publishPlayers();
    return this.myBet(userId);
  }

  private settleCashout(b: Row, m: number, now: number): void {
    const p = computePayout(b.stake, m, taxOf(getSettings(this.db)));
    tx(this.db, () => {
      const r = this.db.prepare("UPDATE crash_bets SET status = 'cashed_out', cashout_at = ?, payout = ? WHERE id = ? AND status = 'active'").run(m, p.payout, b.id);
      if (Number(r.changes) === 1) post(this.db, b.user_id, p.payout, 'crash_payout', `crash:${b.round_id}`, `Crash round #${b.round_id} cashed out at ${m.toFixed(2)}x`, now);
    });
  }

  private publish(now: number): void {
    bus.publish('crash:state', this.state(now));
  }

  private publishPlayers(): void {
    bus.publish('crash:players', this.players());
  }
}
