// EchoStake Racing: original virtual horse racing. A race of 8 runners goes off
// every few minutes. Each race's finishing order is fixed from a random seed
// when the race is created; the seed's hash is shown before betting opens and
// the seed after the race, so anyone can check the result was never changed.
// Prices come from the same model (Plackett-Luce on each horse's rating), plus
// a margin.
//
// Two modes (settings.racingMode, chosen by the CEO):
//  - 'free' (default): everyone plays with free credits (no cash value, never
//    withdrawable), topped back up to 1,000 every day.
//  - 'real': players allowed to bet money (Kenya) stake from their wallet, with
//    the same exclusion, stake and payout limits as the other games; everyone
//    else keeps playing with free credits.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { getSettings, maxPayoutCents, taxOf } from './settings.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { notify } from './notifications.ts';
import { computePayout, formatKES, round2, toCents } from '../../../../packages/shared/money.ts';
import { moneyAllowed } from '../../../../packages/shared/phone.ts';

export const RACE_EVERY_MS = 150_000;
/** Betting closes this long before the off. */
export const CLOSE_BEFORE_MS = 15_000;
/** The race itself plus the photo finish. */
export const RACE_PLAY_MS = 40_000;
export const RUNNERS = 8;
export const FREE_CREDITS = 100_000; // 1,000.00 credits (cents, like money)
const DAY = 86_400_000;

/** Original stable: names, silks (two colours) and ratings. */
export const HORSES: { name: string; silk: [string, string]; rating: number }[] = [
  { name: 'Savannah Storm', silk: ['#075b3c', '#d6b46a'], rating: 92 },
  { name: 'Golden Kifaru', silk: ['#d6b46a', '#101412'], rating: 90 },
  { name: 'Rift Valley Rose', silk: ['#c2185b', '#f5f1e7'], rating: 88 },
  { name: 'Nairobi Nights', silk: ['#1a237e', '#39dda0'], rating: 87 },
  { name: 'Kilima Express', silk: ['#e65100', '#101412'], rating: 86 },
  { name: 'Mara Lightning', silk: ['#f5f1e7', '#1565c0'], rating: 85 },
  { name: 'Tsavo Thunder', silk: ['#b71c1c', '#d6b46a'], rating: 84 },
  { name: 'Lake Breeze', silk: ['#0277bd', '#f5f1e7'], rating: 83 },
  { name: 'Emerald Echo', silk: ['#2e7d32', '#101412'], rating: 83 },
  { name: 'Baobab King', silk: ['#4e342e', '#d6b46a'], rating: 82 },
  { name: 'Coastal Comet', silk: ['#00838f', '#f2b705'], rating: 81 },
  { name: 'Simba Spirit', silk: ['#f2b705', '#7a1c1c'], rating: 80 },
  { name: 'Highland Mist', silk: ['#546e7a', '#f5f1e7'], rating: 79 },
  { name: 'Turkana Dawn', silk: ['#ff7043', '#1a237e'], rating: 78 },
  { name: 'Amboseli Ace', silk: ['#6a1b9a', '#f2b705'], rating: 78 },
  { name: 'Velvet Gazelle', silk: ['#ad1457', '#101412'], rating: 77 },
  { name: 'Ngong Hills', silk: ['#33691e', '#f5f1e7'], rating: 76 },
  { name: 'Kenyan Crown', silk: ['#101412', '#d6b46a'], rating: 76 },
  { name: 'Diani Sunset', silk: ['#ef6c00', '#c2185b'], rating: 75 },
  { name: 'Silver Kestrel', silk: ['#b0bec5', '#1a237e'], rating: 74 },
  { name: 'Lucky Matatu', silk: ['#ffd600', '#00c853'], rating: 73 },
  { name: 'Ruby Rhino', silk: ['#c62828', '#101412'], rating: 72 },
  { name: 'Midnight Mbuzi', silk: ['#263238', '#39dda0'], rating: 71 },
  { name: 'Jacaranda Jet', silk: ['#7e57c2', '#f5f1e7'], rating: 70 },
  { name: 'Kericho Gold', silk: ['#9e9d24', '#101412'], rating: 69 },
  { name: 'Zebra Crossing', silk: ['#f5f1e7', '#101412'], rating: 68 },
  { name: 'Mount Kenya Mist', silk: ['#4fc3f7', '#075b3c'], rating: 67 },
  { name: 'Lamu Dhow', silk: ['#8d6e63', '#f5f1e7'], rating: 66 },
  { name: 'Ostrich Express', silk: ['#ff8a65', '#263238'], rating: 65 },
  { name: 'Chai Time', silk: ['#a1887f', '#d6b46a'], rating: 64 },
  { name: 'Hakuna Haraka', silk: ['#81c784', '#7a1c1c'], rating: 62 },
  { name: 'Pole Pole', silk: ['#90a4ae', '#ef6c00'], rating: 60 },
];

