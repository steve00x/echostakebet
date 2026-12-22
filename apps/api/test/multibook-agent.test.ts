// The real agent (apps/agent) against the real server routes, with a practice adapter. Nothing is placed anywhere.
import { describe, expect, it } from 'vitest';
import { Agent } from '../../agent/src/agent.ts';
import { mockAdapter } from '../../agent/src/adapters/mock.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const kickoff = () => new Date(Date.now() + 5 * 3600e3).toISOString();
const btts = (yes: number, no: number) => [{ type: 'btts', outcomes: [{ key: 'yes', odds: yes }, { key: 'no', odds: no }] }];

describe('agent', () => {
  it('sends odds, takes approved bets one at a time, enforces its own stake cap and reports each result', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0733000001');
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
});
