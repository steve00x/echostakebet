// EchoStake Pool: matches, matchmaking, private rooms, tournaments, the
// computer opponent, progression and cosmetics. Free to play: XP, coins (for
// looks only, never bought or cashed out) and a rating.
//
// Anti-cheat: players only send a shot (aim, power, spin, and where they put the
// cue ball when they have ball in hand). The server checks it's their turn and
// the shot is valid, runs the physics and the rules itself (packages/shared/pool.ts)
// and its result is the only one that counts. Apps replay the same shot to show it.
import { randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound, tooMany } from '../lib/errors.ts';
import { bus } from '../lib/events.ts';
import { avatarOf } from '../../../../packages/shared/avatars.ts';
import { maskPhone } from '../../../../packages/shared/phone.ts';
import {
  applyShot, canPlace, newGame, POCKETS, TABLE, targetsFor, timeoutTurn, validShot, HEAD_STRING_X,
  type PoolState, type Shot, type Vec,
} from '../../../../packages/shared/pool.ts';
import { ACHIEVEMENTS, DEFAULT_ITEMS, EMOTES, itemById, levelOf, POOL_ITEMS, TURN_SECONDS, type ItemKind } from '../../../../packages/shared/pool-items.ts';
import { getActiveUser } from './users.ts';
import { notify } from './notifications.ts';
import { presenceFor } from './presence.ts';

const SEC = 1000;
const BOT_NAMES = ['EchoBot Ace', 'EchoBot Rookie', 'EchoBot Shark', 'EchoBot Pro', 'EchoBot Cushion', 'EchoBot Spin', 'EchoBot Break', 'EchoBot Eight'];
/** Quick Match waits this long for a real opponent before the computer joins. */
export const QUICK_WAIT_MS = 12 * SEC;
/** Extra time on top of a shot's replay before the next turn clock starts. */
const REPLAY_PAD_MS = 1500;
/** Matches shorter than this earn no rewards (anti-farming). */
export const MIN_REWARDED_SHOTS = 4;

// ---------- profiles ----------

function profileRow(db: DB, userId: number): Row {
  let p = one(db, 'SELECT * FROM pool_profiles WHERE user_id = ?', userId);
  if (!p) {
    run(db, 'INSERT OR IGNORE INTO pool_profiles (user_id, updated_at) VALUES (?, ?)', userId, Date.now());
    p = one(db, 'SELECT * FROM pool_profiles WHERE user_id = ?', userId)!;
  }
  return p;
}
const parse = <T>(s: unknown, d: T): T => {
  try {
    return s ? (JSON.parse(String(s)) as T) : d;
  } catch {
    return d;
  }
};

/** VIP right now (gold crown): unlocks the VIP-only cue and cloth. */
const isVip = (db: DB, userId: number, now = Date.now()) => ((one(db, 'SELECT vip_until FROM users WHERE id = ?', userId)?.vip_until ?? 0) as number) > now;
/** What's equipped, with VIP-only items swapped back to the defaults once VIP has ended. */
function effectiveEquipped(raw: string | null, vip: boolean) {
  const eq = { ...DEFAULT_ITEMS, ...parse<Record<string, string>>(raw, {}) } as Record<string, string>;
  for (const k of Object.keys(eq)) if (!vip && itemById(eq[k]!)?.vip) eq[k] = (DEFAULT_ITEMS as Record<string, string>)[k]!;
  return eq as typeof DEFAULT_ITEMS & Record<string, string>;
}

export function poolProfile(db: DB, userId: number) {
  const u = getActiveUser(db, userId);
  const p = profileRow(db, userId);
  const vip = isVip(db, userId);
  const equipped = effectiveEquipped(p.equipped, vip);
  return {
    userId,
    name: (u.username as string | null) ?? maskPhone(u.phone),
    avatar: avatarOf(u.id, u.avatar),
    xp: p.xp as number,
    level: levelOf(p.xp),
    coins: p.coins as number,
    rating: p.rating as number,
    wins: p.wins as number,
    losses: p.losses as number,
    streak: p.streak as number,
    bestStreak: p.best_streak as number,
    accuracy: p.shots ? Math.round(((p.pots as number) / (p.shots as number)) * 100) : null,
    practice: { shots: p.practice_shots as number, pots: p.practice_pots as number },
    owned: unlockedItems(p, vip),
    vip,
    equipped,
    achievements: parse<string[]>(p.achievements, []),
  };
}

/** Free items, items bought, and items unlocked by level or achievement. */
function unlockedItems(p: Row, vip = false): string[] {
  const bought = parse<string[]>(p.owned, []);
  const ach = parse<string[]>(p.achievements, []);
  const lvl = levelOf(p.xp);
  return POOL_ITEMS.filter((i) => (i.vip ? vip : (i.price === 0 && !i.level && !i.achievement) || bought.includes(i.id) || (i.level && lvl >= i.level) || (i.achievement && ach.includes(i.achievement)))).map((i) => i.id);
}

export function buyItem(db: DB, userId: number, itemId: string) {
  const item = itemById(itemId);
  if (!item) throw notFound('Item not found');
  if (item.price <= 0) throw badRequest('NOT_FOR_SALE', item.vip ? 'For VIP members only' : item.level ? `Unlocks at level ${item.level}` : 'Unlocked by an achievement');
  tx(db, () => {
    const p = profileRow(db, userId);
    const owned = parse<string[]>(p.owned, []);
    if (owned.includes(itemId)) throw conflict('OWNED', 'You already have this');
    if ((p.coins as number) < item.price) throw badRequest('NOT_ENOUGH_COINS', `You need ${item.price - (p.coins as number)} more coins`);
    run(db, 'UPDATE pool_profiles SET coins = coins - ?, owned = ?, updated_at = ? WHERE user_id = ?', item.price, JSON.stringify([...owned, itemId]), Date.now(), userId);
  });
  return poolProfile(db, userId);
}

