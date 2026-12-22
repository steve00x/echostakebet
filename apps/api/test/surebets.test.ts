// Live surebets: the surebet maths, the shared live feed (against a fake OddsPapi), the dashboard
// routes, and auto-bet. Nothing leaves this machine.
import { beforeEach, describe, expect, it } from 'vitest';
import { all, one } from '../src/db.ts';
import { fromCanonical, mergeFixtures, type CanonicalFixture } from '../src/services/multibook/normalize.ts';
import { clearOddsCache } from '../src/services/multibook/sources.ts';
import { findSurebets, priceSurebet } from '../src/services/multibook/surebets.ts';
import { liveFeedFor, type LiveFeed } from '../src/services/multibook/livefeed.ts';
import { toaToCanonical } from '../src/services/multibook/theoddsapi.ts';
import { autoSurebetPass, botEnv, createLinkCode, updateBotSettings } from '../src/services/multibook/service.ts';
import { BotTelegram, type TelegramApi } from '../src/services/multibook/telegram.ts';
import { makeApp, registerUser } from './helpers.ts';

const KICK = () => new Date(Date.now() + 5 * 3600e3).toISOString();
const x12 = (h: number, d: number, a: number) => ({ type: '1x2', outcomes: [{ key: '1', odds: h }, { key: 'x', odds: d }, { key: '2', odds: a }] });
const ou = (o: number, u: number) => ({ type: 'totals', line: 2.5, outcomes: [{ key: 'over', odds: o }, { key: 'under', odds: u }] });
const fx = (markets: CanonicalFixture['markets']): CanonicalFixture => ({ home: 'Gor Mahia', away: 'AFC Leopards', startTime: KICK(), markets });
const tax = { whtRate: 0.2, exciseRate: 0 };

describe('surebet maths', () => {
  it('finds 3-way and 2-way surebets across bookmakers, never at one bookmaker alone or with a missing outcome', () => {
    const merged = mergeFixtures([
      fromCanonical([fx([x12(2.2, 3.4, 3.5), ou(2.1, 1.7)])], 'betika', 'a'),
      fromCanonical([fx([x12(1.9, 3.9, 3.6), ou(1.8, 2.05)])], 'sportpesa', 'b'),
      fromCanonical([fx([x12(2.0, 3.5, 4.3), { type: '1x2', period: 'p1', outcomes: [{ key: '1', odds: 9 }, { key: '2', odds: 9 }] }])], 'odibets', 'c'),
    ]);
    const found = findSurebets(merged);
    expect(found.map((s) => [s.marketType, s.legs.map((l) => `${l.outcome}@${l.bookId}`).join(' ')])).toEqual([
      ['1x2', '1@betika x@sportpesa 2@odibets'],
      ['totals', 'over@betika under@sportpesa'],
    ]);
    expect(found[0]!.edgePct).toBeCloseTo((1 - (1 / 2.2 + 1 / 3.9 + 1 / 4.3)) * 100, 1);
    // Only one bookmaker's own prices: not a surebet even when they add up under 100%.
    expect(findSurebets(fromCanonical([fx([ou(2.1, 2.1)])], 'betika', 'a'))).toEqual([]);
    // Reference bookmakers are left out; old prices are ignored.
    expect(findSurebets(merged, { exclude: new Set(['odibets']) }).map((s) => `${s.marketType} ${s.legs.at(-1)!.bookId}`)).toEqual(['totals sportpesa', '1x2 sportpesa']);
    const old = mergeFixtures([fromCanonical([fx([ou(2.1, 1.7)])], 'betika', 'a', 1000), fromCanonical([fx([ou(1.8, 2.05)])], 'sportpesa', 'b', 100_000)]);
    expect(findSurebets(old, { maxAgeMs: 60_000, now: 100_000 })).toEqual([]);
    expect(findSurebets(old, { maxAgeMs: 120_000, now: 100_000 })).toHaveLength(1);
  });

  it('splits the stake so every result returns the same, before or after tax', () => {
    const [c] = findSurebets(mergeFixtures([fromCanonical([fx([ou(2.1, 1.7)])], 'betika', 'a'), fromCanonical([fx([ou(1.8, 2.05)])], 'sportpesa', 'b')]));
    const raw = priceSurebet(c!, { totalStakeKes: 1000, tax, countTax: false, now: Date.now() });
    const [o, u] = raw.legs;
    expect(Math.abs(o!.stakeKes * 2.1 - u!.stakeKes * 2.05)).toBeLessThan(3);
    expect(raw.profitKes).toBeGreaterThan(0);
    expect(raw.taxedEdgePct).toBeLessThan(0); // 20% WHT on winnings wipes out a 3.6% edge
    const taxed = priceSurebet(c!, { totalStakeKes: 1000, tax, countTax: true, now: Date.now() });
    expect(taxed.profitKes).toBeLessThan(0);
  });
});