export const seedHashOf = (seed: string) => createHash('sha256').update(seed).digest('hex');
/** Uniform numbers in [0, 1) from the race seed (anyone can recompute them). */
function floats(seed: string, label: string, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; out.length < count; i++) {
    const h = createHmac('sha256', seed).update(`${label}:${i}`).digest();
    for (let k = 0; k + 4 <= h.length && out.length < count; k += 4) out.push(h.readUInt32BE(k) / 2 ** 32);
  }
  return out;
}

/** A horse's pulling power in the model: better-rated horses win more often, but anyone can. */
const weightOf = (rating: number) => Math.pow(rating / 60, 7);

export interface Runner { no: number; horse: number; name: string; silk: [string, string]; rating: number; form: string; win: number; place: number }
export type BetType = 'win' | 'place' | 'forecast';

/** Draws one race from its seed: the field, the finishing order and the finishing times. */
export function drawRace(seed: string, margin: number) {
  // The field: 8 different horses.
  const pickF = floats(seed, 'field', 64);
  const pool = HORSES.map((_, i) => i);
  const field: number[] = [];
  for (let k = 0; field.length < RUNNERS; k++) field.push(pool.splice(Math.floor(pickF[k]! * pool.length), 1)[0]!);
  const w = field.map((h) => weightOf(HORSES[h]!.rating));
  const W = w.reduce((a, b) => a + b, 0);
  const pWin = w.map((x) => x / W);
  // Chance of finishing in the first three (exact, over all orders of the top three).
  const pPlace = field.map(() => 0);
  for (let a = 0; a < RUNNERS; a++) for (let b = 0; b < RUNNERS; b++) for (let c = 0; c < RUNNERS; c++) {
    if (a === b || a === c || b === c) continue;
    const pr = (w[a]! / W) * (w[b]! / (W - w[a]!)) * (w[c]! / (W - w[a]! - w[b]!));
    pPlace[a]! += pr;
    pPlace[b]! += pr;
    pPlace[c]! += pr;
  }
  const price = (p: number, cap: number) => Math.min(cap, Math.max(1.01, round2((1 - margin) / p)));
  const formF = floats(seed, 'form', RUNNERS * 5);
  const runners: Runner[] = field.map((h, i) => ({
    no: i + 1,
    horse: h,
    name: HORSES[h]!.name,
    silk: HORSES[h]!.silk,
    rating: HORSES[h]!.rating,
    // Recent form (most recent last): better horses tend to show better form.
    form: Array.from({ length: 5 }, (_, k) => {
      const q = formF[i * 5 + k]! * (1.4 - pWin[i]! * 2);
      return String(Math.max(1, Math.min(8, Math.ceil(q * 8))));
    }).join(''),
    win: price(pWin[i]!, 100),
    place: price(pPlace[i]!, 20),
  }));
  // The finishing order (Plackett-Luce: pick the winner by weight, then second from the rest, ...).
  const orderF = floats(seed, 'order', RUNNERS);
  const left = runners.map((_, i) => i);
  const order: number[] = [];
  for (let k = 0; k < RUNNERS; k++) {
    const total = left.reduce((s, i) => s + w[i]!, 0);
    let x = orderF[k]! * total;
    let pick = left[left.length - 1]!;
    for (const i of left) {
      x -= w[i]!;
      if (x < 0) {
        pick = i;
        break;
      }
    }
    order.push(runners[pick]!.no);
    left.splice(left.indexOf(pick), 1);
  }
  // Finishing times (seconds): winner around 34 s, then small gaps (a photo finish now and then).
  const gapF = floats(seed, 'gaps', RUNNERS);
  const times: number[] = [];
  let tm = 33 + gapF[0]! * 2;
  for (let k = 0; k < RUNNERS; k++) {
    if (k > 0) tm += gapF[k]! < 0.25 ? 0.02 + gapF[k]! * 0.1 : 0.1 + gapF[k]! * 0.6;
    times.push(round2(tm));
  }
  return { runners, order, times, pWin, w, W };
}

