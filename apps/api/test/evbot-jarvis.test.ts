import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { all, run } from '../src/db.ts';
import { JARVIS_LIMITS, replyText } from '../src/services/evbot-jarvis.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

// A stand-in for the bot's dashboard: answers /api/ask like the real one and remembers what it was asked.
let bot: Server | null = null;
const asked: string[] = [];
async function fakeBot(answer: (q: string) => object): Promise<number> {
  bot = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname !== '/api/ask') return res.writeHead(404).end();
    asked.push(u.searchParams.get('q') ?? '');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer(u.searchParams.get('q') ?? '')));
  });
  await new Promise<void>((r) => bot!.listen(0, '127.0.0.1', r));
  return (bot.address() as { port: number }).port;
}

const keys = ['EVBOT_DIR', 'EVBOT_PORT'] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
beforeEach(() => {
  asked.length = 0;
  process.env.EVBOT_DIR = mkdtempSync(join(tmpdir(), 'evbot-jarvis-'));
});
afterEach(async () => {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  if (bot) await new Promise((r) => bot!.close(r));
  bot = null;
});

async function admins() {
  const t = await makeApp();
  const mk = async (phone: string, role: string) => {
    const u = await registerUser(t, phone);
    run(t.db, "UPDATE users SET role = 'admin', admin_role = ? WHERE id = ?", role, u.userId);
    return u;
  };
  return { t, ceo: await mk('0712000101', 'ceo'), director: await mk('0712000102', 'director'), support: await mk('0712000103', 'support') };
}

// each test makes a fresh world and up to four accounts: slow when the whole suite runs at once
describe('Jarvis in chat', { timeout: 120_000 }, () => {
  it('passes the question to the bot and keeps a private thread per admin', async () => {
    process.env.EVBOT_PORT = String(await fakeBot((q) => ({ title: 'Jarvis', lines: [`You asked: ${q}`] })));
    const { t, ceo, director } = await admins();
    const send = await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/jarvis', headers: auth(ceo.token), payload: { body: 'how much did I make today?' } });
    expect(send.statusCode).toBe(200);
    expect(send.json().reply.body).toBe('You asked: how much did I make today?');
    expect(asked).toEqual(['how much did I make today?']);

    const mine = (await t.app.inject({ url: '/api/v1/admin/ev-bot/jarvis', headers: auth(ceo.token) })).json();
    expect(mine.configured).toBe(true);
    expect(mine.messages.map((m: { fromMe: boolean }) => m.fromMe)).toEqual([true, false]);
    // a Director has their own (empty) thread
    expect((await t.app.inject({ url: '/api/v1/admin/ev-bot/jarvis', headers: auth(director.token) })).json().messages).toEqual([]);

    await t.app.inject({ method: 'DELETE', url: '/api/v1/admin/ev-bot/jarvis', headers: auth(ceo.token) });
    expect(all(t.db, 'SELECT * FROM evbot_jarvis WHERE user_id = ?', ceo.userId)).toEqual([]);
  });

  it('is only for the CEO and Directors', async () => {
    const { t, support } = await admins();
    const player = await registerUser(t, '0712000109');
    for (const who of [support, player]) {
      const r = await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/jarvis', headers: auth(who.token), payload: { body: 'hi' } });
      expect(r.statusCode).toBe(403);
    }
    expect(asked).toEqual([]);
  });

  it('says so when the bot is not running', async () => {
    process.env.EVBOT_PORT = '39872'; // nothing listens here
    const { t, ceo } = await admins();
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/jarvis', headers: auth(ceo.token), payload: { body: 'status' } });
    expect(r.json().reply.body).toMatch(/can't reach the bot/);
  });

  it('limits how fast messages can be sent', async () => {
    process.env.EVBOT_PORT = String(await fakeBot(() => ({ title: 'Jarvis', lines: ['ok'] })));
    const { t, ceo } = await admins();
    const codes: number[] = [];
    for (let i = 0; i <= JARVIS_LIMITS.perMinute; i++) {
      codes.push((await t.app.inject({ method: 'POST', url: '/api/v1/admin/ev-bot/jarvis', headers: auth(ceo.token), payload: { body: `q${i}` } })).statusCode);
    }
    expect(codes.at(-1)).toBe(429);
    expect(codes.slice(0, -1).every((c) => c === 200)).toBe(true);
  });
});

describe('reply text', () => {
  it('shows a bet preview but never places it from chat', () => {
    const text = replyText({ title: 'Place this bet?', lines: ['Lakers to win @ 2.10, KES 50', 'Confirm within 2 minutes.'], confirm: { id: 1 } });
    expect(text).toMatch(/^Bet preview - NOT placed\nLakers to win @ 2.10, KES 50\nBets are never placed/);
    expect(text).toMatch(/never placed from chat/);
  });
  it('lists what Jarvis remembered', () => {
    expect(replyText({ title: 'Jarvis', lines: ['Noted.'], noted: ['you prefer NBA'] })).toBe('Noted.\nRemembered: you prefer NBA');
  });
});
