// Bet Bot tokens: packs from the wallet, real bets paid per bet (held, then refunded if not placed), free dry
// runs, and admin grants.
import { describe, expect, it } from 'vitest';
import { all, run } from '../src/db.ts';
import { Agent } from '../../agent/src/agent.ts';
import { mockAdapter } from '../../agent/src/adapters/mock.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const kickoff = () => new Date(Date.now() + 5 * 3600e3).toISOString();
const btts = (yes: number, no: number) => [{ type: 'btts', outcomes: [{ key: 'yes', odds: yes }, { key: 'no', odds: no }] }];

async function setup(phone: string, fail: string[] = []) {
  const t = await makeApp();
  const u = await registerUser(t, phone);
  const api = (method: string, url: string, payload?: unknown, token = u.token) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: auth(token), payload: payload as object });
  const { token } = (await api('POST', '/bot/agents', { name: 'pc' })).json();
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
    return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const book = (id: string, yes: number, no: number) => ({
    ...mockAdapter(id),
    readOdds: async () => [{ home: 'Gor Mahia', away: 'AFC Leopards', league: 'KPL', startTime: kickoff(), markets: btts(yes, no) }],
    placeBet: async (b: { betId: number }) => { if (fail.includes(id)) throw new Error('site error'); return { reference: `R${b.betId}` }; },
  });
  const agent = new Agent({ url: 'http://site.test', token, adapters: [book('betika', 2.2, 1.7), book('sportpesa', 1.8, 2.15)], maxStakeKes: 600, fetchImpl, log: () => {} });
  await agent.hello();
  await agent.pushOdds();
  for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
  await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, strategies: { arb: { applyTax: false, totalStakeKes: 1000 } } });
  const goLive = async () => {
    const s = (await api('POST', '/bot/scan')).json();
    return api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true });
  };
  const tokens = async () => (await api('GET', '/bot/tokens')).json().tokens;
  return { t, u, api, agent, goLive, tokens };
}

describe('Bet Bot tokens', () => {
  it('sells packs from the wallet: KES 50 = 150, KES 150 = 500, KES 200 = 1,000', async () => {
    const { t, u, api, tokens } = await setup('0744000001');
    expect((await tokens()).packs).toEqual([{ kes: 50, tokens: 150 }, { kes: 150, tokens: 500 }, { kes: 200, tokens: 1000 }]);
    expect((await api('POST', '/bot/tokens/buy', { pack: 1 })).json().error.code).toBe('INSUFFICIENT_FUNDS');
    fund(t.db, u.userId, 160);
    const r = (await api('POST', '/bot/tokens/buy', { pack: 1 })).json();
    expect(r).toMatchObject({ balance: 500, wallet: 1000 });
    expect(all(t.db, "SELECT amount, description FROM ledger WHERE user_id = ? AND kind = 'bot_tokens'", u.userId)).toEqual([{ amount: -15000, description: 'Bet Bot tokens: 500' }]);
    expect((await tokens()).history[0]).toMatchObject({ delta: 500, kind: 'purchase' });
  });

  it('refuses a live batch without enough tokens, holds tokens per bet and refunds the ones not placed', async () => {
    const { t, u, api, agent, goLive, tokens } = await setup('0744000002', ['sportpesa']);
    // The arb has 2 legs: 20 tokens.
    const none = await goLive();
    expect(none.json().error).toMatchObject({ code: 'NO_TOKENS' });
    expect(none.json().error.message).toMatch(/need 20 tokens and you have 0/);
    expect(all(t.db, 'SELECT id FROM mb_batches WHERE user_id = ?', u.userId)).toEqual([]);

    run(t.db, 'INSERT INTO mb_tokens (user_id, balance, updated_at) VALUES (?, 25, 0)', u.userId);
    const { batch } = (await goLive()).json();
    expect((await tokens()).balance).toBe(5);
    while (await agent.step()) { /* */ }
    const done = (await api('GET', `/bot/batches/${batch.batchId}`)).json().batch;
    expect(done).toMatchObject({ status: 'done', placed: 1 });
    // One leg placed (10 tokens), the other failed: its 10 come back.
    const tk = await tokens();
    expect(tk.balance).toBe(15);
    expect(tk.history.slice(0, 2).map((h: { kind: string; delta: number }) => `${h.kind} ${h.delta}`)).toEqual(['refund 10', 'hold -20']);
  });

  it('dry runs and admins pay nothing; the price per bet is a setting', async () => {
    const { t, u, api, goLive, tokens } = await setup('0744000003');
    await api('PUT', '/bot/settings', { dryRun: true });
    expect((await goLive()).statusCode).toBe(200);
    expect((await tokens()).balance).toBe(0);
    await api('PUT', '/bot/settings', { dryRun: false });
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", u.userId);
    expect((await tokens()).enabled).toBe(false);
    expect((await goLive()).statusCode).toBe(200);
    expect((await tokens()).balance).toBe(0);
  });

  it('lets an admin give bonus tokens or take them back, with a record and a notice', async () => {
    const { t, u, api, tokens } = await setup('0744000004');
    const boss = await registerUser(t, '0744000099');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", boss.userId);
    const give = (await api('POST', `/admin/bot/tokens/${u.userId}`, { delta: 300, note: 'Welcome bonus' }, boss.token)).json();
    expect(give).toEqual({ balance: 300 });
    expect((await api('POST', `/admin/bot/tokens/${u.userId}`, { delta: -500 }, boss.token)).json().error.code).toBe('TOO_MANY');
    expect((await api('POST', `/admin/bot/tokens/${u.userId}`, { delta: -100, note: 'Mistake' }, boss.token)).json()).toEqual({ balance: 200 });
    expect((await tokens()).history.map((h: { kind: string; delta: number; note: string }) => `${h.kind} ${h.delta} ${h.note}`)).toEqual(['remove -100 Mistake', 'grant 300 Welcome bonus']);
    expect(JSON.stringify((await api('GET', '/notifications')).json())).toMatch(/300 Bet Bot tokens/);
    const list = (await api('GET', '/admin/bot/tokens?q=0744000004', undefined, boss.token)).json().accounts;
    expect(list[0]).toMatchObject({ userId: u.userId, balance: 200 });
    // Not for a normal user.
    expect((await api('POST', `/admin/bot/tokens/${u.userId}`, { delta: 1000 })).statusCode).toBe(403);
    expect(all(t.db, "SELECT action FROM audit_log WHERE action = 'bot_tokens_adjusted'")).toHaveLength(2);
  });
});