// ---- a fake OddsPapi ----
const MARKETS = [
  { marketId: 101, marketType: '1x2', period: 'fulltime', handicap: 0, outcomes: [{ outcomeId: 1, outcomeName: '1' }, { outcomeId: 2, outcomeName: 'X' }, { outcomeId: 3, outcomeName: '2' }] },
];
const price = (p: number, exchange = false) => ({ players: { 0: { price: p, active: true, exchangeMeta: exchange ? { lay: 1 } : null } } });
const book = (h: number, d: number, a: number, exchange = false) => ({
  bookmakerIsActive: true, suspended: false,
  markets: { 101: { marketActive: true, outcomes: { 1: price(h, exchange), 2: price(d, exchange), 3: price(a, exchange) } } },
});

function fakeOddsPapi(start: number) {
  const calls: string[] = [];
  const fixture = (id: string, h: number, extra: Record<string, unknown> = {}) => ({ fixtureId: id, participant1Id: 1, participant2Id: 2,
    participant1Name: `Home ${id}`, participant2Name: `Away ${id}`, tournamentId: 17, tournamentName: 'Premier League', statusId: 0,
    startTime: new Date(start + h * 3600e3).toISOString(), ...extra });
  const odds: Record<string, unknown> = {
    f1: { ...fixture('f1', 3), bookmakerOdds: {
      betika: book(2.2, 3.4, 3.5), '1xbet': book(2.0, 3.9, 3.6), newbook: book(2.05, 3.5, 4.3),
      'pinnacle+30': book(2.1, 3.7, 4.6), 'betfair-ex': book(2.6, 4.5, 5.0, true) } },
    f2: { ...fixture('f2', 4), bookmakerOdds: { betika: book(1.9, 3.3, 3.8), '1xbet': book(1.9, 3.3, 3.8) } },
  };
  const fetchImpl = (async (input: URL | string) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/v4', '');
    calls.push(path === '/odds' ? `/odds ${url.searchParams.get('fixtureId')}` : path);
    const body: unknown = {
      '/account': { current_subscription_id: 's', subscriptions: [{ subscription_id: 's', is_active: true, request_limit: 100_000, request_count: 1000, valid_until: null }] },
      '/bookmakers': [{ slug: 'newbook', bookmakerName: 'New Book' }],
      '/fixtures': [fixture('f1', 3), fixture('f2', 4), fixture('f3', 2, { tournamentName: 'SRL Premier League' }), fixture('f4', -1)],
      '/markets': MARKETS, '/participants': {}, '/tournaments': [{ tournamentId: 17, tournamentName: 'Premier League', categoryName: 'England' }],
      '/odds': odds[url.searchParams.get('fixtureId') ?? ''],
    }[path];
    return new Response(JSON.stringify(body ?? {}), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// ---- a fake The Odds API ----
const toaBook = (key: string, title: string, h: number, d: number, a: number) => ({ key, title, last_update: new Date().toISOString(), markets: [
  { key: 'h2h', outcomes: [{ name: 'Home f1', price: h }, { name: 'Away f1', price: a }, { name: 'Draw', price: d }] },
  { key: 'spreads', outcomes: [{ name: 'Home f1', price: 1.95, point: -0.5 }, { name: 'Away f1', price: 1.9, point: 0.5 }] },
  { key: 'totals', outcomes: [{ name: 'Over', price: 1.8, point: 2.5 }, { name: 'Under', price: 2.0, point: 2.5 }] },
] });
function fakeTheOddsApi(start: number) {
  const calls: string[] = [];
  const event = { id: 'e1', sport_key: 'soccer_epl', sport_title: 'EPL', commence_time: new Date(start + 3 * 3600e3).toISOString(), home_team: 'Home f1', away_team: 'Away f1',
    bookmakers: [toaBook('williamhill', 'William Hill', 2.0, 4.2, 3.4), toaBook('betway', 'Betway', 2.05, 3.5, 3.9), toaBook('onexbet', '1xBet', 1.9, 3.3, 3.4),
      toaBook('pinnacle', 'Pinnacle', 2.1, 3.6, 4.0), toaBook('betfair_ex_uk', 'Betfair', 3, 5, 6)] };
  const ml = (key: string, title: string, h: number, a: number) => ({ key, title, markets: [{ key: 'h2h', outcomes: [{ name: 'Lakers', price: h }, { name: 'Celtics', price: a }] }] });
  const nba = { id: 'n1', sport_key: 'basketball_nba', sport_title: 'NBA', commence_time: new Date(start + 5 * 3600e3).toISOString(), home_team: 'Lakers', away_team: 'Celtics',
    bookmakers: [ml('williamhill', 'William Hill', 2.1, 1.8), ml('skybet', 'Sky Bet', 1.85, 2.05)] };
  const fetchImpl = (async (input: URL | string) => {
    const url = new URL(String(input));
    calls.push(url.pathname.replace('/v4', ''));
    const body = url.pathname === '/v4/sports'
      ? [{ key: 'soccer_epl', title: 'EPL', active: true, has_outrights: false }, { key: 'soccer_fifa_world_cup_winner', title: 'World Cup Winner', active: true, has_outrights: true },
        { key: 'basketball_nba', title: 'NBA', active: true, has_outrights: false },
        { key: 'basketball_nba_championship_winner', title: 'NBA Championship Winner', active: true, has_outrights: true }]
      : url.pathname === '/v4/sports/soccer_epl/odds' ? [event]
      : url.pathname === '/v4/sports/basketball_nba/odds' ? [nba] : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'x-requests-remaining': '20000', 'x-requests-used': '6' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function makeFeed(db: Parameters<typeof liveFeedFor>[0], requestsPerMinute: number | null, which: { op?: boolean; toa?: boolean; sports?: string[] } = { op: true }) {
  let clock = Date.now();
  const op = fakeOddsPapi(clock);
  const toa = fakeTheOddsApi(clock);
  const fetchImpl = ((input: URL | string, init?: RequestInit) =>
    (new URL(String(input)).hostname === 'api.the-odds-api.com' ? toa.fetchImpl : op.fetchImpl)(input, init)) as typeof fetch;
  const feed = liveFeedFor(db, { apiKey: which.op ? 'test-key' : null, requestsPerMinute, hours: 48, maxFixtures: 100, tournamentIds: [], urlEveryMs: 10_000,
    fetchImpl, minGapMs: 0, now: () => clock,
    theOddsApi: { apiKey: which.toa ? 'toa-key' : null, regions: 'uk,eu', markets: 'h2h,spreads,totals', sports: which.sports ?? [], creditsPerMinute: null } });
  return { feed, calls: op.calls, toaCalls: toa.calls, advance: (ms: number) => { clock += ms; } };
}
const ticks = async (f: { feed: LiveFeed; advance: (ms: number) => void }, n: number, ms = 1000) => {
  for (let i = 0; i < n; i++) { await f.feed.tick(); f.advance(ms); }
};

describe('live feed', () => {
  beforeEach(() => clearOddsCache());

  it('reads every bookmaker per match, adds new bookmakers, skips exchanges, SRL and started matches', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, 240);
    await ticks(f, 3);
    expect(f.calls.filter((c) => c.startsWith('/odds'))).toEqual(['/odds f1', '/odds f2']);
    const st = f.feed.status();
    expect(st).toMatchObject({ oddspapi: true, listed: 2, fixtures: 2, bookmakers: 4, surebets: 1 });
    expect(one(t.db, "SELECT name, tier FROM mb_books WHERE id = 'newbook'")).toMatchObject({ name: 'New Book', tier: 4 });
    expect(one(t.db, "SELECT 1 AS x FROM mb_books WHERE id = 'betfair-ex'")).toBeUndefined();
    const [sb] = [...f.feed.view().sure.values()].flat();
    // Pinnacle's 4.6 is a reference price: never a leg.
    expect(sb!.legs.map((l) => `${l.outcome}@${l.bookId}@${l.odds}`)).toEqual(['1@betika@2.2', 'x@1xbet@3.9', '2@newbook@4.3']);
    // The match with a surebet is refreshed before the other one.
    await ticks(f, 1);
    expect(f.calls.filter((c) => c.startsWith('/odds')).at(-1)).toBe('/odds f1');
    await ticks(f, 1, 2000);
    expect(f.feed.status().avgRefreshS).not.toBeNull();
  });

  it('spreads what is left of the monthly quota when no budget is set', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, null);
    await ticks(f, 1);
    const st = f.feed.status();
    expect(st.budget).toBe('auto');
    expect(st.quota).toMatchObject({ limit: 100_000, used: 1000 });
    const minutesLeft = (Date.parse(st.quota!.resetsAt) - Date.now()) / 60e3;
    expect(st.requestsPerMinute).toBeCloseTo(Math.min(240, (99_000 * 0.9) / minutesLeft), 0);
  });
});

describe('surebets for users', () => {
  beforeEach(() => clearOddsCache());

  it('lists surebets, says which bookmakers block betting, bets picked ones and auto-bets each one once', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, 240);
    await ticks(f, 3);
    const u = await registerUser(t);
    const h = { authorization: `Bearer ${u.token}` };
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: h, payload: payload as object });

    let list = (await api('GET', '/bot/surebets')).json();
    expect(list).toMatchObject({ total: 1, canBet: 0, feed: { oddspapi: true, bookmakers: 4 } });
    expect(list.surebets[0].problems).toEqual(['Betika: not turned on', '1xBet: not turned on', 'New Book: not turned on']);

    for (const b of ['betika', '1xbet', 'newbook']) expect((await api('PUT', `/bot/books/${b}`, { enabled: true })).statusCode).toBe(200);
    list = (await api('GET', '/bot/surebets')).json();
    expect(list.canBet).toBe(1);
    const sb = list.surebets[0];
    expect(sb.legs.reduce((s: number, l: { stakeKes: number }) => s + l.stakeKes, 0)).toBe(sb.totalStakeKes);

    // Only my bookmakers: without New Book, 1xBet's 3.6 is the best away price, and it's still a surebet.
    await api('PUT', '/bot/books/newbook', { enabled: false });
    await api('PUT', '/bot/settings', { surebets: { scope: 'mine' } });
    const mine = (await api('GET', '/bot/surebets')).json();
    expect(mine.surebets[0].legs.map((l: { bookId: string }) => l.bookId)).toEqual(['betika', '1xbet', '1xbet']);
    await api('PUT', '/bot/books/newbook', { enabled: true });
    await api('PUT', '/bot/settings', { surebets: { scope: 'all' } });

    expect((await api('POST', '/bot/surebets/bet', { keys: ['nope'], confirm: true })).json().error.code).toBe('SUREBET_GONE');
    const bet = (await api('POST', '/bot/surebets/bet', { keys: [sb.key], confirm: true })).json();
    expect(bet.batch).toMatchObject({ dryRun: true, status: 'done', dryRunCount: 3 });

    // Auto-bet: off by default; once on, each surebet is bet once, within the user's limits.
    const env = botEnv({});
    expect(autoSurebetPass(t.db, env, f.feed)).toEqual([]);
    updateBotSettings(t.db, u.userId, { surebets: { countTax: false, auto: { enabled: true, minEdgePct: 1 } } });
    const started = autoSurebetPass(t.db, env, f.feed);
    expect(started).toHaveLength(1);
    expect(all(t.db, 'SELECT status FROM mb_bets WHERE batch_id = ?', started[0]).map((r) => r.status)).toEqual(['dry_run', 'dry_run', 'dry_run']);
    expect(autoSurebetPass(t.db, env, f.feed)).toEqual([]);
    // Live (not dry run) auto-bet needs an agent that was online in the last two minutes.
    updateBotSettings(t.db, u.userId, { dryRun: false });
    t.db.prepare('DELETE FROM mb_sure_auto').run();
    expect(autoSurebetPass(t.db, env, f.feed)).toEqual([]);
  });
});