export function equipItem(db: DB, userId: number, itemId: string) {
  const item = itemById(itemId);
  if (!item) throw notFound('Item not found');
  const p = profileRow(db, userId);
  if (!unlockedItems(p, isVip(db, userId)).includes(itemId)) throw forbidden('LOCKED', item.vip ? 'For VIP members only' : 'Unlock it first');
  const eq = { ...parse<Record<string, string>>(p.equipped, {}), [item.kind]: itemId };
  run(db, 'UPDATE pool_profiles SET equipped = ?, updated_at = ? WHERE user_id = ?', JSON.stringify(eq), Date.now(), userId);
  return poolProfile(db, userId);
}

function award(db: DB, userId: number, ids: string[], now: number) {
  const p = profileRow(db, userId);
  const have = parse<string[]>(p.achievements, []);
  const fresh = ids.filter((id) => !have.includes(id));
  if (!fresh.length) return [];
  run(db, 'UPDATE pool_profiles SET achievements = ?, updated_at = ? WHERE user_id = ?', JSON.stringify([...have, ...fresh]), now, userId);
  for (const id of fresh) {
    const a = ACHIEVEMENTS.find((x) => x.id === id);
    if (a) notify(db, userId, { kind: 'system', title: `${a.icon} Achievement: ${a.name}`, body: a.text, link: '/pool' }, now);
  }
  return fresh;
}

export function recordPractice(db: DB, userId: number, shots: number, pots: number, now = Date.now()) {
  getActiveUser(db, userId);
  const s = Math.max(0, Math.min(500, Math.round(shots)));
  const p = Math.max(0, Math.min(s, Math.round(pots)));
  profileRow(db, userId);
  run(db, 'UPDATE pool_profiles SET practice_shots = practice_shots + ?, practice_pots = practice_pots + ?, xp = xp + ?, updated_at = ? WHERE user_id = ?', s, p, Math.min(40, p * 2), now, userId);
  const after = profileRow(db, userId);
  if ((after.practice_pots as number) >= 100) award(db, userId, ['practice-100'], now);
  return poolProfile(db, userId);
}

// ---------- matches ----------

type Seat = { userId: number | null; bot: string | null };
const seats = (m: Row): [Seat, Seat] => [
  { userId: (m.p1 ?? null) as number | null, bot: (m.bot1 ?? null) as string | null },
  { userId: (m.p2 ?? null) as number | null, bot: (m.bot2 ?? null) as string | null },
];
const seatOf = (m: Row, userId: number): 0 | 1 | null => (m.p1 === userId ? 0 : m.p2 === userId ? 1 : null);
const humans = (m: Row) => [m.p1, m.p2].filter((x): x is number => typeof x === 'number');

function playerCard(db: DB, s: Seat, level?: number) {
  if (s.bot) return { userId: null, name: s.bot, avatar: 'a12', level: level ?? 1, rating: null as number | null, bot: true, streak: 0 };
  if (!s.userId) return null;
  const u = one(db, 'SELECT id, username, phone, avatar FROM users WHERE id = ?', s.userId)!;
  const p = profileRow(db, s.userId);
  return { userId: s.userId, name: (u.username as string | null) ?? maskPhone(u.phone), avatar: avatarOf(u.id, u.avatar), level: levelOf(p.xp), rating: p.rating as number, bot: false, streak: p.streak as number, equipped: effectiveEquipped(p.equipped, isVip(db, s.userId)) };
}

export function matchDTO(db: DB, m: Row, viewer?: number) {
  const st = parse<PoolState | null>(m.state, null);
  const [a, b] = seats(m);
  return {
    id: m.id as number,
    mode: m.mode as 'quick' | 'friends' | 'tournament',
    status: m.status as string,
    code: viewer != null && seatOf(m, viewer) === 0 && m.mode === 'friends' ? ((m.code ?? null) as string | null) : null,
    players: [playerCard(db, a, m.bot_level ?? undefined), playerCard(db, b, m.bot_level ?? undefined)],
    you: viewer != null ? seatOf(m, viewer) : null,
    state: st,
    seq: m.seq as number,
    turnEndsAt: m.status === 'playing' && m.turn_started_at ? (m.turn_started_at as number) + TURN_SECONDS * SEC : null,
    winner: (m.winner ?? null) as 0 | 1 | null,
    endReason: (m.end_reason ?? null) as string | null,
    tournamentId: (m.tournament_id ?? null) as number | null,
    round: (m.round ?? null) as number | null,
    createdAt: m.created_at as number,
  };
}

function publish(db: DB, m: Row, event: string, extra: Record<string, unknown> = {}) {
  const ids = humans(m);
  if (!ids.length) return;
  bus.publish('pool', { userIds: ids, event, payload: { matchId: m.id, ...extra } });
}
const getMatch = (db: DB, id: number) => {
  const m = one(db, 'SELECT * FROM pool_matches WHERE id = ?', id);
  if (!m) throw notFound('Match not found');
  return m;
};

export function myMatch(db: DB, userId: number, id: number) {
  const m = getMatch(db, id);
  if (seatOf(m, userId) === null) throw notFound('Match not found');
  return matchDTO(db, m, userId);
}

