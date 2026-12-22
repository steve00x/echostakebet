// Money management: balances read by the agent, bets the account can't cover skipped, the bet journal, and
// the business dashboard.
import { describe, expect, it } from 'vitest';
import { run } from '../src/db.ts';
import { Agent } from '../../agent/src/agent.ts';
import { mockAdapter } from '../../agent/src/adapters/mock.ts';
import { parseBalance } from '../../agent/src/adapters/site.ts';
import { returnedFor } from '../src/services/multibook/money.ts';
import { fund, giveBotTokens, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const kickoff = () => new Date(Date.now() + 5 * 3600e3).toISOString();
const btts = (yes: number, no: number) => [{ type: 'btts', outcomes: [{ key: 'yes', odds: yes }, { key: 'no', odds: no }] }];

async function setup(phone: string, balances: Record<string, number>) {
  const t = await makeApp();
  const u = await registerUser(t, phone);
  giveBotTokens(t.db, u.userId);
  const api = (method: string, url: string, payload?: unknown, token = u.token) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: auth(token), payload: payload as object });
  const { token } = (await api('POST', '/bot/agents', { name: 'pc' })).json();
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
    return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const book = (id: string, yes: number, no: number) => ({
    ...mockAdapter(id, undefined, { balance: () => balances[id] ?? null }),
    readOdds: async () => [{ home: 'Gor Mahia', away: 'AFC Leopards', league: 'KPL', startTime: kickoff(), markets: btts(yes, no) }],
    placeBet: async (b: { betId: number }) => ({ reference: `R${b.betId}` }),
  });
  const agent = new Agent({ url: 'http://site.test', token, adapters: [book('betika', 2.2, 1.7), book('sportpesa', 1.8, 2.15)], maxStakeKes: 600, fetchImpl, log: () => {} });
  await agent.hello();
  await agent.pushOdds();
  for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
  await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, strategies: { arb: { applyTax: false, totalStakeKes: 1000 } } });
  const goLive = async () => {
    const s = (await api('POST', '/bot/scan')).json();
    return (await api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true })).json();
  };
  const money = async () => (await api('GET', '/bot/money')).json().money;
  return { t, u, api, agent, goLive, money };
}