describe('surebets on Telegram', () => {
  beforeEach(() => clearOddsCache());

  it('lists surebets with a button that bets the ones you can, and turns auto-bet on and off', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, 240);
    await ticks(f, 3);
    const u = await registerUser(t);
    const sent: { text: string; extra: any }[] = [];
    const api: TelegramApi = {
      sendMessage: async (_c, text, extra) => { sent.push({ text, extra }); return {}; },
      editMessageReplyMarkup: async () => ({}), answerCallbackQuery: async () => ({}),
    };
    const bot = new BotTelegram(t.db, api, botEnv({}), 'https://example.test');
    bot.followBatches();
    await bot.onMessage({ chat: { id: 9 }, text: `/link ${createLinkCode(t.db, u.userId)}` });
    await bot.onMessage({ chat: { id: 9 }, text: '/surebets' });
    expect(sent.at(-1)!.text).toMatch(/^1 surebets \(0 you can bet\) · 4 bookmakers/);
    expect(sent.at(-1)!.extra).toBeUndefined();
    for (const b of ['betika', '1xbet', 'newbook']) await bot.onCallback({ id: 'q', data: `book:${b}`, message: { chat: { id: 9 }, message_id: 1 } });
    await bot.onMessage({ chat: { id: 9 }, text: '/surebets' });
    expect(sent.at(-1)!.text).toMatch(/✅ 5\.\d+% Home f1 v Away f1/);
    expect(sent.at(-1)!.text).not.toMatch(/after tax/); // no tax unless the user sets a rate
    await bot.onCallback({ id: 'q', data: sent.at(-1)!.extra.reply_markup.inline_keyboard[0][0].callback_data, message: { chat: { id: 9 }, message_id: 2 } });
    expect(sent.at(-1)!.text).toMatch(/^🧪 DRY RUN batch #\d+: 3 of 3 bets/);
    await bot.onMessage({ chat: { id: 9 }, text: '/autobet on' });
    expect(sent.at(-1)!.text).toMatch(/^Auto-bet ON/);
    await bot.onMessage({ chat: { id: 9 }, text: '/autobet off' });
    expect(sent.at(-1)!.text).toBe('Auto-bet OFF.');
  });
});