/** A live (waiting or playing) match this player is already in. */
function activeMatchOf(db: DB, userId: number) {
  return one(db, "SELECT * FROM pool_matches WHERE (p1 = ? OR p2 = ?) AND status IN ('waiting', 'playing') ORDER BY id DESC LIMIT 1", userId, userId);
}
export function currentMatch(db: DB, userId: number) {
  const m = activeMatchOf(db, userId);
  return m ? matchDTO(db, m, userId) : null;
}

function startMatch(db: DB, id: number, now: number) {
  const first = (randomBytes(1)[0]! % 2) as 0 | 1;
  run(db, "UPDATE pool_matches SET status = 'playing', state = ?, seq = 0, turn_started_at = ?, started_at = ? WHERE id = ?", JSON.stringify(newGame(first)), now + 2500, now, id);
  const m = getMatch(db, id);
  publish(db, m, 'pool:update');
  return m;
}

const botLevelFor = (db: DB, userId: number) => {
  const lvl = levelOf(profileRow(db, userId).xp);
  return lvl < 4 ? 1 : lvl < 12 ? 2 : 3;
};
const pickBot = () => BOT_NAMES[randomBytes(1)[0]! % BOT_NAMES.length]!;

/** Quick Match: join someone waiting, or wait (the computer joins after a few seconds). */
export function quickMatch(db: DB, userId: number, now = Date.now()) {
  getActiveUser(db, userId);
  const mine = activeMatchOf(db, userId);
  if (mine) return matchDTO(db, mine, userId);
  const waiting = one(db, "SELECT * FROM pool_matches WHERE mode = 'quick' AND status = 'waiting' AND p1 != ? AND p2 IS NULL AND bot2 IS NULL AND created_at > ? ORDER BY id LIMIT 1", userId, now - 60 * SEC);
  if (waiting) {
    run(db, 'UPDATE pool_matches SET p2 = ? WHERE id = ?', userId, waiting.id);
    return matchDTO(db, startMatch(db, waiting.id, now), userId);
  }
  const { id } = run(db, "INSERT INTO pool_matches (mode, status, p1, state, created_at) VALUES ('quick', 'waiting', ?, 'null', ?)", userId, now);
  return matchDTO(db, getMatch(db, id), userId);
}

/** Play the computer straight away. */
export function botMatch(db: DB, userId: number, now = Date.now()) {
  getActiveUser(db, userId);
  const mine = activeMatchOf(db, userId);
  if (mine) {
    if (mine.status !== 'waiting' || mine.mode !== 'quick') return matchDTO(db, mine, userId);
    run(db, 'UPDATE pool_matches SET bot2 = ?, bot_level = ? WHERE id = ?', pickBot(), botLevelFor(db, userId), mine.id);
    return matchDTO(db, startMatch(db, mine.id, now), userId);
  }
  const { id } = run(db, "INSERT INTO pool_matches (mode, status, p1, bot2, bot_level, state, created_at) VALUES ('quick', 'waiting', ?, ?, ?, 'null', ?)", userId, pickBot(), botLevelFor(db, userId), now);
  return matchDTO(db, startMatch(db, id, now), userId);
}

const roomCode = () => {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(6);
  return Array.from(b, (x) => A[x % A.length]).join('');
};

/** Play with Friends: a private room with a code to share. */
export function createRoom(db: DB, userId: number, now = Date.now()) {
  getActiveUser(db, userId);
  const mine = activeMatchOf(db, userId);
  if (mine) {
    if (mine.mode === 'friends' && mine.status === 'waiting') return matchDTO(db, mine, userId);
    throw conflict('IN_MATCH', 'Finish or leave your current match first');
  }
  for (let i = 0; i < 5; i++) {
    try {
      const { id } = run(db, "INSERT INTO pool_matches (mode, status, code, p1, state, created_at) VALUES ('friends', 'waiting', ?, ?, 'null', ?)", roomCode(), userId, now);
      return matchDTO(db, getMatch(db, id), userId);
    } catch {
      /* code taken: try another */
    }
  }
  throw conflict('TRY_AGAIN', 'Could not create a room. Try again.');
}

export function joinRoom(db: DB, userId: number, code: string, now = Date.now()) {
  getActiveUser(db, userId);
  const m = one(db, "SELECT * FROM pool_matches WHERE code = ? AND mode = 'friends'", code.trim().toUpperCase());
  if (!m) throw notFound('No room with that code');
  if (seatOf(m, userId) !== null) return matchDTO(db, m, userId);
  if (m.status !== 'waiting' || m.p2) throw conflict('ROOM_FULL', 'That room has already started');
  const mine = activeMatchOf(db, userId);
  if (mine) throw conflict('IN_MATCH', 'Finish or leave your current match first');
  run(db, 'UPDATE pool_matches SET p2 = ? WHERE id = ?', userId, m.id);
  return matchDTO(db, startMatch(db, m.id, now), userId);
}

/** Leave a match that hasn't started (Quick Match search, or your own room). */
export function cancelMatch(db: DB, userId: number, id: number) {
  const m = getMatch(db, id);
  if (seatOf(m, userId) === null) throw notFound('Match not found');
  if (m.status !== 'waiting') throw conflict('STARTED', 'The match has started: resign instead');
  run(db, "UPDATE pool_matches SET status = 'cancelled', finished_at = ? WHERE id = ?", Date.now(), id);
  publish(db, getMatch(db, id), 'pool:update');
}

export function resign(db: DB, userId: number, id: number, now = Date.now()) {
  const m = getMatch(db, id);
  const me = seatOf(m, userId);
  if (me === null) throw notFound('Match not found');
  if (m.status !== 'playing') throw conflict('NOT_PLAYING', 'This match is not being played');
  finish(db, m, (1 - me) as 0 | 1, 'Opponent resigned', now);
}

// ---------- shots ----------

