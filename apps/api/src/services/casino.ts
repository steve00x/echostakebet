// Original casino games: Dice and Mines. Provably fair with a server seed (its
// hash is shown in advance), a client seed the player can change, and a nonce
// that counts the player's games. Rotating the seed reveals the old server seed
// so every past game can be checked.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { getSettings, maxPayoutCents, taxOf } from './settings.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { computePayout, toCents } from '../../../../packages/shared/money.ts';
import {
  CASINO_LIMITS, diceChance, diceMultiplier, diceRoll, diceWins, dieFace, floatsFromBytes, hmacMessage, minePositions, minesMultiplier,
  twoDiceMultiplier, twoDiceWins, wheelIndex, wheelSegments, type TwoDiceBet, type WheelRisk,
} from '../../../../packages/shared/casino.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const newClientSeed = () => randomBytes(8).toString('hex');

/** The first `count` floats for a game. */
export function gameFloats(serverSeed: string, clientSeed: string, nonce: number, count: number): number[] {
  const out: number[] = [];
  for (let cursor = 0; out.length < count; cursor++) {
    out.push(...floatsFromBytes(createHmac('sha256', serverSeed).update(hmacMessage(clientSeed, nonce, cursor)).digest()));
  }
  return out.slice(0, count);
}

const GAME_NAME = { dice: 'Number Roll', mines: 'Mines', twodice: 'Dice', wheel: 'Spin & Win' } as const;
type Game = keyof typeof GAME_NAME;

export class Casino {
  db: DB;
  constructor(db: DB) {
    this.db = db;
  }

  private activeSeed(userId: number): Row {
    let s = one(this.db, 'SELECT * FROM casino_seeds WHERE user_id = ? AND active = 1', userId);
    if (!s) {
      const server = randomBytes(32).toString('hex');
      run(this.db, 'INSERT INTO casino_seeds (user_id, server_seed, server_hash, client_seed, created_at) VALUES (?, ?, ?, ?, ?)', userId, server, sha256(server), newClientSeed(), Date.now());
      s = one(this.db, 'SELECT * FROM casino_seeds WHERE user_id = ? AND active = 1', userId)!;
    }
    return s;
  }

  seedInfo(userId: number) {
    const s = this.activeSeed(userId);
    return { serverHash: s.server_hash as string, clientSeed: s.client_seed as string, nonce: s.nonce as number };
  }

  /** Reveals the current server seed and starts a new pair. */
  rotateSeed(userId: number, clientSeed?: string, now = Date.now()) {
    return tx(this.db, () => {
      if (one(this.db, "SELECT 1 FROM casino_rounds WHERE user_id = ? AND status = 'active'", userId)) {
        throw conflict('GAME_IN_PROGRESS', 'Finish your Mines game before changing seeds');
      }
      const old = this.activeSeed(userId);
      run(this.db, 'UPDATE casino_seeds SET active = 0, revealed_at = ? WHERE id = ?', now, old.id);
      const server = randomBytes(32).toString('hex');
      run(this.db, 'INSERT INTO casino_seeds (user_id, server_seed, server_hash, client_seed, created_at) VALUES (?, ?, ?, ?, ?)', userId, server, sha256(server), clientSeed || newClientSeed(), now);
      return {
        previous: { serverSeed: old.server_seed as string, serverHash: old.server_hash as string, clientSeed: old.client_seed as string, nonce: old.nonce as number },
        current: this.seedInfo(userId),
      };
    });
  }

  private checks(userId: number, stakeKes: number, now: number) {
    const user = getActiveUser(this.db, userId);
    assertNotExcluded(user, now);
    if (!getSettings(this.db).casinoEnabled) throw forbidden('CASINO_PAUSED', 'Casino games are temporarily unavailable');
    if (!Number.isInteger(stakeKes) || stakeKes < CASINO_LIMITS.minStakeKes || stakeKes > CASINO_LIMITS.maxStakeKes) {
      throw badRequest('INVALID_STAKE', `Stake between KES ${CASINO_LIMITS.minStakeKes} and KES ${CASINO_LIMITS.maxStakeKes.toLocaleString()}`);
    }
  }

