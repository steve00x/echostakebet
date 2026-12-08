import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { all, run } from '../src/db.ts';
import { evBotTiming } from '../src/services/evbot.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function team() {
  const t = await makeApp();
  const mk = async (phone: string, role: string) => {
    const u = await registerUser(t, phone);
    run(t.db, "UPDATE users SET role = 'admin', admin_role = ? WHERE id = ?", role, u.userId);
    return u;
  };
  return { t, mk };
}

// A stand-in for the bot: prints what it was started with and whether it can see one of
// EchoStake's secrets, then waits until stopped. With a "crash" file in its folder it
// exits with code 3 shortly after starting.
function fakeBot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'evbot-test-'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(
    join(dir, 'bin', 'ev-bot.js'),
    [
      "const fs = require('node:fs');",
      "console.log('fake bot ' + process.argv[2]);",
      "console.log('secret ' + (process.env.JWT_SECRET ? 'LEAKED' : 'none'));",
      "if (fs.existsSync('crash')) setTimeout(() => process.exit(3), 150);",
      'else setInterval(() => {}, 1000);',
    ].join('\n'),
  );
  writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}');
  return dir;
}

const keys = ['EVBOT_DIR', 'EVBOT_PORT', 'EVBOT_STATE_DIR', 'JWT_SECRET'] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
const timing = { ...evBotTiming, restartDelays: [...evBotTiming.restartDelays] };
let stateDir = '';
beforeEach(() => {
  // Its own state folder, so a test never touches a real bot running on this PC.
  stateDir = mkdtempSync(join(tmpdir(), 'evbot-state-'));
  process.env.EVBOT_STATE_DIR = stateDir;
  process.env.EVBOT_PORT = '39871'; // nothing listens here, so it never looks "already running"
});
afterEach(() => {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  Object.assign(evBotTiming, timing);
  rmSync(stateDir, { recursive: true, force: true });
});

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, tries = 60): Promise<T> {
  let v = await read();
  for (let i = 0; i < tries && !ok(v); i++) {
    await sleep(100);
    v = await read();
  }
  return v;
}