/** A player's shot. The server runs it and its result is final. */
export function takeShot(db: DB, userId: number, id: number, shot: Shot, seq: number, now = Date.now()) {
  const m = getMatch(db, id);
  const me = seatOf(m, userId);
  if (me === null) throw notFound('Match not found');
  if (m.status !== 'playing') throw conflict('NOT_PLAYING', 'This match is not being played');
  if (seq !== m.seq) throw conflict('OUT_OF_DATE', 'The table changed: refresh');
  const state = parse<PoolState>(m.state, newGame());
  if (state.turn !== me) throw forbidden('NOT_YOUR_TURN', "It's not your turn");
  if (m.turn_started_at && now < (m.turn_started_at as number) - 400) throw conflict('WAIT', 'Wait for the last shot to finish');
  const bad = validShot(state, shot);
  if (bad) throw badRequest('INVALID_SHOT', bad);
  return playShot(db, m, state, me, shot, now);
}

function playShot(db: DB, m: Row, state: PoolState, me: 0 | 1, shot: Shot, now: number) {
  const clean: Shot = { dx: shot.dx, dy: shot.dy, power: shot.power, spin: shot.spin, side: shot.side ?? 0, place: shot.place && state.ballInHand ? { x: shot.place.x, y: shot.place.y } : null };
  const { state: next, sim, outcome } = applyShot(state, clean);
  const seq = (m.seq as number) + 1;
  tx(db, () => {
    run(db, 'UPDATE pool_matches SET state = ?, seq = ?, turn_started_at = ? WHERE id = ?', JSON.stringify(next), seq, now + sim.duration * SEC + REPLAY_PAD_MS, m.id);
    run(db, 'INSERT INTO pool_shots (match_id, seq, player, shot, outcome, created_at) VALUES (?, ?, ?, ?, ?, ?)', m.id, seq, me, JSON.stringify(clean), JSON.stringify(outcome), now);
  });
  const after = getMatch(db, m.id);
  publish(db, after, 'pool:shot', { seq, by: me, shot: clean, outcome, before: state, state: next, turnEndsAt: (after.turn_started_at as number) + TURN_SECONDS * SEC });
  // Achievements from this shot.
  const shooter = seats(m)[me].userId;
  if (shooter) {
    const ids: string[] = [];
    if (state.breakShot && outcome.potted.length) ids.push('break-pot');
    if (next.stats[me].run >= 4) ids.push('sharpshooter');
    if (ids.length) award(db, shooter, ids, now);
  }
  if (next.winner !== null) finish(db, after, next.winner, next.endReason ?? 'Game over', now + sim.duration * SEC);
  return { seq, shot: clean, outcome, state: next, duration: sim.duration };
}

// ---------- the computer opponent ----------

const rot = (v: Vec, a: number): Vec => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });

/** Picks a shot: tries potting each target ball into each pocket, keeps the best result. */
export function botShot(state: PoolState, level: number, rand = Math.random): Shot {
  const me = state.turn;
  const R = TABLE.ballR;
  const targets = targetsFor(state, me);
  let place: Vec | null = null;
  const cue0 = state.balls.find((b) => b.n === 0)!;
  // Ball in hand: try a few spots and keep the one with the easiest pot.
  const spots: Vec[] = [];
  if (state.ballInHand) {
    const xs = state.kitchen ? [-0.95, -0.8, -0.65] : [-0.8, -0.4, 0, 0.4, 0.8];
    for (const x of xs) for (const y of [-0.35, 0, 0.35]) if (canPlace(state.balls, { x, y }, state.kitchen)) spots.push({ x, y });
  }
  const starts = spots.length ? spots : [{ x: cue0.x, y: cue0.y }];
  let best: { shot: Shot; score: number } | null = null;
  let sims = 0;
  const budget = level >= 3 ? 36 : level === 2 ? 24 : 14;
  for (const from of starts) {
    for (const n of targets) {
      const ob = state.balls.find((b) => b.n === n && b.on)!;
      for (const pk of POCKETS) {
        if (sims >= budget) break;
        const tx_ = pk.x - ob.x;
        const ty = pk.y - ob.y;
        const tl = Math.sqrt(tx_ * tx_ + ty * ty);
        const gx = ob.x - (tx_ / tl) * 2 * R;
        const gy = ob.y - (ty / tl) * 2 * R;
        const dx = gx - from.x;
        const dy = gy - from.y;
        const dl = Math.sqrt(dx * dx + dy * dy);
        // Cut angle: skip pots that are too thin.
        const cut = (dx * tx_ + dy * ty) / (dl * tl);
        if (cut < 0.35) continue;
        const power = Math.min(1, 0.22 + (dl + tl) * 0.22 + (1 - cut) * 0.25);
        const shot: Shot = { dx, dy, power, spin: 0, place: spots.length ? from : null };
        sims++;
        const r = applyShot(state, shot);
        const score = r.outcome.winner === me ? 1000 : r.outcome.winner !== null ? -1000 : (r.outcome.again ? 120 + r.outcome.potted.length * 20 : 0) - (r.outcome.foul ? 200 : 0) + cut * 10;
        if (!best || score > best.score) best = { shot, score };
      }
    }
  }
  if (!best || best.score < 0) {
    // Nothing good: a safe-ish roll at the nearest target ball.
    const from = starts[0]!;
    let near = targets[0]!;
    let nd = Infinity;
    for (const n of targets) {
      const b = state.balls.find((x) => x.n === n && x.on)!;
      const d = (b.x - from.x) ** 2 + (b.y - from.y) ** 2;
      if (d < nd) {
        nd = d;
        near = n;
      }
    }
    const b = state.balls.find((x) => x.n === near)!;
    best = { shot: { dx: b.x - from.x, dy: b.y - from.y, power: state.breakShot ? 1 : 0.45, spin: 0, place: spots.length ? from : null }, score: 0 };
  }
  if (state.breakShot) best.shot = { dx: 1, dy: (rand() - 0.5) * 0.02, power: 0.95, spin: 0, place: spots.length ? { x: HEAD_STRING_X - 0.05, y: (rand() - 0.5) * 0.2 } : null };
  // Human-like error: easier bots miss more.
  const err = [0, 0.03, 0.014, 0.006][level] ?? 0.014;
  const d = rot({ x: best.shot.dx, y: best.shot.dy }, (rand() - 0.5) * 2 * err);
  return { ...best.shot, dx: d.x, dy: d.y, power: Math.min(1, Math.max(0.05, best.shot.power * (1 + (rand() - 0.5) * err * 4))) };
}