  /** Takes the stake and the next nonce. Must run inside tx(). */
  private begin(userId: number, game: Game, stake: number, params: object, now: number) {
    if (balance(this.db, userId) < stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
    const seed = this.activeSeed(userId);
    const nonce = seed.nonce as number;
    run(this.db, 'UPDATE casino_seeds SET nonce = nonce + 1 WHERE id = ?', seed.id);
    const { id } = run(
      this.db,
      "INSERT INTO casino_rounds (user_id, game, seed_id, nonce, stake, params, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)",
      userId, game, seed.id, nonce, stake, JSON.stringify(params), now,
    );
    post(this.db, userId, -stake, 'casino_stake', `casino:${id}`, `${GAME_NAME[game]} #${id} stake`, now);
    return { id, seed, nonce };
  }

  private settle(round: Row, multiplier: number, won: boolean, state: object, now: number) {
    const s = getSettings(this.db);
    const p = won ? computePayout(round.stake, multiplier, taxOf(s), maxPayoutCents(s)) : null;
    run(
      this.db,
      'UPDATE casino_rounds SET status = ?, multiplier = ?, payout = ?, wht = ?, state = ?, settled_at = ? WHERE id = ?',
      won ? 'won' : 'lost', multiplier, p?.payout ?? 0, p?.wht ?? 0, JSON.stringify(state), now, round.id,
    );
    if (p && p.payout > 0) post(this.db, round.user_id, p.payout, 'casino_payout', `casino:${round.id}`, `${GAME_NAME[round.game as keyof typeof GAME_NAME]} #${round.id} won at ${multiplier}x`, now);
  }

  dice(userId: number, input: { stake: number; target: number; over: boolean }, now = Date.now()) {
    this.checks(userId, input.stake, now);
    const target = Math.round(input.target * 100) / 100;
    const chance = diceChance(target, input.over);
    if (!(chance >= CASINO_LIMITS.minChance && chance <= CASINO_LIMITS.maxChance)) {
      throw badRequest('INVALID_TARGET', `Pick a win chance between ${CASINO_LIMITS.minChance}% and ${CASINO_LIMITS.maxChance}%`);
    }
    const edge = getSettings(this.db).casinoEdge;
    const multiplier = diceMultiplier(target, input.over, edge);
    const id = tx(this.db, () => {
      const g = this.begin(userId, 'dice', toCents(input.stake), { target, over: input.over }, now);
      const roll = diceRoll(gameFloats(g.seed.server_seed, g.seed.client_seed, g.nonce, 1)[0]!);
      const won = diceWins(roll, target, input.over);
      this.settle(one(this.db, 'SELECT * FROM casino_rounds WHERE id = ?', g.id)!, won ? multiplier : 0, won, { roll }, now);
      return g.id;
    });
    return { round: this.roundDTO(id), balance: balance(this.db, userId) };
  }

  /** Two real dice: bet on the total (under 7, 7, over 7, an exact total) or doubles. */
  twoDice(userId: number, input: { stake: number; bet: TwoDiceBet; sum?: number }, now = Date.now()) {
    this.checks(userId, input.stake, now);
    const multiplier = twoDiceMultiplier(input.bet, getSettings(this.db).casinoEdge, input.sum);
    if (!multiplier) throw badRequest('INVALID_BET', 'Choose a total between 2 and 12');
    const id = tx(this.db, () => {
      const g = this.begin(userId, 'twodice', toCents(input.stake), { bet: input.bet, sum: input.bet === 'sum' ? input.sum : undefined }, now);
      const [f0, f1] = gameFloats(g.seed.server_seed, g.seed.client_seed, g.nonce, 2);
      const dice = [dieFace(f0!), dieFace(f1!)] as [number, number];
      const won = twoDiceWins(input.bet, dice[0], dice[1], input.sum);
      this.settle(one(this.db, 'SELECT * FROM casino_rounds WHERE id = ?', g.id)!, won ? multiplier : 0, won, { dice }, now);
      return g.id;
    });
    return { round: this.roundDTO(id), balance: balance(this.db, userId) };
  }

  /** Spin & Win: one spin of a 20-segment wheel; every segment is equally likely. */
  wheel(userId: number, input: { stake: number; risk: WheelRisk }, now = Date.now()) {
    this.checks(userId, input.stake, now);
    const segments = wheelSegments(input.risk, getSettings(this.db).casinoEdge);
    const id = tx(this.db, () => {
      const g = this.begin(userId, 'wheel', toCents(input.stake), { risk: input.risk }, now);
      const segment = wheelIndex(gameFloats(g.seed.server_seed, g.seed.client_seed, g.nonce, 1)[0]!);
      const multiplier = segments[segment]!;
      this.settle(one(this.db, 'SELECT * FROM casino_rounds WHERE id = ?', g.id)!, multiplier, multiplier > 0, { segment }, now);
      return g.id;
    });
    return { round: this.roundDTO(id), balance: balance(this.db, userId) };
  }

  activeMines(userId: number) {
    const r = one(this.db, "SELECT id FROM casino_rounds WHERE user_id = ? AND game = 'mines' AND status = 'active'", userId);
    return r ? this.roundDTO(r.id) : null;
  }

  minesStart(userId: number, input: { stake: number; mines: number }, now = Date.now()) {
    this.checks(userId, input.stake, now);
    if (!Number.isInteger(input.mines) || input.mines < CASINO_LIMITS.minMines || input.mines > CASINO_LIMITS.maxMines) {
      throw badRequest('INVALID_MINES', `Choose between ${CASINO_LIMITS.minMines} and ${CASINO_LIMITS.maxMines} mines`);
    }
    const id = tx(this.db, () => {
      if (one(this.db, "SELECT 1 FROM casino_rounds WHERE user_id = ? AND game = 'mines' AND status = 'active'", userId)) {
        throw conflict('GAME_IN_PROGRESS', 'You already have a Mines game in progress');
      }
      const g = this.begin(userId, 'mines', toCents(input.stake), { mines: input.mines }, now);
      const mines = minePositions(gameFloats(g.seed.server_seed, g.seed.client_seed, g.nonce, CASINO_LIMITS.tiles), input.mines);
      run(this.db, 'UPDATE casino_rounds SET state = ? WHERE id = ?', JSON.stringify({ revealed: [], mines }), g.id);
      return g.id;
    });
    return { round: this.roundDTO(id), balance: balance(this.db, userId) };
  }

  private activeRound(userId: number): Row {
    const r = one(this.db, "SELECT * FROM casino_rounds WHERE user_id = ? AND game = 'mines' AND status = 'active'", userId);
    if (!r) throw conflict('NO_GAME', 'Start a Mines game first');
    return r;
  }

  minesReveal(userId: number, tile: number, now = Date.now()) {
    if (!Number.isInteger(tile) || tile < 0 || tile >= CASINO_LIMITS.tiles) throw badRequest('INVALID_TILE', 'Pick a tile on the board');
    const id = tx(this.db, () => {
      const r = this.activeRound(userId);
      const st = JSON.parse(r.state) as { revealed: number[]; mines: number[] };
      const mines = JSON.parse(r.params).mines as number;
      if (st.revealed.includes(tile)) throw conflict('ALREADY_OPEN', 'That tile is already open');
      if (st.mines.includes(tile)) {
        this.settle(r, 0, false, { ...st, hit: tile }, now);
        return r.id;
      }
      st.revealed.push(tile);
      const safeLeft = CASINO_LIMITS.tiles - mines - st.revealed.length;
      if (safeLeft === 0) this.settle(r, minesMultiplier(st.revealed.length, mines, getSettings(this.db).casinoEdge), true, st, now);
      else run(this.db, 'UPDATE casino_rounds SET state = ? WHERE id = ?', JSON.stringify(st), r.id);
      return r.id;
    });
    return { round: this.roundDTO(id), balance: balance(this.db, userId) };
  }

  minesCashout(userId: number, now = Date.now()) {
    const id = tx(this.db, () => {
      const r = this.activeRound(userId);
      const st = JSON.parse(r.state) as { revealed: number[]; mines: number[] };
      if (!st.revealed.length) throw conflict('NOTHING_TO_CASH', 'Open at least one tile before cashing out');
      const mines = JSON.parse(r.params).mines as number;
      this.settle(r, minesMultiplier(st.revealed.length, mines, getSettings(this.db).casinoEdge), true, st, now);
      return r.id;
    });
    return { round: this.roundDTO(id), balance: balance(this.db, userId) };
  }

  roundDTO(id: number) {
    const r = one(this.db, 'SELECT r.*, s.server_hash, s.server_seed, s.client_seed, s.revealed_at FROM casino_rounds r JOIN casino_seeds s ON s.id = r.seed_id WHERE r.id = ?', id);
    if (!r) throw notFound('Game not found');
    const params = JSON.parse(r.params);
    const state = JSON.parse(r.state);
    const edge = getSettings(this.db).casinoEdge;
    const done = r.status !== 'active';
    const base = {
      id: r.id as number, game: r.game as Game, stake: r.stake as number, status: r.status as string,
      multiplier: r.multiplier as number, payout: r.payout as number, createdAt: r.created_at as number,
      fairness: { serverHash: r.server_hash as string, clientSeed: r.client_seed as string, nonce: r.nonce as number, serverSeed: r.revealed_at ? (r.server_seed as string) : null },
    };
    if (r.game === 'wheel') {
      return { ...base, wheel: { risk: params.risk as WheelRisk, segment: state.segment as number, segments: wheelSegments(params.risk, edge) } };
    }
    if (r.game === 'twodice') {
      return { ...base, twoDice: { bet: params.bet as TwoDiceBet, sum: (params.sum ?? null) as number | null, dice: state.dice as [number, number], payoutMultiplier: twoDiceMultiplier(params.bet, edge, params.sum) } };
    }
    if (r.game === 'dice') {
      return { ...base, dice: { target: params.target as number, over: params.over as boolean, roll: state.roll as number, chance: diceChance(params.target, params.over), payoutMultiplier: diceMultiplier(params.target, params.over, edge) } };
    }
    const revealed = (state.revealed ?? []) as number[];
    return {
      ...base,
      mines: {
        count: params.mines as number,
        revealed,
        hit: (state.hit ?? null) as number | null,
        mines: done ? (state.mines as number[]) : null, // hidden while playing
        current: minesMultiplier(revealed.length, params.mines, edge),
        next: revealed.length < CASINO_LIMITS.tiles - params.mines ? minesMultiplier(revealed.length + 1, params.mines, edge) : null,
      },
    };
  }

  history(userId: number, limit = 30) {
    return all(this.db, "SELECT id FROM casino_rounds WHERE user_id = ? AND status != 'active' ORDER BY id DESC LIMIT ?", userId, limit).map((r) => this.roundDTO(r.id));
  }
}
