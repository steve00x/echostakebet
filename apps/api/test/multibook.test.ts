// Bet Bot: odds matching, strategies, the dashboard API, the user's agent, batches and Telegram.
// Everything is local: odds come in through the agent route, and no bookmaker is ever contacted.
import { describe, expect, it } from 'vitest';
import { all, run } from '../src/db.ts';
import { updateSettings } from '../src/services/settings.ts';
import { filterFixtures, fromCanonical, isExcluded, mergeFixtures, type CanonicalFixture } from '../src/services/multibook/normalize.ts';
import { arb, banker, effectiveOdds, value } from '../src/services/multibook/strategy.ts';
import { botEnv } from '../src/services/multibook/service.ts';
import { BotTelegram, type TelegramApi } from '../src/services/multibook/telegram.ts';
import { giveBotTokens, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const KICKOFF = () => new Date(Date.now() + 5 * 3600e3).toISOString();
const fx = (home: string, away: string, markets: CanonicalFixture['markets'], extra: Partial<CanonicalFixture> = {}): CanonicalFixture =>
  ({ home, away, league: 'England Premier League', startTime: KICKOFF(), markets, ...extra });
const btts = (yes: number, no: number) => ({ type: 'btts', outcomes: [{ key: 'yes', odds: yes }, { key: 'no', odds: no }] });
const x12 = (h: number, d: number, a: number) => ({ type: '1x2', outcomes: [{ key: '1', odds: h }, { key: 'x', odds: d }, { key: '2', odds: a }] });
const tax = { whtRate: 0.2, exciseRate: 0 };

describe('odds matching', () => {
  it('drops SRL, virtual and esports fixtures and matches team names across bookmakers', () => {
    const a = fromCanonical([fx('Manchester City FC', 'Arsenal', [x12(1.5, 4, 6)]), fx('Arsenal SRL', 'Chelsea SRL', [x12(2, 3, 4)])], 'betika', 'agent:betika');
    const b = fromCanonical([fx('Manchester City', 'Arsenal FC', [x12(1.55, 4, 6)]), fx('Chelsea', 'Spurs', [x12(2, 3, 4)], { league: 'Virtual Football' })], 'sportpesa', 'agent:sportpesa');
    const merged = filterFixtures(mergeFixtures([a, b]), { excludePattern: '\\b(srl|simulated|virtual|cyber|esports)\\b', minMinutesToKickoff: 10, maxHoursToKickoff: 24 });
    expect(merged).toHaveLength(1);
    expect(Object.keys(merged[0]!.books).sort()).toEqual(['betika', 'sportpesa']);
    expect(isExcluded({ league: 'Serie A', home: 'Sorrento', away: 'Virtus Entella' })).toBe(false);
  });
});

describe('strategies', () => {
  const fixtures = mergeFixtures([
    fromCanonical([fx('Arsenal', 'Chelsea', [btts(2.2, 1.7), x12(1.25, 6, 11)])], 'betika', 'a'),
    fromCanonical([fx('Arsenal', 'Chelsea', [btts(1.8, 2.15), x12(1.28, 6.2, 10)])], 'sportpesa', 'b'),
    fromCanonical([fx('Arsenal', 'Chelsea', [btts(1.95, 1.95)])], 'pinnacle', 'c'),
    fromCanonical([fx('Arsenal', 'Chelsea', [btts(1.9, 2.0)])], 'bet365', 'd'),
  ]);

  it('banker takes short prices at the best bookmaker', () => {
    const picks = banker(fixtures, { minImpliedProb: 0.75, minOdds: 1.15, maxOdds: 1.33, marketTypes: ['1x2'], periods: ['fulltime'], minBooksAgreeing: 2 }, ['betika', 'sportpesa']);
    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({ bookId: 'sportpesa', odds: 1.28, outcome: '1', booksAgreeing: 2 });
  });

  it('arb finds a two-way edge across bookmakers and tax removes it', () => {
    const [a] = arb(fixtures, { minEdgePct: 1, totalStakeKes: 1000, applyTax: false, maxLegOdds: 10 }, ['betika', 'sportpesa'], tax);
    expect(a!.edgePct).toBe(8.03);
    expect(a!.legs.map((l) => [l.bookId, l.odds])).toEqual([['betika', 2.2], ['sportpesa', 2.15]]);
    expect(a!.guaranteedReturnKes).toBeGreaterThan(1000);
    expect(arb(fixtures, { minEdgePct: 1, totalStakeKes: 1000, applyTax: true, maxLegOdds: 10 }, ['betika', 'sportpesa'], tax)).toHaveLength(0);
  });

  it('value compares against Pinnacle, with bet365 as a fallback or a second opinion', () => {
    const cfg = { references: ['pinnacle', 'bet365'], referenceMode: 'fallback' as const, minEvPct: 3, fallbackExtraEvPct: 2, maxEvPct: 25, applyTax: false };
    const books = ['betika', 'sportpesa', 'pinnacle', 'bet365'];
    const picks = value(fixtures, cfg, books, tax);
    expect(picks.map((p) => [p.bookId, p.outcome, p.evPct, p.references])).toEqual([['betika', 'yes', 10, ['pinnacle']], ['sportpesa', 'no', 7.5, ['pinnacle']]]);
    // Consensus: bet365 must agree too (its fair "yes" is lower, so the EV is the smaller of the two).
    const both = value(fixtures, { ...cfg, referenceMode: 'consensus' }, books, tax);
    expect(both.find((p) => p.outcome === 'yes')!.references).toEqual(['pinnacle', 'bet365']);
    expect(effectiveOdds(2, tax)).toBeCloseTo(1.8);
  });
});

async function setup() {
  const t = await makeApp();
  const u = await registerUser(t, '0722000001');
  giveBotTokens(t.db, u.userId);
  const h = auth(u.token);
  const api = (method: string, url: string, payload?: unknown, headers = h) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers, payload: payload as object });
  const token = (await api('POST', '/bot/agents', { name: 'my laptop' })).json().token as string;
  const agent = (url: string, payload: unknown) => api('POST', `/bot/agent${url}`, payload, auth(token));
  await agent('/hello', { odds: ['betika', 'sportpesa'], bets: ['betika', 'sportpesa'], version: 'test' });
  return { t, u, api, agent };
}