/** Runs every second: computer turns, turn timeouts, Quick Match falling back to the computer, tournaments. */
export function poolTick(db: DB, now = Date.now()) {
  // Quick Match: nobody came, so the computer joins.
  for (const m of all(db, "SELECT * FROM pool_matches WHERE mode = 'quick' AND status = 'waiting' AND p2 IS NULL AND bot2 IS NULL AND created_at < ?", now - QUICK_WAIT_MS)) {
    run(db, 'UPDATE pool_matches SET bot2 = ?, bot_level = ? WHERE id = ?', pickBot(), botLevelFor(db, m.p1), m.id);
    startMatch(db, m.id, now);
  }
  // Rooms nobody joined in 30 minutes close.
  run(db, "UPDATE pool_matches SET status = 'cancelled', finished_at = ? WHERE mode = 'friends' AND status = 'waiting' AND created_at < ?", now, now - 30 * 60 * SEC);
  for (const m of all(db, "SELECT * FROM pool_matches WHERE status = 'playing' AND turn_started_at IS NOT NULL AND turn_started_at <= ?", now)) {
    const state = parse<PoolState>(m.state, newGame());
    const seat = seats(m)[state.turn];
    if (seat.bot) {
      // The computer "thinks" for a moment, then shoots.
      if (now >= (m.turn_started_at as number) + 1200) playShot(db, m, state, state.turn, botShot(state, (m.bot_level as number) || 2), now);
    } else if (now >= (m.turn_started_at as number) + TURN_SECONDS * SEC) {
      // Out of time: the opponent gets ball in hand.
      const next = timeoutTurn(state);
      const seq = (m.seq as number) + 1;
      run(db, 'UPDATE pool_matches SET state = ?, seq = ?, turn_started_at = ? WHERE id = ?', JSON.stringify(next), seq, now, m.id);
      run(db, "INSERT INTO pool_shots (match_id, seq, player, shot, outcome, created_at) VALUES (?, ?, ?, '{\"timeout\":true}', '{}', ?)", m.id, seq, state.turn, now);
      const after = getMatch(db, m.id);
      publish(db, after, 'pool:update', { reason: 'timeout' });
      // Three of this player's turns timed out in a row: the match is lost.
      const theirs = all(db, 'SELECT shot FROM pool_shots WHERE match_id = ? AND player = ? ORDER BY id DESC LIMIT 3', m.id, state.turn);
      if (theirs.length === 3 && theirs.every((r) => String(r.shot).includes('"timeout"'))) finish(db, after, (1 - state.turn) as 0 | 1, 'Opponent ran out of time', now);
    }
  }
  tournamentTick(db, now);
}

// ---------- results ----------

function finish(db: DB, m: Row, winner: 0 | 1, reason: string, now: number) {
  if (m.status === 'finished') return;
  run(db, "UPDATE pool_matches SET status = 'finished', winner = ?, end_reason = ?, finished_at = ? WHERE id = ? AND status = 'playing'", winner, reason, now, m.id);
  const s = seats(m);
  const state = parse<PoolState>(m.state, newGame());
  const pvp = !!(s[0].userId && s[1].userId);
  const ratings = s.map((x) => (x.userId ? (profileRow(db, x.userId).rating as number) : 1200));
  const rewards: Record<number, { xp: number; coins: number; rating: number; achievements: string[] }> = {};
  // A match that ends before 4 shots (a quick resign or walk-off) earns nothing and isn't on the record:
  // friends can't farm coins, XP or rating by resigning to each other.
  if ((state.shots ?? 0) < MIN_REWARDED_SHOTS) {
    publish(db, getMatch(db, m.id), 'pool:finished', { winner, reason, rewards, unrated: true });
    if (m.tournament_id) advanceTournament(db, m.tournament_id, now);
    return;
  }
  s.forEach((seat, i) => {
    if (!seat.userId) return;
    const won = i === winner;
    const vsBot = !pvp;
    const xp = won ? (vsBot ? 60 : 120) : vsBot ? 20 : 40;
    const coins = won ? (m.mode === 'tournament' ? 40 : vsBot ? 25 : 60) : vsBot ? 5 : 15;
    let delta = 0;
    if (pvp) {
      const exp = 1 / (1 + 10 ** ((ratings[1 - i]! - ratings[i]!) / 400));
      delta = Math.round(24 * ((won ? 1 : 0) - exp));
    }
    const st = state.stats[i as 0 | 1];
    run(
      db,
      `UPDATE pool_profiles SET xp = xp + ?, coins = coins + ?, rating = rating + ?, wins = wins + ?, losses = losses + ?,
         streak = CASE WHEN ? THEN streak + 1 ELSE 0 END, best_streak = MAX(best_streak, CASE WHEN ? THEN streak + 1 ELSE 0 END),
         pots = pots + ?, shots = shots + ?, updated_at = ? WHERE user_id = ?`,
      xp, coins, delta, won ? 1 : 0, won ? 0 : 1, won ? 1 : 0, won ? 1 : 0, st?.pots ?? 0, st?.shots ?? 0, now, seat.userId,
    );
    const p = profileRow(db, seat.userId);
    const ids: string[] = [];
    if (won) ids.push('first-win');
    if ((p.streak as number) >= 3) ids.push('streak-3');
    if ((p.streak as number) >= 10) ids.push('streak-10');
    if (won && reason === 'Potted the 8 ball' && (state.stats[(1 - i) as 0 | 1]?.pots ?? 0) === 0) ids.push('clean-sweep');
    if ((p.wins as number) + (p.losses as number) >= 50) ids.push('matches-50');
    rewards[seat.userId] = { xp, coins, rating: delta, achievements: award(db, seat.userId, ids, now) };
  });
  const after = getMatch(db, m.id);
  publish(db, after, 'pool:finished', { winner, reason, rewards });
  if (m.tournament_id) advanceTournament(db, m.tournament_id, now);
}