/** Exact-order forecast price for first `a` and second `b` (runner numbers). */
export function forecastOdds(runners: Runner[], a: number, b: number, margin: number) {
  const w = runners.map((r) => weightOf(r.rating));
  const W = w.reduce((x, y) => x + y, 0);
  const wa = w[a - 1]!;
  const p = (wa / W) * (w[b - 1]! / (W - wa));
  return Math.min(500, Math.max(1.01, round2((1 - margin) / p)));
}

// ---------- the schedule ----------

function ensureRace(db: DB, offAt: number, now: number) {
  if (one(db, 'SELECT 1 FROM racing_races WHERE off_at = ?', offAt)) return;
  const seed = randomBytes(32).toString('hex');
  const d = drawRace(seed, getSettings(db).virtualsMargin);
  run(
    db,
    "INSERT OR IGNORE INTO racing_races (server_seed, seed_hash, off_at, ends_at, status, runners, finish, times, created_at) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)",
    seed, seedHashOf(seed), offAt, offAt + RACE_PLAY_MS, JSON.stringify(d.runners), JSON.stringify(d.order), JSON.stringify(d.times), now,
  );
}

/** Keeps the next races scheduled, starts them and settles finished ones. Run every second. */
export function racingTick(db: DB, now = Date.now()) {
  const first = Math.ceil(now / RACE_EVERY_MS) * RACE_EVERY_MS;
  for (let k = 0; k < 3; k++) ensureRace(db, first + k * RACE_EVERY_MS, now);
  run(db, "UPDATE racing_races SET status = 'running' WHERE status = 'open' AND off_at <= ?", now);
  for (const r of all(db, "SELECT id FROM racing_races WHERE status != 'done' AND ends_at <= ? ORDER BY id", now)) settleRace(db, r.id as number, now);
  // Races nobody bet on are kept for a day.
  if (now % 600_000 < 1000) {
    const old = now - DAY;
    run(db, 'DELETE FROM racing_races WHERE ends_at < ? AND NOT EXISTS (SELECT 1 FROM racing_bets b WHERE b.race_id = racing_races.id)', old);
  }
}

function betWon(type: BetType, picks: number[], finish: number[]) {
  if (type === 'win') return finish[0] === picks[0];
  if (type === 'place') return finish.slice(0, 3).includes(picks[0]!);
  return finish[0] === picks[0] && finish[1] === picks[1];
}

export function settleRace(db: DB, raceId: number, now = Date.now()) {
  const s = getSettings(db);
  const wins: Row[] = [];
  tx(db, () => {
    const r = one(db, "SELECT * FROM racing_races WHERE id = ? AND status != 'done'", raceId);
    if (!r) return;
    const finish = JSON.parse(r.finish) as number[];
    for (const b of all(db, "SELECT * FROM racing_bets WHERE race_id = ? AND status = 'open'", raceId)) {
      if (betWon(b.type, JSON.parse(b.picks), finish)) {
        if (b.currency === 'real') {
          const p = computePayout(b.stake, b.odds, taxOf(s), maxPayoutCents(s));
          run(db, "UPDATE racing_bets SET status = 'won', payout = ?, settled_at = ? WHERE id = ?", p.payout, now, b.id);
          post(db, b.user_id, p.payout, 'racing_payout', `racing:${b.id}`, `Horse racing bet #${b.id} won`, now);
          wins.push({ ...b, payout: p.payout });
        } else {
          const payout = Math.round(b.stake * b.odds);
          run(db, "UPDATE racing_bets SET status = 'won', payout = ?, settled_at = ? WHERE id = ?", payout, now, b.id);
          run(db, 'UPDATE users SET fun_credits = COALESCE(fun_credits, ?) + ? WHERE id = ?', FREE_CREDITS, payout, b.user_id);
        }
      } else {
        run(db, "UPDATE racing_bets SET status = 'lost', settled_at = ? WHERE id = ?", now, b.id);
      }
    }
    run(db, "UPDATE racing_races SET status = 'done' WHERE id = ?", raceId);
  });
  for (const w of wins) notify(db, w.user_id, { kind: 'bet', title: 'Racing bet won', body: `Your horse racing bet #${w.id} won ${formatKES(w.payout)}.`, link: '/racing', event: 'bet_won' }, now);
}

