// Ludo against the computer, for a stake. The server runs the whole game:
// it rolls every die (provably fair: HMAC of a secret seed whose hash the
// player sees at the start; the seed and every roll are shown at the end),
// checks every move and plays the computer's turns with a fixed strategy.
import { createHash, randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { getSettings, maxPayoutCents, taxOf } from './settings.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { gameFloats } from './casino.ts';
import { computePayout, toCents } from '../../../../packages/shared/money.ts';
import { CASINO_LIMITS, dieFace } from '../../../../packages/shared/casino.ts';
import {
  applyMove, chooseMove, finishedCount, legalMoves, other, TOKENS_TO_WIN, type LudoBoard, type LudoMode, type Side,
} from '../../../../packages/shared/ludo.ts';

export interface LudoEvent {
  side: Side;
  roll: number;
  token: number | null;
  from: number | null;
  to: number | null;
  captured: number[];
  note?: 'no-move' | 'three-sixes' | 'extra-roll' | 'start';
}
interface LudoState {
  board: LudoBoard;
  turn: Side;
  phase: 'roll' | 'move' | 'done';
  dice: number | null;
  legal: number[];
  sixes: number;
  rolls: number;
  rollLog: { side: Side; value: number }[];
  winner: Side | null;
  first: Side;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const LUDO_LIMITS = { minStakeKes: CASINO_LIMITS.minStakeKes, maxStakeKes: CASINO_LIMITS.maxStakeKes };

/** The die for roll number `i` (roll 0 is the coin toss for who starts). */
export const ludoFloat = (serverSeed: string, clientSeed: string, i: number) => gameFloats(serverSeed, clientSeed, i, 1)[0]!;

export class Ludo {
  db: DB;
  constructor(db: DB) {
    this.db = db;
  }

  private load(userId: number): Row {
    const g = one(this.db, "SELECT * FROM ludo_games WHERE user_id = ? AND status = 'active'", userId);
    if (!g) throw conflict('NO_GAME', 'Start a game of Ludo first');
    return g;
  }

  private roll(g: Row, st: LudoState, side: Side): number {
    const value = dieFace(ludoFloat(g.server_seed, g.client_seed, st.rolls));
    st.rolls++;
    st.rollLog.push({ side, value });
    return value;
  }

  /** One die roll for `side`, then the move (computer) or a wait for the player's choice. */
  private takeRoll(g: Row, st: LudoState, side: Side, events: LudoEvent[]) {
    const value = this.roll(g, st, side);
    st.sixes = value === 6 ? st.sixes + 1 : 0;
    if (st.sixes === 3) {
      events.push({ side, roll: value, token: null, from: null, to: null, captured: [], note: 'three-sixes' });
      this.endTurn(st, side);
      return;
    }
    const legal = legalMoves(st.board, side, value);
    if (!legal.length) {
      events.push({ side, roll: value, token: null, from: null, to: null, captured: [], note: 'no-move' });
      if (value === 6) st.phase = 'roll'; // a 6 still earns another roll
      else this.endTurn(st, side);
      return;
    }
    if (side === 'cpu' || legal.length === 1) {
      this.move(g, st, side, side === 'cpu' ? chooseMove(st.board, side, value) : legal[0]!, value, events);
      return;
    }
    st.phase = 'move';
    st.dice = value;
    st.legal = legal;
  }

  private move(g: Row, st: LudoState, side: Side, token: number, value: number, events: LudoEvent[]) {
    const r = applyMove(st.board, side, token, value);
    st.board = r.board;
    st.dice = null;
    st.legal = [];
    const extra = value === 6 || r.captured.length > 0 || r.finished;
    events.push({ side, roll: value, token, from: r.from, to: r.to, captured: r.captured, note: extra ? 'extra-roll' : undefined });
    if (finishedCount(st.board, side) >= TOKENS_TO_WIN[g.mode as LudoMode]) {
      st.phase = 'done';
      st.winner = side;
      return;
    }
    if (extra) st.phase = 'roll';
    else this.endTurn(st, side);
  }

  private endTurn(st: LudoState, side: Side) {
    st.turn = other(side);
    st.phase = 'roll';
    st.sixes = 0;
    st.dice = null;
    st.legal = [];
  }

  /** Plays the computer until it is the player's turn again (or the game ends). */
  private computerTurns(g: Row, st: LudoState, events: LudoEvent[]) {
    for (let guard = 0; st.turn === 'cpu' && st.phase !== 'done' && guard < 300; guard++) this.takeRoll(g, st, 'cpu', events);
  }

  private save(g: Row, st: LudoState, now: number) {
    if (st.phase === 'done') {
      const won = st.winner === 'you';
      const s = getSettings(this.db);
      const p = won ? computePayout(g.stake, g.multiplier, taxOf(s), maxPayoutCents(s)) : null;
      run(this.db, 'UPDATE ludo_games SET state = ?, status = ?, payout = ?, wht = ?, updated_at = ?, settled_at = ? WHERE id = ?', JSON.stringify(st), won ? 'won' : 'lost', p?.payout ?? 0, p?.wht ?? 0, now, now, g.id);
      if (p && p.payout > 0) post(this.db, g.user_id, p.payout, 'casino_payout', `ludo:${g.id}`, `Ludo #${g.id} won`, now);
    } else {
      run(this.db, 'UPDATE ludo_games SET state = ?, updated_at = ? WHERE id = ?', JSON.stringify(st), now, g.id);
    }
  }

  start(userId: number, input: { stake: number; mode: LudoMode }, now = Date.now()) {
    const user = getActiveUser(this.db, userId);
    assertNotExcluded(user, now);
    const s = getSettings(this.db);
    if (!s.ludoEnabled) throw forbidden('LUDO_PAUSED', 'Ludo is temporarily unavailable');
    if (!Number.isInteger(input.stake) || input.stake < LUDO_LIMITS.minStakeKes || input.stake > LUDO_LIMITS.maxStakeKes) {
      throw badRequest('INVALID_STAKE', `Stake between KES ${LUDO_LIMITS.minStakeKes} and KES ${LUDO_LIMITS.maxStakeKes.toLocaleString()}`);
    }
    const stake = toCents(input.stake);
    const events: LudoEvent[] = [];
    const id = tx(this.db, () => {
      if (one(this.db, "SELECT 1 FROM ludo_games WHERE user_id = ? AND status = 'active'", userId)) throw conflict('GAME_IN_PROGRESS', 'You already have a Ludo game in progress');
      if (balance(this.db, userId) < stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
      const server = randomBytes(32).toString('hex');
      const client = randomBytes(8).toString('hex');
      // Roll 0 is a fair coin toss for who goes first.
      const first: Side = ludoFloat(server, client, 0) < 0.5 ? 'you' : 'cpu';
      const st: LudoState = {
        board: { you: [-1, -1, -1, -1], cpu: [-1, -1, -1, -1] }, turn: first, phase: 'roll', dice: null, legal: [],
        sixes: 0, rolls: 1, rollLog: [], winner: null, first,
      };
      const { id } = run(
        this.db,
        'INSERT INTO ludo_games (user_id, mode, stake, multiplier, server_seed, server_hash, client_seed, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        userId, input.mode, stake, s.ludoMultiplier, server, sha256(server), client, JSON.stringify(st), now, now,
      );
      post(this.db, userId, -stake, 'casino_stake', `ludo:${id}`, `Ludo #${id} stake`, now);
      const g = one(this.db, 'SELECT * FROM ludo_games WHERE id = ?', id)!;
      events.push({ side: first, roll: 0, token: null, from: null, to: null, captured: [], note: 'start' });
      this.computerTurns(g, st, events);
      this.save(g, st, now);
      return id;
    });
    return { game: this.dto(id, events), balance: balance(this.db, userId) };
  }

  rollDice(userId: number, now = Date.now()) {
    const events: LudoEvent[] = [];
    const id = tx(this.db, () => {
      const g = this.load(userId);
      const st = JSON.parse(g.state) as LudoState;
      if (st.turn !== 'you' || st.phase !== 'roll') throw conflict('NOT_YOUR_ROLL', st.phase === 'move' ? 'Choose a token to move first' : "It isn't your turn");
      this.takeRoll(g, st, 'you', events);
      this.computerTurns(g, st, events);
      this.save(g, st, now);
      return g.id as number;
    });
    return { game: this.dto(id, events), balance: balance(this.db, userId) };
  }

  moveToken(userId: number, token: number, now = Date.now()) {
    const events: LudoEvent[] = [];
    const id = tx(this.db, () => {
      const g = this.load(userId);
      const st = JSON.parse(g.state) as LudoState;
      if (st.turn !== 'you' || st.phase !== 'move' || st.dice == null) throw conflict('NOT_YOUR_MOVE', 'Roll the dice first');
      if (!st.legal.includes(token)) throw badRequest('ILLEGAL_MOVE', 'That token cannot move with this roll');
      this.move(g, st, 'you', token, st.dice, events);
      this.computerTurns(g, st, events);
      this.save(g, st, now);
      return g.id as number;
    });
    return { game: this.dto(id, events), balance: balance(this.db, userId) };
  }

  resign(userId: number, now = Date.now()) {
    const id = tx(this.db, () => {
      const g = this.load(userId);
      const st = JSON.parse(g.state) as LudoState;
      st.phase = 'done';
      st.winner = 'cpu';
      this.save(g, st, now);
      return g.id as number;
    });
    return { game: this.dto(id, []), balance: balance(this.db, userId) };
  }

  active(userId: number) {
    const g = one(this.db, "SELECT id FROM ludo_games WHERE user_id = ? AND status = 'active'", userId);
    return g ? this.dto(g.id, []) : null;
  }

  dto(id: number, events: LudoEvent[]) {
    const g = one(this.db, 'SELECT * FROM ludo_games WHERE id = ?', id);
    if (!g) throw notFound('Game not found');
    const st = JSON.parse(g.state) as LudoState;
    const done = g.status !== 'active';
    return {
      id: g.id as number, mode: g.mode as LudoMode, stake: g.stake as number, multiplier: g.multiplier as number,
      status: g.status as string, payout: g.payout as number, createdAt: g.created_at as number,
      board: st.board, turn: st.turn, phase: st.phase, dice: st.dice, legal: st.legal, winner: st.winner, first: st.first,
      need: TOKENS_TO_WIN[g.mode as LudoMode],
      events,
      fairness: {
        serverHash: g.server_hash as string, clientSeed: g.client_seed as string,
        serverSeed: done ? (g.server_seed as string) : null,
        rolls: done ? st.rollLog : null,
      },
    };
  }

  history(userId: number, limit = 20) {
    return all(this.db, "SELECT id, mode, stake, status, payout, created_at FROM ludo_games WHERE user_id = ? AND status != 'active' ORDER BY id DESC LIMIT ?", userId, limit).map((r) => ({
      id: r.id as number, mode: r.mode as LudoMode, stake: r.stake as number, status: r.status as string, payout: r.payout as number, createdAt: r.created_at as number,
    }));
  }
}