/**
 * Friends to challenge: your private-chat contacts and the people you played in
 * the last 30 days, with their online status (when you may see it), online first.
 */
export function poolFriends(db: DB, userId: number, now = Date.now()) {
  const rows = all(
    db,
    `SELECT u.id, u.username, u.phone, u.avatar, MAX(src.at) AS at, MAX(src.chat) AS chat FROM (
        SELECT o.user_id AS id, COALESCE(c.last_message_at, c.created_at) AS at, 1 AS chat
          FROM chat_conversations c
          JOIN chat_members me ON me.conversation_id = c.id AND me.user_id = ?
          JOIN chat_members o ON o.conversation_id = c.id AND o.user_id != ?
         WHERE c.kind = 'dm'
        UNION ALL
        SELECT CASE WHEN p1 = ? THEN p2 ELSE p1 END AS id, created_at AS at, 0 AS chat
          FROM pool_matches WHERE (p1 = ? OR p2 = ?) AND p1 IS NOT NULL AND p2 IS NOT NULL AND created_at > ?
      ) src
      JOIN users u ON u.id = src.id AND u.deleted_at IS NULL AND u.suspended_at IS NULL
     WHERE NOT EXISTS (SELECT 1 FROM chat_blocks b WHERE (b.user_id = ? AND b.blocked_id = u.id) OR (b.user_id = u.id AND b.blocked_id = ?))
     GROUP BY u.id ORDER BY at DESC LIMIT 40`,
    userId, userId, userId, userId, userId, now - 30 * 24 * 3600_000, userId, userId,
  );
  const status = presenceFor(db, userId, rows.map((r) => r.id as number), now);
  return rows
    .map((r) => {
      const prof = one(db, 'SELECT xp FROM pool_profiles WHERE user_id = ?', r.id);
      return {
        userId: r.id as number,
        name: (r.username as string | null) ?? maskPhone(r.phone),
        username: (r.username ?? null) as string | null,
        avatar: avatarOf(r.id, r.avatar),
        level: levelOf((prof?.xp ?? 0) as number),
        chat: r.chat === 1,
        presence: status[r.id as number] ?? null,
      };
    })
    .sort((a, b) => Number(!!b.presence?.online) - Number(!!a.presence?.online) || (b.presence?.lastSeen ?? 0) - (a.presence?.lastSeen ?? 0));
}

export function history(db: DB, userId: number) {
  return all(db, "SELECT * FROM pool_matches WHERE (p1 = ? OR p2 = ?) AND status = 'finished' ORDER BY id DESC LIMIT 20", userId, userId).map((m) => {
    const d = matchDTO(db, m, userId);
    const me = d.you!;
    return { id: d.id, mode: d.mode, opponent: d.players[1 - me], won: d.winner === me, reason: d.endReason, myPots: d.state?.stats[me]?.pots ?? 0, theirPots: d.state?.stats[(1 - me) as 0 | 1]?.pots ?? 0, at: (m.finished_at ?? m.created_at) as number };
  });
}

export function emote(db: DB, userId: number, id: number, key: string) {
  const m = getMatch(db, id);
  const me = seatOf(m, userId);
  if (me === null) throw notFound('Match not found');
  if (!EMOTES.some((e) => e.key === key)) throw badRequest('INVALID_EMOTE', 'Pick an emote');
  const last = emoteAt.get(userId) ?? 0;
  if (Date.now() - last < 2500) throw tooMany('One emote every few seconds');
  emoteAt.set(userId, Date.now());
  publish(db, m, 'pool:emote', { by: me, key });
}
const emoteAt = new Map<number, number>();

// ---------- leaderboards ----------