describe('money management', () => {
  it('reads balances with the login check and skips a surebet an account cannot cover (fitting to balances off)', async () => {
    const { api, agent, goLive } = await setup('0777000001', { betika: 300, sportpesa: 5000 });
    // With fitting on (the default) the surebet is scaled down instead: see staking.test.ts.
    await api('PUT', '/bot/settings', { staking: { fitBalances: false } });
    await agent.checkLogins(true);
    const books = (await api('GET', '/bot')).json().books as { id: string; balanceKes: number | null }[];
    expect(books.find((b) => b.id === 'betika')!.balanceKes).toBe(300);
    // The Betika leg needs about KES 494: both legs are skipped, nothing is placed.
    const { batch } = await goLive();
    const detail = (await api('GET', `/bot/batches/${batch.batchId}`)).json().batch;
    const bets = detail.bets as { bookId: string; status: string; detail: string }[];
    expect(bets.map((b) => b.status)).toEqual(['skipped', 'skipped']);
    expect(bets.find((b) => b.bookId === 'betika')!.detail).toMatch(/not enough money at Betika: KES 300 there, this bet needs KES 49\d/);
  });

  it('writes placed bets in the journal, takes the stake off the balance, and settles them', async () => {
    const { api, agent, goLive, money } = await setup('0777000002', { betika: 5000, sportpesa: 5000 });
    await agent.checkLogins(true);
    await goLive();
    while (await agent.step()) { /* */ }
    let m = await money();
    expect(m.bets).toHaveLength(2);
    expect(m.bets.every((b: { source: string; result: null }) => b.source === 'bot' && b.result === null)).toBe(true);
    const betika = m.bets.find((b: { bookId: string }) => b.bookId === 'betika');
    expect(m.balances.find((b: { bookId: string }) => b.bookId === 'betika').balanceKes).toBe(5000 - betika.stake);
    expect(m.openStakeKes).toBe(1000);
    // Yes won at Betika (2.2); the SportPesa leg lost.
    const sp = m.bets.find((b: { bookId: string }) => b.bookId === 'sportpesa');
    await api('PUT', `/bot/money/bets/${betika.id}`, { result: 'won' });
    m = (await api('PUT', `/bot/money/bets/${sp.id}`, { result: 'lost' })).json().money;
    expect(m.summary).toMatchObject({ bets: 2, staked: 1000, returned: Math.round(betika.stake * 2.2) });
    expect(m.bot.bets).toBe(2);
    // Bot bets can't be deleted; hand-added ones can.
    expect((await api('DELETE', `/bot/money/bets/${betika.id}`)).statusCode).toBe(404);
  });

  it('keeps bets added by hand, with cash-outs, by bookmaker and month', async () => {
    const { api, money } = await setup('0777000003', {});
    const add = (x: object) => api('POST', '/bot/money/bets', { bookId: 'odibets', match: 'Tusker v Bandari', pick: 'Home', odds: 2.5, stake: 200, ...x });
    const a = (await add({})).json().id;
    const b = (await add({ bookId: 'mozzart', odds: 3, stake: 100 })).json().id;
    expect((await api('PUT', `/bot/money/bets/${b}`, { result: 'cashout' })).json().error.code).toBe('CASHOUT_AMOUNT');
    await api('PUT', `/bot/money/bets/${a}`, { result: 'half_won' });
    await api('PUT', `/bot/money/bets/${b}`, { result: 'cashout', cashoutKes: 150 });
    const m = await money();
    // Half won at 2.5: 100 back + 250 = 350 on 200. Cash-out: 150 on 100.
    expect(m.summary).toMatchObject({ bets: 2, staked: 300, returned: 500, profit: 200, roiPct: 66.7 });
    expect(m.manual.bets).toBe(2);
    expect(m.byBook.map((x: { name: string; profit: number }) => `${x.name} ${x.profit}`).sort()).toEqual(['mozzart 50', 'odibets 150']);
    expect(m.byMonth).toHaveLength(1);
    expect((await api('DELETE', `/bot/money/bets/${a}`)).json().money.bets).toHaveLength(1);
    expect((await add({ bookId: 'nosuchbook' })).statusCode).toBe(404);
  });

  it('works out returns and reads balances as sites show them', () => {
    expect([returnedFor('won', 100, 2), returnedFor('lost', 100, 2), returnedFor('void', 100, 2), returnedFor('half_won', 100, 2), returnedFor('half_lost', 100, 2), returnedFor('cashout', 100, 2, 80)])
      .toEqual([200, 0, 100, 150, 50, 80]);
    expect([parseBalance('KES 1,250.50'), parseBalance('Ksh. 1 250'), parseBalance('Balance: 0.00'), parseBalance('—')]).toEqual([1250.5, 1250, 0, null]);
  });

  it('gives the CEO the business numbers', async () => {
    const { t, u, api, agent, goLive } = await setup('0777000004', { betika: 5000, sportpesa: 5000 });
    fund(t.db, u.userId, 250);
    await api('POST', '/bot/tokens/buy', { pack: 2 });
    await api('POST', '/bot/tokens/buy', { pack: 0 });
    await agent.checkLogins(true);
    await goLive();
    while (await agent.step()) { /* */ }
    const boss = await registerUser(t, '0777000099');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", boss.userId);
    const b = (await api('GET', '/admin/bot/business', undefined, boss.token)).json().business;
    expect(b.revenue).toMatchObject({ todayKes: 250, weekKes: 250, monthKes: 250, allKes: 250 });
    expect(b.tokens).toMatchObject({ sold: 1150, spentOnBets: 20 });
    expect(b.users).toMatchObject({ withBot: 1, paying: 1, agentsOnline: 1 });
    expect(b.bets).toMatchObject({ placedToday: 2, placedWeek: 2, failRatePct: 0, stakedWeekKes: 1000 });
    expect(b.perDay).toHaveLength(30);
    expect(b.perDay.at(-1)).toMatchObject({ kes: 250, packs: 2, bets: 2 });
    expect(b.books.map((x: { id: string }) => x.id).sort()).toEqual(['betika', 'sportpesa']);
    expect(b.buyers[0]).toMatchObject({ userId: u.userId, spentKes: 250, packs: 2 });
    expect((await api('GET', '/admin/bot/business')).statusCode).toBe(403);
  });
});