/** Agent odds for two bookmakers with a 2-way arb on several matches. */
async function pushArbs(agent: (url: string, p: unknown) => Promise<any>, matches = 1) {
  const teams = Array.from({ length: matches }, (_, i) => [`Home ${String.fromCharCode(65 + i)}`, `Away ${String.fromCharCode(65 + i)}`] as const);
  await agent('/odds', { bookId: 'betika', fixtures: teams.map(([h, a]) => fx(h, a, [btts(2.2, 1.7)])) });
  await agent('/odds', { bookId: 'sportpesa', fixtures: teams.map(([h, a]) => fx(h, a, [btts(1.8, 2.15)])) });
}

describe('Bet Bot API', () => {
  it('users pick their own bookmakers; references are read-only; choices persist', async () => {
    const { t, api } = await setup();
    const first = (await api('GET', '/bot')).json();
    expect(first.books.length).toBeGreaterThan(20);
    expect(first.books.find((b: any) => b.id === 'bet365')).toMatchObject({ role: 'reference', enabled: true });
    expect(first.settings.dryRun).toBe(true);
    const on = (await api('PUT', '/bot/books/odibets', { enabled: true })).json();
    expect(on.warning).toMatch(/BCLB/);
    expect((await api('PUT', '/bot/books/bet365', { enabled: true })).json().error.code).toBe('REFERENCE_BOOK');
    expect((await api('GET', '/bot')).json().books.find((b: any) => b.id === 'odibets').enabled).toBe(true);
    // Another user has their own choices.
    const other = await registerUser(t, '0722000002');
    expect((await api('GET', '/bot', undefined, auth(other.token))).json().books.find((b: any) => b.id === 'odibets').enabled).toBe(false);
  });

  it('scan → dry-run go live → one summary; a scan runs once', async () => {
    const { t, u, api, agent } = await setup();
    await pushArbs(agent);
    for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
    await api('PUT', '/bot/settings', { mode: 'arb', strategies: { arb: { applyTax: false } } });
    const s = (await api('POST', '/bot/scan')).json();
    expect(s.result.arbs).toHaveLength(1);
    expect(s.used).toEqual({ betika: 'agent', sportpesa: 'agent' });
    const go = (await api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true })).json().batch;
    expect(go).toMatchObject({ dryRun: true, status: 'done', dryRunCount: 2, placed: 0 });
    expect((await api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true })).json().error.code).toBe('ALREADY_EXECUTED');
    expect(all(t.db, "SELECT * FROM notifications WHERE user_id = ? AND title LIKE 'Bet Bot batch%'", u.userId)).toHaveLength(1);
    expect((await agent('/claim', {})).json().bet).toBeNull();
  });

  it('live batches go to the agent one at a time, capped, with a circuit breaker', async () => {
    const { api, agent } = await setup();
    await pushArbs(agent, 4); // 4 arbs = 8 legs
    for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
    await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, maxBetsPerBatch: 5, maxConsecutiveErrors: 2, strategies: { arb: { applyTax: false } } });
    const s = (await api('POST', '/bot/scan')).json();
    const batch = (await api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true })).json().batch;
    expect(batch).toMatchObject({ attempted: 4, deferred: 4, pending: 4 }); // 5 allowed, arb legs never split

    const first = (await agent('/claim', {})).json().bet;
    expect((await agent('/claim', {})).json().bet).toBeNull(); // one at a time
    await agent('/report', { betId: first.betId, status: 'placed' });
    const second = (await agent('/claim', {})).json().bet;
    expect(second.groupId).toBe(first.groupId);
    await agent('/report', { betId: second.betId, status: 'placed' });
    // Two errors in a row open the breaker; a failed leg also cancels its partner.
    const third = (await agent('/claim', {})).json().bet;
    await agent('/report', { betId: third.betId, status: 'error', detail: 'odds changed' });
    const after = (await api('GET', `/bot/batches/${batch.batchId}`)).json().batch;
    expect(after).toMatchObject({ status: 'done', placed: 2, errors: 1, skipped: 1, stakedKes: first.stake + second.stake });
    expect(after.bets.find((b: any) => b.status === 'skipped').detail).toMatch(/another leg/);
    expect(after.incompleteGroups).toEqual([]);
  });

  it('the breaker stops a batch after repeated errors', async () => {
    const { api, agent } = await setup();
    await agent('/odds', { bookId: 'betika', fixtures: ['A', 'B', 'C', 'D'].map((k) => fx(`H${k}`, `A${k}`, [x12(1.25, 6, 11)])) });
    await api('PUT', '/bot/books/betika', { enabled: true });
    await api('PUT', '/bot/settings', { mode: 'banker', dryRun: false, maxConsecutiveErrors: 2, strategies: { banker: { marketTypes: ['1x2'] } } });
    const s = (await api('POST', '/bot/scan')).json();
    const { batchId } = (await api('POST', `/bot/scans/${s.scanId}/golive`, { confirm: true })).json().batch;
    for (let i = 0; i < 2; i++) {
      const b = (await agent('/claim', {})).json().bet;
      await agent('/report', { betId: b.betId, status: 'error', detail: 'login required' });
    }
    const after = (await api('GET', `/bot/batches/${batchId}`)).json().batch;
    expect(after).toMatchObject({ status: 'halted', errors: 2, skipped: 2, halted: '2 errors in a row' });
  });

  it('agents only touch their own user; bad tokens are refused', async () => {
    const { t, agent } = await setup();
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/bot/agent/claim', headers: auth('esa_nope') })).statusCode).toBe(401);
    expect((await agent('/report', { betId: 999, status: 'placed' })).json().ok).toBe(false);
    expect((await agent('/odds', { bookId: 'bet365', fixtures: [] })).statusCode).toBe(404);
  });

  it('admins edit the catalogue; the site-wide switch turns the bot off', async () => {
    const { t, api } = await setup();
    const admin = await registerUser(t, '0700000077');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", admin.userId);
    const ah = auth(admin.token);
    expect((await api('PUT', '/admin/bot/books/odibets', { licenseStatus: 'listed' })).statusCode).toBe(403);
    const ok = (await api('PUT', '/admin/bot/books/odibets', { licenseStatus: 'listed', url: 'https://odibets.com/' }, ah)).json();
    expect(ok.book.licenseStatus).toBe('listed');
    expect((await api('PUT', '/bot/books/odibets', { enabled: true })).json().warning).toBeNull();
    updateSettings(t.db, { botEnabled: false });
    await api('PUT', '/bot/books/betika', { enabled: true });
    expect((await api('POST', '/bot/scan')).json().error.code).toBe('BOT_OFF');
  });
});