export function leaderboard(db: DB, period: 'daily' | 'weekly' | 'all') {
  if (period === 'all') {
    return all(db, 'SELECT p.*, u.username, u.phone, u.avatar, u.id FROM pool_profiles p JOIN users u ON u.id = p.user_id WHERE (p.wins + p.losses) > 0 AND u.deleted_at IS NULL ORDER BY p.rating DESC, p.wins DESC LIMIT 50')
      .map((r, i) => ({ rank: i + 1, userId: r.id as number, name: (r.username as string | null) ?? maskPhone(r.phone), avatar: avatarOf(r.id, r.avatar), level: levelOf(r.xp), rating: r.rating as number, wins: r.wins as number, losses: r.losses as number, streak: r.streak as number }));
  }
  const since = Date.now() - (period === 'daily' ? 24 : 7 * 24) * 3600 * SEC;
  const rows = all(
    db,
    `SELECT u.id, u.username, u.phone, u.avatar, p.xp, p.rating, p.streak,
            SUM(CASE WHEN (m.p1 = u.id AND m.winner = 0) OR (m.p2 = u.id AND m.winner = 1) THEN 1 ELSE 0 END) AS w,
            SUM(CASE WHEN (m.p1 = u.id AND m.winner = 1) OR (m.p2 = u.id AND m.winner = 0) THEN 1 ELSE 0 END) AS l
       FROM pool_matches m JOIN users u ON u.id IN (m.p1, m.p2) JOIN pool_profiles p ON p.user_id = u.id
      WHERE m.status = 'finished' AND m.finished_at > ? AND u.deleted_at IS NULL
      GROUP BY u.id HAVING w > 0 ORDER BY w DESC, l ASC, p.rating DESC LIMIT 50`,
    since,
  );
  return rows.map((r, i) => ({ rank: i + 1, userId: r.id as number, name: (r.username as string | null) ?? maskPhone(r.phone), avatar: avatarOf(r.id, r.avatar), level: levelOf(r.xp), rating: r.rating as number, wins: r.w as number, losses: r.l as number, streak: r.streak as number }));
}

// ---------- tournaments: 8-player knockout ----------

export const TOURNAMENT = { size: 8, prize: 500, fillAfterMs: 3 * 60 * SEC };
const ROUND_NAMES = ['Quarter-final', 'Semi-final', 'Final'];

function ensureOpenTournament(db: DB, now: number) {
  if (!one(db, "SELECT 1 AS x FROM pool_tournaments WHERE status = 'open'")) {
    const n = Number(one(db, 'SELECT COUNT(*) AS n FROM pool_tournaments')!.n) + 1;
    run(db, "INSERT INTO pool_tournaments (name, size, prize, status, created_at) VALUES (?, ?, ?, 'open', ?)", `Emerald Cup #${n}`, TOURNAMENT.size, TOURNAMENT.prize, now);
  }
}

export function tournaments(db: DB, userId: number | null, now = Date.now()) {
  ensureOpenTournament(db, now);
  return all(db, "SELECT * FROM pool_tournaments ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'running' THEN 1 ELSE 2 END, id DESC LIMIT 12").map((t) => tournamentDTO(db, t, userId));
}

function tournamentDTO(db: DB, t: Row, userId: number | null) {
  const players = all(db, 'SELECT tp.*, u.username, u.phone, u.avatar FROM pool_tournament_players tp LEFT JOIN users u ON u.id = tp.user_id WHERE tp.tournament_id = ? ORDER BY tp.seat', t.id).map((p) => ({
    seat: p.seat as number, userId: (p.user_id ?? null) as number | null, name: (p.bot as string | null) ?? (p.username as string | null) ?? maskPhone(p.phone ?? ''),
    avatar: p.user_id ? avatarOf(p.user_id, p.avatar) : 'a12', bot: !!p.bot, outRound: (p.out_round ?? null) as number | null,
  }));
  const matches = all(db, 'SELECT * FROM pool_matches WHERE tournament_id = ? ORDER BY round, slot', t.id).map((m) => ({
    id: m.id as number, round: m.round as number, slot: m.slot as number, status: m.status as string, winner: (m.winner ?? null) as number | null,
    players: [playerCard(db, seats(m)[0], m.bot_level ?? undefined)?.name ?? '?', playerCard(db, seats(m)[1], m.bot_level ?? undefined)?.name ?? '?'],
    mine: userId != null && seatOf(m, userId) !== null,
  }));
  const firstJoin = players.length ? Math.min(...all(db, 'SELECT joined_at FROM pool_tournament_players WHERE tournament_id = ?', t.id).map((r) => r.joined_at as number)) : null;
  return {
    id: t.id as number, name: t.name as string, size: t.size as number, prize: t.prize as number, status: t.status as string, round: t.round as number,
    roundName: t.round ? ROUND_NAMES[(t.round as number) - 1] ?? `Round ${t.round}` : null,
    players, matches, joined: userId != null && players.some((p) => p.userId === userId),
    startsBy: t.status === 'open' && firstJoin ? firstJoin + TOURNAMENT.fillAfterMs : null,
    winner: (t.winner_name ?? null) as string | null, finishedAt: (t.finished_at ?? null) as number | null,
  };
}

export function joinTournament(db: DB, userId: number, id: number, now = Date.now()) {
  getActiveUser(db, userId);
  const t = one(db, 'SELECT * FROM pool_tournaments WHERE id = ?', id);
  if (!t) throw notFound('Tournament not found');
  if (t.status !== 'open') throw conflict('STARTED', 'This tournament has started. Join the next one.');
  if (one(db, 'SELECT 1 AS x FROM pool_tournament_players WHERE tournament_id = ? AND user_id = ?', id, userId)) return tournamentDTO(db, t, userId);
  if (activeMatchOf(db, userId)) throw conflict('IN_MATCH', 'Finish your current match first');
  const taken = Number(one(db, 'SELECT COUNT(*) AS n FROM pool_tournament_players WHERE tournament_id = ?', id)!.n);
  if (taken >= (t.size as number)) throw conflict('FULL', 'This tournament is full');
  run(db, 'INSERT INTO pool_tournament_players (tournament_id, seat, user_id, joined_at) VALUES (?, ?, ?, ?)', id, taken, userId, now);
  if (taken + 1 >= (t.size as number)) startTournament(db, id, now);
  return tournamentDTO(db, one(db, 'SELECT * FROM pool_tournaments WHERE id = ?', id)!, userId);
}