// ---------- players ----------

/** Free credits, topped back up to 1,000 once a day. */
export function freeCredits(db: DB, userId: number, now = Date.now()) {
  const u = one(db, 'SELECT fun_credits, fun_refill_at FROM users WHERE id = ?', userId);
  let c = (u?.fun_credits ?? FREE_CREDITS) as number;
  const today = Math.floor((now + 3 * 3600_000) / DAY); // Nairobi day
  if (((u?.fun_refill_at ?? -1) as number) < today) {
    c = Math.max(c, FREE_CREDITS);
    run(db, 'UPDATE users SET fun_credits = ?, fun_refill_at = ? WHERE id = ?', c, today, userId);
  }
  return c;
}

/** Real money only when the CEO switched it on AND the player may bet money. */
function currencyFor(db: DB, user: Row): 'real' | 'free' {
  return getSettings(db).racingMode === 'real' && moneyAllowed(String(user.phone)) ? 'real' : 'free';
}

function raceDTO(r: Row, now: number) {
  const status = r.status === 'open' && r.off_at <= now ? 'running' : (r.status as string);
  const started = status !== 'open';
  return {
    id: r.id as number,
    offAt: r.off_at as number,
    closesAt: (r.off_at as number) - CLOSE_BEFORE_MS,
    endsAt: r.ends_at as number,
    status,
    seedHash: r.seed_hash as string,
    serverSeed: status === 'done' ? (r.server_seed as string) : null,
    runners: JSON.parse(r.runners) as Runner[],
    // The result only once the race is off (betting long closed).
    finish: started ? (JSON.parse(r.finish) as number[]) : null,
    times: started ? (JSON.parse(r.times) as number[]) : null,
  };
}

/** Recent results, the race running and the next races open for betting. */
export function racingOverview(db: DB, userId: number | null, now = Date.now()) {
  const rows = [
    ...all(db, "SELECT * FROM racing_races WHERE status = 'done' ORDER BY off_at DESC LIMIT 5").reverse(),
    ...all(db, "SELECT * FROM racing_races WHERE status != 'done' ORDER BY off_at LIMIT 3"),
  ];
  const s = getSettings(db);
  let me: { currency: 'real' | 'free'; credits: number; balance: number | null } | null = null;
  if (userId) {
    const u = getActiveUser(db, userId);
    const currency = currencyFor(db, u);
    me = { currency, credits: freeCredits(db, userId, now), balance: currency === 'real' ? balance(db, userId) : null };
  }
  return {
    enabled: s.racingEnabled,
    mode: s.racingMode,
    serverNow: now,
    raceEvery: RACE_EVERY_MS,
    closeBefore: CLOSE_BEFORE_MS,
    playMs: RACE_PLAY_MS,
    limits: { min: s.minStakeKes, max: s.maxStakeKes },
    /** The bookmaker margin in the prices (lets the app preview forecast odds exactly). */
    margin: s.virtualsMargin,
    me,
    races: rows.map((r) => raceDTO(r, now)),
  };
}

export function racingRace(db: DB, id: number, now = Date.now()) {
  const r = one(db, 'SELECT * FROM racing_races WHERE id = ?', id);
  if (!r) throw notFound('Race not found');
  return raceDTO(r, now);
}

