import { openDb, one, run, type DB } from '../src/db.ts';
import { buildApp } from '../src/app.ts';
import { seed } from '../src/services/engine.ts';
import { SimulatedMpesa, handleB2CResult } from '../src/services/payments.ts';
import { CrashGame } from '../src/services/crash.ts';
import { VirtualLeague } from '../src/services/virtuals.ts';
import { post } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import type { SmsSender } from '../src/services/auth.ts';

/** Deterministic RNG (mulberry32). */
export function seededRng(seedValue = 42) {
  let a = seedValue;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function makeApp() {
  const db = openDb(':memory:');
  seed(db, Date.now(), seededRng());
  const sent: { phone: string; message: string }[] = [];
  const sms: SmsSender = { live: false, name: 'test', send: (phone, message) => sent.push({ phone, message }) };
  const payments = new SimulatedMpesa(0);
  payments.onB2CResult = (r) => handleB2CResult(db, r);
  const crash = new CrashGame(db, { bettingMs: 5000 });
  // Withdrawal review checks are tested on their own; everywhere else new test
  // accounts withdraw straight away.
  // New test accounts behave like established ones; the new-account limits have their own tests.
  // The sportsbook is off by default on a new site; most tests exercise it, so switch it on here.
  updateSettings(db, { sportsbookEnabled: true, withdrawReviewNewAccountHours: 0, withdrawReviewPlaythrough: false, withdrawReviewSharedIp: 0, chatNewAccountMinutes: 0 });
  const virtuals = new VirtualLeague(db);
  const app = await buildApp({ db, sms, payments, crash, virtuals }, { rateLimit: false });
  return { app, db, sent, payments, crash, virtuals };
}

export const lastCode = (sent: { message: string }[]) => /code is (\d{6})/.exec(sent.at(-1)!.message)![1]!;

export async function registerUser(app: Awaited<ReturnType<typeof makeApp>>, phone = '0712345678', password = 'secret-pass-1') {
  const r1 = await app.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: { phone, password, acceptTerms: true, confirmAge: true } });
  if (r1.statusCode !== 200) throw new Error(r1.body);
  const r2 = await app.app.inject({ method: 'POST', url: '/api/v1/auth/verify', payload: { phone, code: lastCode(app.sent) } });
  if (r2.statusCode !== 200) throw new Error(r2.body);
  const body = r2.json();
  const cookie = r2.cookies.find((c) => c.name === 'es_rt')!;
  return { token: body.accessToken as string, userId: body.user.id as number, cookie };
}

export function fund(db: DB, userId: number, kes: number) {
  post(db, userId, kes * 100, 'deposit', 'test', 'Test funding');
}

export function firstActiveOutcome(db: DB, marketCode = '1X2', excludeMatches: number[] = []) {
  const ex = excludeMatches.length ? `AND o.match_id NOT IN (${excludeMatches.join(',')})` : '';
  return one(
    db,
    `SELECT o.*, m.status AS match_status FROM outcomes o JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = o.match_id
     WHERE mk.code = ? AND o.status = 'active' AND m.status = 'upcoming' ${ex} ORDER BY o.id LIMIT 1`,
    marketCode,
  )!;
}

export function finishMatch(db: DB, matchId: number, home: number, away: number) {
  run(db, "UPDATE matches SET status = 'finished', home_score = ?, away_score = ?, finished_at = ? WHERE id = ?", home, away, Date.now(), matchId);
}

/** Bet Bot tokens for a test user (real bets cost tokens). */
export function giveBotTokens(db: DB, userId: number, n = 10_000) {
  db.prepare('INSERT INTO mb_tokens (user_id, balance, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET balance = excluded.balance').run(userId, n, Date.now());
}