export function leaveTournament(db: DB, userId: number, id: number) {
  const t = one(db, 'SELECT * FROM pool_tournaments WHERE id = ?', id);
  if (!t || t.status !== 'open') throw conflict('STARTED', 'You can only leave before it starts');
  run(db, 'DELETE FROM pool_tournament_players WHERE tournament_id = ? AND user_id = ?', id, userId);
  // Close the gaps in the seats.
  all(db, 'SELECT seat FROM pool_tournament_players WHERE tournament_id = ? ORDER BY seat', id).forEach((r, i) => run(db, 'UPDATE pool_tournament_players SET seat = ? WHERE tournament_id = ? AND seat = ?', i, id, r.seat));
}

function startTournament(db: DB, id: number, now: number) {
  const t = one(db, 'SELECT * FROM pool_tournaments WHERE id = ?', id)!;
  const taken = Number(one(db, 'SELECT COUNT(*) AS n FROM pool_tournament_players WHERE tournament_id = ?', id)!.n);
  // Empty seats go to the computer.
  const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
  for (let s = taken; s < (t.size as number); s++) run(db, 'INSERT INTO pool_tournament_players (tournament_id, seat, bot, joined_at) VALUES (?, ?, ?, ?)', id, s, names[s % names.length], now);
  run(db, "UPDATE pool_tournaments SET status = 'running', round = 1, started_at = ? WHERE id = ?", now, id);
  const ps = all(db, 'SELECT * FROM pool_tournament_players WHERE tournament_id = ? ORDER BY seat', id);
  for (const p of ps) if (p.user_id) notify(db, p.user_id, { kind: 'system', title: `🎱 ${t.name} has started`, body: 'Your quarter-final is ready. Good luck!', link: '/pool/tournaments' }, now);
  createRound(db, id, 1, ps.map((p) => ({ userId: (p.user_id ?? null) as number | null, bot: (p.bot ?? null) as string | null })), now);
  ensureOpenTournament(db, now);
}

function createRound(db: DB, id: number, round: number, entrants: Seat[], now: number) {
  for (let i = 0; i < entrants.length; i += 2) {
    const a = entrants[i]!;
    const b = entrants[i + 1]!;
    const { id: mid } = run(
      db,
      "INSERT INTO pool_matches (mode, status, p1, p2, bot1, bot2, bot_level, state, tournament_id, round, slot, created_at) VALUES ('tournament', 'waiting', ?, ?, ?, ?, 2, 'null', ?, ?, ?, ?)",
      a.userId, b.userId, a.bot, b.bot, id, round, i / 2, now,
    );
    if (!a.userId && !b.userId) {
      // Two computer players: decided at once.
      run(db, "UPDATE pool_matches SET status = 'finished', state = ?, winner = ?, end_reason = 'Computer match', started_at = ?, finished_at = ? WHERE id = ?", JSON.stringify(newGame()), randomBytes(1)[0]! % 2, now, now, mid);
    } else startMatch(db, mid, now);
  }
}

function advanceTournament(db: DB, id: number, now: number) {
  const t = one(db, 'SELECT * FROM pool_tournaments WHERE id = ?', id);
  if (!t || t.status !== 'running') return;
  const ms = all(db, 'SELECT * FROM pool_matches WHERE tournament_id = ? AND round = ? ORDER BY slot', id, t.round);
  if (ms.some((m) => m.status !== 'finished')) return;
  const winners: Seat[] = ms.map((m) => seats(m)[m.winner as 0 | 1]);
  const losers: Seat[] = ms.map((m) => seats(m)[(1 - (m.winner as number)) as 0 | 1]);
  for (const l of losers) {
    if (l.userId) run(db, 'UPDATE pool_tournament_players SET out_round = ? WHERE tournament_id = ? AND user_id = ?', t.round, id, l.userId);
    else run(db, 'UPDATE pool_tournament_players SET out_round = ? WHERE tournament_id = ? AND bot = ?', t.round, id, l.bot);
  }
  if (winners.length === 1) {
    const w = winners[0]!;
    const name = w.bot ?? (playerCard(db, w)?.name ?? 'Winner');
    run(db, "UPDATE pool_tournaments SET status = 'finished', winner_user = ?, winner_name = ?, finished_at = ? WHERE id = ?", w.userId, name, now, id);
    if (w.userId) {
      run(db, 'UPDATE pool_profiles SET coins = coins + ?, xp = xp + 300, updated_at = ? WHERE user_id = ?', t.prize, now, w.userId);
      award(db, w.userId, ['champion'], now);
      notify(db, w.userId, { kind: 'system', title: `👑 You won ${t.name}!`, body: `+${t.prize} coins and 300 XP.`, link: '/pool/tournaments' }, now);
    }
    return;
  }
  run(db, 'UPDATE pool_tournaments SET round = round + 1 WHERE id = ?', id);
  createRound(db, id, (t.round as number) + 1, winners, now);
  // A round of only computer players resolves at once.
  advanceTournament(db, id, now);
}

function tournamentTick(db: DB, now: number) {
  ensureOpenTournament(db, now);
  for (const t of all(db, "SELECT * FROM pool_tournaments WHERE status = 'open'")) {
    const first = one(db, 'SELECT MIN(joined_at) AS t FROM pool_tournament_players WHERE tournament_id = ?', t.id)?.t;
    if (first && now - Number(first) >= TOURNAMENT.fillAfterMs) startTournament(db, t.id, now);
  }
}

/** Seconds before kick-off a waiting player can expect (for the matchmaking screen). */
export const quickWaitSeconds = QUICK_WAIT_MS / SEC;
export const poolRules = { turnSeconds: TURN_SECONDS };
export type { ItemKind };