describe('Telegram', () => {
  it('links a chat with a code, toggles books and sends one summary per batch', async () => {
    const { t, u, api, agent } = await setup();
    const sent: { chat: string; text: string; extra?: any }[] = [];
    const fake: TelegramApi = {
      sendMessage: async (chat, text, extra) => { sent.push({ chat, text, extra }); return {}; },
      editMessageReplyMarkup: async () => ({}), answerCallbackQuery: async () => ({}),
    };
    const bot = new BotTelegram(t.db, fake, botEnv({}), 'https://example.test');
    bot.followBatches();
    await bot.onMessage({ chat: { id: 555 }, text: '/scan' });
    expect(sent.at(-1)!.text).toMatch(/isn't linked/);
    const { code } = (await api('POST', '/bot/telegram/code')).json();
    await bot.onMessage({ chat: { id: 555 }, text: `/link ${code}` });
    expect(sent.at(-1)!.text).toMatch(/Linked/);

    await bot.onCallback({ id: 'q', data: 'book:betika', message: { chat: { id: 555 }, message_id: 1 } });
    await bot.onCallback({ id: 'q', data: 'book:sportpesa', message: { chat: { id: 555 }, message_id: 1 } });
    expect((await api('GET', '/bot')).json().books.filter((b: any) => b.enabled && b.role === 'betting').map((b: any) => b.id).sort()).toEqual(['betika', 'sportpesa']);

    await pushArbs(agent);
    await bot.onMessage({ chat: { id: 555 }, text: '/mode arb' });
    await api('PUT', '/bot/settings', { strategies: { arb: { applyTax: false } } });
    await bot.onMessage({ chat: { id: 555 }, text: '/scan' });
    expect(sent.at(-1)!.text).toMatch(/arb: 1 found/);
    await bot.onMessage({ chat: { id: 555 }, text: '/golive' });
    const button = sent.at(-1)!.extra.reply_markup.inline_keyboard[0][0].callback_data;
    const before = sent.length;
    await bot.onCallback({ id: 'q', data: button, message: { chat: { id: 555 }, message_id: 2 } });
    const after = sent.slice(before);
    expect(after).toHaveLength(1);
    expect(after[0]!.text).toMatch(/DRY RUN batch #\d+: 2 of 2 bets/);
    expect(u.userId).toBeGreaterThan(0);
  });
});