describe('Basketball EV bot controls', () => {
  it('only the CEO and Directors reach it, and it is off unless EVBOT_DIR is set', async () => {
    delete process.env.EVBOT_DIR;
    const { t, mk } = await team();
    const ceo = await mk('0712000001', 'ceo');
    const dir = await mk('0712000002', 'director');
    const get = (token: string) => t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(token) });
    for (const [i, role] of ['finance', 'support', 'trader'].entries()) {
      const u = await mk(`071200010${i}`, role);
      expect((await get(u.token)).statusCode).toBe(403);
      const start = await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/start', headers: auth(u.token), payload: { mode: 'scan' } });
      expect(start.statusCode).toBe(403);
      const auto = await t.app.inject({ method: 'PUT', url: '/api/v1/admin/ev-bot/auto-restart', headers: auth(u.token), payload: { on: true } });
      expect(auto.statusCode).toBe(403);
    }
    expect((await get(dir.token)).json()).toMatchObject({ available: false, running: false, autoRestart: false });
    const start = await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/start', headers: auth(ceo.token), payload: { mode: 'scan' } });
    expect(start.statusCode).toBe(409);
    expect(start.json().error.message).toMatch(/EVBOT_DIR/);
  });

  it('starts the bot without EchoStake secrets, shows its output and stops it without an alert', async () => {
    const botDir = fakeBot();
    process.env.EVBOT_DIR = botDir;
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-that-must-not-leak';
    const { t, mk } = await team();
    const ceo = await mk('0712000011', 'ceo');
    const status = async () => (await t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(ceo.token) })).json();
    const post = (url: string, payload?: object) => t.app.inject({ method: 'POST', url: `/api/v1/admin/ev-bot/${url}`, headers: auth(ceo.token), payload });
    try {
      const started = await post('start', { mode: 'dashboard' });
      expect(started.statusCode).toBe(200);
      expect(started.json()).toMatchObject({ available: true, running: true, startedHere: true, mode: 'dashboard' });
      expect((await post('start', { mode: 'scan' })).statusCode).toBe(409); // not twice
      const s = await until(status, (v) => v.log.includes('secret none') || v.log.includes('secret LEAKED'));
      expect(s.log).toContain('fake bot dashboard');
      expect(s.log).toContain('secret none');
      expect((await post('stop')).statusCode).toBe(200);
      expect((await until(status, (v) => !v.running)).running).toBe(false);
      await sleep(300);
      expect(all(t.db, "SELECT action FROM audit_log WHERE action LIKE 'ev_bot_%' ORDER BY id").map((r) => r.action)).toEqual(['ev_bot_started', 'ev_bot_stopped']);
      // Pressing Stop is not a crash: no alert.
      expect(all(t.db, "SELECT id FROM notifications WHERE title = 'Basketball EV bot stopped'")).toHaveLength(0);
    } finally {
      await post('stop');
      rmSync(botDir, { recursive: true, force: true });
    }
  });

  it('alerts the CEO and Directors when it stops on its own, and restarts it when asked to', async () => {
    const botDir = fakeBot();
    process.env.EVBOT_DIR = botDir;
    evBotTiming.restartDelays = [200, 200, 200];
    const { t, mk } = await team();
    const ceo = await mk('0712000021', 'ceo');
    const dir = await mk('0712000022', 'director');
    const trader = await mk('0712000023', 'trader');
    const status = async () => (await t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(ceo.token) })).json();
    const alerts = (userId: number) => all(t.db, "SELECT body FROM notifications WHERE user_id = ? AND title = 'Basketball EV bot stopped'", userId);
    try {
      // Auto-restart off: it crashes, everyone who may see the bot is told, and it stays down.
      writeFileSync(join(botDir, 'crash'), '');
      await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/start', headers: auth(ceo.token), payload: { mode: 'scan' } });
      const down = await until(status, (v) => !!v.exit);
      expect(down).toMatchObject({ running: false, exit: { code: 3, expected: false }, restartAt: null });
      expect(alerts(ceo.userId)).toHaveLength(1);
      expect(alerts(dir.userId)).toHaveLength(1);
      expect(alerts(trader.userId)).toHaveLength(0);

      // Auto-restart on: the next crash brings it back once the crash file is gone.
      const on = await t.app.inject({ method: 'PUT', url: '/api/v1/admin/ev-bot/auto-restart', headers: auth(ceo.token), payload: { on: true } });
      expect(on.json().autoRestart).toBe(true);
      run(t.db, 'DELETE FROM admin_alerts'); // let the next alert through the throttle
      await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/start', headers: auth(ceo.token), payload: { mode: 'scan' } });
      const waiting = await until(status, (v) => !!v.restartAt);
      expect(waiting.restartAt).toBeGreaterThan(0);
      expect(alerts(ceo.userId).at(-1)!.body).toMatch(/Restarting it in/);
      rmSync(join(botDir, 'crash'));
      const back = await until(status, (v) => v.running && v.startedHere);
      expect(back).toMatchObject({ running: true, mode: 'scan' });
      expect(back.log.join('\n')).toMatch(/Restarting the bot/);
    } finally {
      await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/stop', headers: auth(ceo.token) });
      await sleep(200);
      rmSync(botDir, { recursive: true, force: true });
    }
  });

  it('gives up after 3 crashes in a row and says so', async () => {
    const botDir = fakeBot();
    process.env.EVBOT_DIR = botDir;
    evBotTiming.restartDelays = [100, 100, 100];
    const { t, mk } = await team();
    const ceo = await mk('0712000031', 'ceo');
    const status = async () => (await t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(ceo.token) })).json();
    try {
      writeFileSync(join(botDir, 'crash'), '');
      await t.app.inject({ method: 'PUT', url: '/api/v1/admin/ev-bot/auto-restart', headers: auth(ceo.token), payload: { on: true } });
      await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/start', headers: auth(ceo.token), payload: { mode: 'scan' } });
      const s = await until(status, (v) => v.gaveUp, 100);
      expect(s).toMatchObject({ gaveUp: true, running: false, restartAt: null });
    } finally {
      rmSync(botDir, { recursive: true, force: true });
    }
  });
});
