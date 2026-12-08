import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/db.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function team() {
  const t = await makeApp();
  const mk = async (phone: string, role: string) => {
    const u = await registerUser(t, phone);
    run(t.db, "UPDATE users SET role = 'admin', admin_role = ? WHERE id = ?", role, u.userId);
    return u;
  };
  return { t, mk };
}

// A stand-in for the bot: prints what it was started with and whether it can see
// one of EchoStake's secrets, then waits until it is stopped.
function fakeBot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'evbot-test-'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(
    join(dir, 'bin', 'ev-bot.js'),
    "console.log('fake bot ' + process.argv[2]);\nconsole.log('secret ' + (process.env.JWT_SECRET ? 'LEAKED' : 'none'));\nsetInterval(() => {}, 1000);\n",
  );
  return dir;
}

const saved = { dir: process.env.EVBOT_DIR, port: process.env.EVBOT_PORT, jwt: process.env.JWT_SECRET };
afterEach(() => {
  for (const [k, v] of [['EVBOT_DIR', saved.dir], ['EVBOT_PORT', saved.port], ['JWT_SECRET', saved.jwt]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('Basketball EV bot controls', () => {
  it('only the CEO and Directors reach it, and it is off unless EVBOT_DIR is set', async () => {
    delete process.env.EVBOT_DIR;
    const { t, mk } = await team();
    const ceo = await mk('0712000001', 'ceo');
    const dir = await mk('0712000002', 'director');
    const get = (token: string) => t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(token) });
    for (const role of ['finance', 'support', 'trader']) {
      const u = await mk(`07120001${role.length}${role.charCodeAt(0) % 10}`, role);
      expect((await get(u.token)).statusCode).toBe(403);
      const start = await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/start', headers: auth(u.token), payload: { mode: 'scan' } });
      expect(start.statusCode).toBe(403);
    }
    expect((await get(dir.token)).json()).toMatchObject({ available: false, running: false });
    const start = await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/start', headers: auth(ceo.token), payload: { mode: 'scan' } });
    expect(start.statusCode).toBe(409);
    expect(start.json().error.message).toMatch(/EVBOT_DIR/);
  });

  it('starts the bot without EchoStake secrets, shows its output and stops it', async () => {
    const botDir = fakeBot();
    process.env.EVBOT_DIR = botDir;
    process.env.EVBOT_PORT = '39871'; // nothing listens here, so it never looks "already running"
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-that-must-not-leak';
    const { t, mk } = await team();
    const ceo = await mk('0712000011', 'ceo');
    const post = (url: string, payload?: object) => t.app.inject({ method: 'POST', url: `/api/v1/admin/ev-bot/${url}`, headers: auth(ceo.token), payload });
    try {
      const started = await post('start', { mode: 'dashboard' });
      expect(started.statusCode).toBe(200);
      expect(started.json()).toMatchObject({ available: true, running: true, mode: 'dashboard' });
      expect((await post('start', { mode: 'scan' })).statusCode).toBe(409); // not twice
      let log: string[] = [];
      for (let i = 0; i < 50 && !log.some((l) => l.startsWith('secret')); i++) {
        await new Promise((r) => setTimeout(r, 100));
        log = (await t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(ceo.token) })).json().log;
      }
      expect(log).toContain('fake bot dashboard');
      expect(log).toContain('secret none');
      expect((await post('stop')).statusCode).toBe(200);
      for (let i = 0; i < 50; i++) {
        const s = (await t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(ceo.token) })).json();
        if (!s.running) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const after = (await t.app.inject({ url: '/api/v1/admin/ev-bot', headers: auth(ceo.token) })).json();
      expect(after.running).toBe(false);
      expect(t.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'ev_bot_%' ORDER BY id").all().map((r) => (r as { action: string }).action)).toEqual(['ev_bot_started', 'ev_bot_stopped']);
    } finally {
      await post('stop');
      rmSync(botDir, { recursive: true, force: true });
    }
  });
});