describe('The Odds API', () => {
  beforeEach(() => clearOddsCache());

  it('converts match result, handicap and totals per bookmaker, and leaves exchanges out', () => {
    const books = toaToCanonical([{ id: 'e1', sport_title: 'EPL', commence_time: '2027-01-01T15:00:00Z', home_team: 'Home f1', away_team: 'Away f1',
      bookmakers: [toaBook('williamhill', 'William Hill', 2, 3.4, 3.6), toaBook('betfair_ex_uk', 'Betfair', 2, 3, 4),
        { key: 'bad', title: 'Bad', markets: [{ key: 'spreads', outcomes: [{ name: 'Home f1', price: 1.9, point: -0.5 }, { name: 'Away f1', price: 1.9, point: 0.25 }] }] }] }]);
    expect([...books.keys()]).toEqual(['williamhill']);
    expect(books.get('williamhill')!.fixtures[0]!.markets).toEqual([
      { type: '1x2', outcomes: [{ key: '1', odds: 2 }, { key: 'x', odds: 3.4 }, { key: '2', odds: 3.6 }] },
      { type: 'ah', line: -0.5, outcomes: [{ key: 'home', odds: 1.95 }, { key: 'away', odds: 1.9 }] },
      { type: 'totals', line: 2.5, outcomes: [{ key: 'over', odds: 1.8 }, { key: 'under', odds: 2 }] },
    ]);
  });

  it('feeds surebets on its own, keeps international brands apart from Kenyan sites, and spreads its credits', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, null, { toa: true });
    await ticks(f, 2, 60_000);
    expect(f.toaCalls).toEqual(['/sports', '/sports/soccer_epl/odds']); // outright and other sports left out
    const st = f.feed.status();
    expect(st.theOddsApi).toMatchObject({ enabled: true, leagues: 1, leaguesRead: 1, creditsPerCall: 6, remaining: 20000 });
    const d = new Date();
    const minutes = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - Date.now()) / 60e3;
    expect(st.theOddsApi.creditsPerMinute).toBeCloseTo((20000 * 0.9) / minutes, 0);
    const [fx] = f.feed.view().fixtures;
    // Pinnacle and 1xBet are the same bookmakers as the site's; this Betway isn't Betway Kenya.
    expect(Object.keys(fx!.books).sort()).toEqual(['1xbet', 'betway-intl', 'pinnacle', 'williamhill']);
    expect(one(t.db, "SELECT name, tier FROM mb_books WHERE id = 'betway-intl'")).toMatchObject({ name: 'Betway', tier: 4 });
    const [sb] = [...f.feed.view().sure.values()].flat();
    expect(sb!.legs.map((l) => `${l.outcome}@${l.bookId}`)).toEqual(['1@betway-intl', 'x@williamhill', '2@betway-intl']);
  });

  it('joins the same match from OddsPapi and The Odds API', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, 240, { op: true, toa: true });
    await ticks(f, 4);
    const fx = f.feed.view().fixtures.find((x) => x.home === 'Home f1')!;
    expect(Object.keys(fx.books).sort()).toEqual(['1xbet', 'betika', 'betway-intl', 'newbook', 'pinnacle', 'williamhill']);
    expect(fx.ids.sort()).toEqual(['oddspapi:f1', 'toa:e1']);
    // OddsPapi read first, so its 1xBet and Pinnacle prices are kept; the best draw is now William Hill's 4.2.
    const sb = f.feed.view().sure.get(fx.key)!.find((x) => x.marketType === '1x2')!;
    expect(sb.legs.map((l) => `${l.outcome}@${l.bookId}@${l.odds}`)).toEqual(['1@betika@2.2', 'x@williamhill@4.2', '2@newbook@4.3']);
  });
});

