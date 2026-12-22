// The real agent (apps/agent) against the real server routes, with a practice adapter. Nothing is placed anywhere.
import { describe, expect, it } from 'vitest';
import { Agent } from '../../agent/src/agent.ts';
import { mockAdapter } from '../../agent/src/adapters/mock.ts';
import { giveBotTokens, makeApp, registerUser } from './helpers.ts';
import { run } from '../src/db.ts';
import { botEnv } from '../src/services/multibook/service.ts';
import { BotTelegram, type TelegramApi } from '../src/services/multibook/telegram.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const kickoff = () => new Date(Date.now() + 5 * 3600e3).toISOString();
const btts = (yes: number, no: number) => [{ type: 'btts', outcomes: [{ key: 'yes', odds: yes }, { key: 'no', odds: no }] }];

describe('agent', () => {
  it('sends odds, takes approved bets one at a time, enforces its own stake cap and reports each result', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0733000001');
    giveBotTokens(t.db, u.userId);
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: auth(u.token), payload: payload as object });
    const { token } = (await api('POST', '/bot/agents', { name: 'laptop' })).json();
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const placed: string[] = [];
    const book = (id: string, yes: number, no: number) => ({
      ...mockAdapter(id),
      readOdds: async () => [{ home: 'Gor Mahia', away: 'AFC Leopards', league: 'Kenya Premier League', startTime: kickoff(), markets: btts(yes, no) }],
      placeBet: async (b: { betId: number; bookId: string }) => { placed.push(b.bookId); return { reference: `R${b.betId}` }; },
    });
    const agent = new Agent({ url: 'http://site.test', token, adapters: [book('betika', 2.2, 1.7), book('sportpesa', 1.8, 2.15)], maxStakeKes: 600, fetchImpl, log: () => {} });

    expect((await agent.hello()).ok).toBe(true);
    await agent.pushOdds();
    for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
    const books = (await api('GET', '/bot')).json().books;
    expect(books.find((b: any) => b.id === 'betika')).toMatchObject({ canOdds: true, agentCanBet: true });

    await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, strategies: { arb: { applyTax: false, totalStakeKes: 1000 } } });
    const s = (await api('POST', '/bot/scan')).json();
    expect(s.result.arbs).toHaveLength(1);
    const { batch } = (await api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true })).json();

    // Legs are ~KES 494 and ~506: both under the agent's KES 600 cap.
    while (await agent.step()) { /* one bet per step */ }
    const done = (await api('GET', `/bot/batches/${batch.batchId}`)).json().batch;
    expect(done).toMatchObject({ status: 'done', placed: 2, errors: 0 });
    expect(placed.sort()).toEqual(['betika', 'sportpesa']);
    expect(done.bets[0].detail).toMatch(/^ref R\d+/);

    // A lower cap: the agent refuses before touching the bookmaker, and the arb's other leg is cancelled.
    const strict = new Agent({ url: 'http://site.test', token, adapters: [book('betika', 2.2, 1.7), book('sportpesa', 1.8, 2.15)], maxStakeKes: 100, fetchImpl, log: () => {} });
    const s2 = (await api('POST', '/bot/scan')).json();
    const b2 = (await api('POST', `/bot/scans/${s2.scanId}/golive`, { confirm: true })).json().batch;
    placed.length = 0;
    while (await strict.step()) { /* */ }
    const after = (await api('GET', `/bot/batches/${b2.batchId}`)).json().batch;
    expect(after).toMatchObject({ placed: 0, errors: 1, skipped: 1 });
    expect(after.bets.find((b: any) => b.status === 'error').detail).toMatch(/above this agent's limit/);
    expect(placed).toEqual([]);
  });

  it('keeps logins alive, pauses bets when logged out, and logs back in from the app or Telegram', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0733000002');
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: auth(u.token), payload: payload as object });
    const { token } = (await api('POST', '/bot/agents', { name: 'laptop' })).json();
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const sent: { text: string; extra?: any }[] = [];
    const tg: TelegramApi = { sendMessage: async (_c, text, extra) => { sent.push({ text, extra }); return {}; }, editMessageReplyMarkup: async () => ({}), answerCallbackQuery: async () => ({}) };
    const bot = new BotTelegram(t.db, tg, botEnv({}), 'https://example.test');
    bot.followLogins();
    await bot.onMessage({ chat: { id: 777 }, text: `/link ${(await api('POST', '/bot/telegram/code')).json().code}` });

    const logged: Record<string, boolean> = { betika: true, sportpesa: true };
    const windows: string[] = [];
    const book = (id: string, yes: number, no: number) => ({
      ...mockAdapter(id),
      readOdds: async () => [{ home: 'Gor Mahia', away: 'AFC Leopards', league: 'Kenya Premier League', startTime: kickoff(), markets: btts(yes, no) }],
      placeBet: async (b: { betId: number }) => ({ reference: `R${b.betId}` }),
      isLoggedIn: async () => logged[id]!,
      openLogin: async () => { windows.push(id); logged[id] = true; return true; },
    });
    const agent = new Agent({ url: 'http://site.test', token, adapters: [book('betika', 2.2, 1.7), book('sportpesa', 1.8, 2.15)], maxStakeKes: 600, fetchImpl, log: () => {} });
    await agent.hello();
    expect(agent.work).toEqual({ keepAliveMinutes: 10, loginRequests: [] });
    await api('PUT', '/bot/settings', { session: { everyMinutes: 5 } });
    for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
    const login = async (id: string) => (await api('GET', '/bot')).json().books.find((b: any) => b.id === id).login;

    await agent.checkLogins(true);
    expect(agent.work.keepAliveMinutes).toBe(5);
    expect([await login('betika'), await login('sportpesa'), await login('odibets')]).toEqual(['in', 'in', null]);

    // Logged out: one notice and one Telegram message (with a button), however often it is checked.
    logged.betika = false;
    await agent.checkLogins(true);
    await agent.checkLogins(true);
    expect(await login('betika')).toBe('out');
    const alerts = sent.filter((m) => m.text.startsWith('🔴'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.text).toMatch(/Logged out of Betika/);
    expect(alerts[0]!.extra.reply_markup.inline_keyboard[0][0].callback_data).toBe('login:betika');
    const notes = (await api('GET', '/notifications')).json();
    expect(JSON.stringify(notes)).toMatch(/Logged out of Betika/);

    // Live bets at Betika are refused while logged out, and the arb's other leg with them.
    await agent.pushOdds();
    await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, strategies: { arb: { applyTax: false, totalStakeKes: 1000 } } });
    const s = (await api('POST', '/bot/scan')).json();
    const { batch } = (await api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true })).json();
    const b = (await api('GET', `/bot/batches/${batch.batchId}`)).json().batch;
    expect(b.placed).toBe(0);
    expect(JSON.stringify(b.bets)).toMatch(/logged out of Betika/);

    // "Log in" in the app: the agent opens the login window on its next poll, then reports the login.
    const r = await api('POST', '/bot/books/betika/login');
    expect(r.json().message).toMatch(/login window is opening/);
    expect((await api('GET', '/bot')).json().books.find((x: any) => x.id === 'betika').loginRequested).toBe(true);
    await agent.step();
    await agent.idle();
    expect(windows).toEqual(['betika']);
    expect(await login('betika')).toBe('in');
    expect(sent.at(-1)!.text).toMatch(/🟢 Logged in to Betika/);
    expect((await api('GET', '/bot')).json().books.find((x: any) => x.id === 'betika').loginRequested).toBe(false);

    // The Telegram button does the same.
    await bot.onCallback({ id: 'q', data: 'login:sportpesa', message: { chat: { id: 777 }, message_id: 2 } });
    expect(sent.at(-1)!.text).toMatch(/SportPesa login window is opening/);
    await agent.step();
    await agent.idle();
    expect(windows).toEqual(['betika', 'sportpesa']);

    // Not with the agent offline, nor for a bookmaker the agent cannot bet at.
    expect((await api('POST', '/bot/books/odibets/login')).json().error.code).toBe('NO_AGENT_BOOK');
    run(t.db, 'UPDATE mb_agents SET last_seen = 0');
    expect(await login('betika')).toBe('offline');
    expect((await api('POST', '/bot/books/betika/login')).json().error.code).toBe('AGENT_OFFLINE');
  });
});