export function placeRacingBet(
  db: DB, userId: number,
  input: { raceId: number; type: BetType; picks: number[]; stake: number; idempotencyKey: string }, now = Date.now(),
) {
  const user = getActiveUser(db, userId);
  const s = getSettings(db);
  if (!s.racingEnabled) throw forbidden('RACING_PAUSED', 'Horse racing is temporarily unavailable');
  const existing = one(db, 'SELECT id FROM racing_bets WHERE user_id = ? AND idempotency_key = ?', userId, input.idempotencyKey);
  if (existing) return racingBetDTO(db, existing.id as number);
  const currency = currencyFor(db, user);
  if (currency === 'real') assertNotExcluded(user, now);
  if (!Number.isInteger(input.stake) || input.stake < s.minStakeKes || input.stake > s.maxStakeKes) {
    throw badRequest('INVALID_STAKE', `Stake between ${s.minStakeKes} and ${s.maxStakeKes.toLocaleString()}`);
  }
  const r = one(db, 'SELECT * FROM racing_races WHERE id = ?', input.raceId);
  if (!r) throw notFound('Race not found');
  if (r.status !== 'open' || (r.off_at as number) - CLOSE_BEFORE_MS <= now) throw conflict('BETTING_CLOSED', 'Betting on this race has closed. Try the next one.');
  const runners = JSON.parse(r.runners) as Runner[];
  const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= runners.length;
  const need = input.type === 'forecast' ? 2 : 1;
  if (input.picks.length !== need || !input.picks.every(valid) || (need === 2 && input.picks[0] === input.picks[1])) {
    throw badRequest('INVALID_PICK', input.type === 'forecast' ? 'Pick two different horses: first and second' : 'Pick one horse');
  }
  const odds = input.type === 'win'
    ? runners[input.picks[0]! - 1]!.win
    : input.type === 'place'
      ? runners[input.picks[0]! - 1]!.place
      : forecastOdds(runners, input.picks[0]!, input.picks[1]!, s.virtualsMargin);
  const stake = toCents(input.stake);
  const potential = currency === 'real' ? computePayout(stake, odds, taxOf(s), maxPayoutCents(s)).payout : Math.round(stake * odds);
  const id = tx(db, () => {
    if (currency === 'real') {
      if (balance(db, userId) < stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
    } else if (freeCredits(db, userId, now) < stake) {
      throw badRequest('NO_CREDITS', 'Not enough free credits. They top up to 1,000 every day.');
    }
    const { id } = run(
      db,
      'INSERT INTO racing_bets (user_id, race_id, type, picks, odds, stake, currency, potential_win, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      userId, r.id, input.type, JSON.stringify(input.picks), odds, stake, currency, potential, input.idempotencyKey, now,
    );
    if (currency === 'real') post(db, userId, -stake, 'racing_stake', `racing:${id}`, `Horse racing bet #${id} stake`, now);
    else run(db, 'UPDATE users SET fun_credits = fun_credits - ? WHERE id = ?', stake, userId);
    return id;
  });
  return racingBetDTO(db, id);
}

export function racingBetDTO(db: DB, id: number) {
  const b = one(db, 'SELECT b.*, r.off_at, r.status AS race_status, r.runners FROM racing_bets b JOIN racing_races r ON r.id = b.race_id WHERE b.id = ?', id)!;
  const runners = JSON.parse(b.runners) as Runner[];
  const picks = JSON.parse(b.picks) as number[];
  return {
    id: b.id as number, raceId: b.race_id as number, offAt: b.off_at as number, type: b.type as BetType,
    picks: picks.map((n) => ({ no: n, name: runners[n - 1]?.name ?? '' })),
    odds: b.odds as number, stake: b.stake as number, currency: b.currency as 'real' | 'free',
    potentialWin: b.potential_win as number, payout: (b.payout ?? 0) as number, status: b.status as string, createdAt: b.created_at as number,
  };
}

export function myRacingBets(db: DB, userId: number, limit = 30) {
  return all(db, 'SELECT id FROM racing_bets WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit).map((b) => racingBetDTO(db, b.id as number));
}

/** Recompute a finished race from its revealed seed (for anyone checking fairness). */
export function verifyRace(seed: string, margin: number) {
  const d = drawRace(seed, margin);
  return { seedHash: seedHashOf(seed), finish: d.order };
}