describe('basketball on The Odds API', () => {
  beforeEach(() => clearOddsCache());

  it('reads basketball leagues as a two-way money line and finds surebets on them', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, null, { toa: true, sports: ['soccer_epl', 'basketball_*'] });
    // The credit budget allows the next league call a few minutes later.
    await ticks(f, 10, 60_000);
    // The championship-winner market is outrights only: left out.
    expect(f.toaCalls.slice(0, 3)).toEqual(['/sports', '/sports/soccer_epl/odds', '/sports/basketball_nba/odds']);
    const game = f.feed.view().fixtures.find((x) => x.home === 'Lakers')!;
    expect(Object.values(game.books).map((b) => Object.keys(b.markets))).toEqual([['ml|fulltime|0'], ['ml|fulltime|0']]);
    const sb = f.feed.view().sure.get(game.key)![0]!;
    expect(sb.legs.map((l) => `${l.outcome}@${l.bookId}@${l.odds}`)).toEqual(['1@williamhill@2.1', '2@skybet@2.05']);
    // A soccer match result with its draw missing is never taken for a money line.
    const half = toaToCanonical([{ id: 'x', commence_time: '2027-01-01T15:00:00Z', home_team: 'A', away_team: 'B',
      bookmakers: [{ key: 'k', title: 'K', markets: [{ key: 'h2h', outcomes: [{ name: 'A', price: 2 }, { name: 'B', price: 3 }, { name: 'Draw', price: 0 }] }] }] }]);
    expect(half.size).toBe(0);
  });

  it('gives users money-line surebets, also with settings saved before money lines existed', async () => {
    const t = await makeApp();
    const f = makeFeed(t.db, null, { toa: true, sports: ['basketball_*'] });
    await ticks(f, 2, 60_000);
    const u = await registerUser(t);
    t.db.prepare('INSERT INTO mb_settings (user_id, settings, updated_at) VALUES (?, ?, ?)').run(u.userId,
      JSON.stringify({ surebets: { marketTypes: ['1x2', 'totals', 'ah', 'btts', 'dnb'] } }), Date.now());
    const r = await t.app.inject({ method: 'GET', url: '/api/v1/bot/surebets', headers: { authorization: `Bearer ${u.token}` } });
    expect(r.json().surebets.map((x: { marketType: string; home: string }) => `${x.marketType} ${x.home}`)).toEqual(['ml Lakers']);
  });
});
