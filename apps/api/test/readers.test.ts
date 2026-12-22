// Readers: the live feed reading a bookmaker's public odds list itself (fake sites, nothing leaves this machine).
import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import type { CanonicalFixture } from '../src/services/multibook/normalize.ts';
import { liveFeedFor } from '../src/services/multibook/livefeed.ts';
import { READERS, ReaderBlocked, sportybetToCanonical, type Reader } from '../src/services/multibook/readers.ts';
import { ensureRoster } from '../src/services/multibook/roster.ts';
import { makeApp } from './helpers.ts';

const START = Date.now() + 6 * 3600e3;
const spEvent = (id: string, home: string, away: string) => ({
  eventId: id, estimateStartTime: START, homeTeamName: home, awayTeamName: away,
  sport: { category: { name: 'England', tournament: { name: 'Premier League' } } },
  markets: [
    { id: '1', outcomes: [{ id: '1', desc: 'Home', odds: '2.30', isActive: 1 }, { id: '2', desc: 'Draw', odds: '3.50', isActive: 1 }, { id: '3', desc: 'Away', odds: '3.10', isActive: 1 }] },
    { id: '18', specifier: 'total=2.5', outcomes: [{ id: '12', desc: 'Over 2.5', odds: '1.84', isActive: 1 }, { id: '13', desc: 'Under 2.5', odds: '1.94', isActive: 0 }] },
    { id: '16', specifier: 'hcp=-0.5', outcomes: [{ id: '1714', desc: 'Home (-0.5)', odds: '2.20', isActive: 1 }, { id: '1715', desc: 'Away (+0.5)', odds: '1.62', isActive: 1 }] },
    { id: '29', outcomes: [{ id: '74', desc: 'Yes', odds: '1.73', isActive: 1 }, { id: '76', desc: 'No', odds: '2.10', isActive: 1 }] },
    { id: '11', outcomes: [{ id: '4', desc: 'Home', odds: '1.67', isActive: 1 }, { id: '5', desc: 'Away', odds: '2.20', isActive: 1 }] },
    { id: '999', outcomes: [{ id: '1', desc: 'Something', odds: '1.5' }, { id: '2', desc: 'Else', odds: '2.5' }] },
  ],
});

describe('SportyBet reader', () => {
  it('turns its match list into the bot format', () => {
    const [f] = sportybetToCanonical([spEvent('sr:match:1', 'Aston Villa', 'Leeds United') as never]);
    expect(f).toMatchObject({ fixtureId: 'sr:match:1', league: 'England Premier League', home: 'Aston Villa', away: 'Leeds United', startTime: new Date(START).toISOString() });
    expect(f!.markets).toEqual([
      { type: '1x2', outcomes: [{ key: '1', odds: 2.3, active: true }, { key: 'x', odds: 3.5, active: true }, { key: '2', odds: 3.1, active: true }] },
      { type: 'totals', line: 2.5, outcomes: [{ key: 'over', odds: 1.84, active: true }, { key: 'under', odds: 1.94, active: false }] },
      { type: 'ah', line: -0.5, outcomes: [{ key: 'home', odds: 2.2, active: true }, { key: 'away', odds: 1.62, active: true }] },
      { type: 'btts', outcomes: [{ key: 'yes', odds: 1.73, active: true }, { key: 'no', odds: 2.1, active: true }] },
      { type: 'dnb', outcomes: [{ key: '1', odds: 1.67, active: true }, { key: '2', odds: 2.2, active: true }] },
    ]);
  });

  it('names itself honestly, and stops on a rate limit or a web page instead of odds', async () => {
    const seen: string[] = [];
    const answer = (body: string, type: string) => (async (_u: URL | string, init?: RequestInit) => {
      seen.push(String((init?.headers as Record<string, string>)['user-agent']));
      return new Response(body, { headers: { 'content-type': type } });
    }) as typeof fetch;
    const ok = await READERS.sportybet!.page(answer(JSON.stringify({ bizCode: 10000, data: { totalNum: 1, tournaments: [{ events: [spEvent('sr:match:1', 'A', 'B')] }] } }), 'application/json'), 1);
    expect([ok.count, ok.total, ok.fixtures.length]).toEqual([1, 1, 1]);
    expect(seen[0]).toMatch(/^EchoStakeOddsReader\//);
    await expect(READERS.sportybet!.page(answer(JSON.stringify({ bizCode: 19411, message: 'Rate limit exceeded' }), 'application/json'), 1)).rejects.toBeInstanceOf(ReaderBlocked);
    await expect(READERS.sportybet!.page(answer('<html>Just a moment...</html>', 'text/html'), 1)).rejects.toBeInstanceOf(ReaderBlocked);
  });
});

describe('readers in the live feed', () => {
  const x12 = (h: number, d: number, a: number) => [{ type: '1x2', outcomes: [{ key: '1', odds: h }, { key: 'x', odds: d }, { key: '2', odds: a }] }];
  const match = (id: string, markets: CanonicalFixture['markets'], home = 'Gor Mahia', away = 'AFC Leopards'): CanonicalFixture =>
    ({ fixtureId: id, home, away, startTime: new Date(START).toISOString(), markets });

  function setup(db: Parameters<typeof liveFeedFor>[0], readers: Record<string, Reader>) {
    let clock = Date.now();
    ensureRoster(db);
    run(db, 'UPDATE mb_books SET sources = ? WHERE id = ?', JSON.stringify([{ type: 'reader', site: 'a' }]), 'sportybet');
    run(db, 'UPDATE mb_books SET sources = ? WHERE id = ?', JSON.stringify([{ type: 'reader', site: 'b' }]), 'kwikbet');
    const feed = liveFeedFor(db, { apiKey: null, requestsPerMinute: 0, hours: 48, maxFixtures: 100, tournamentIds: [], urlEveryMs: 1e9,
      readerEveryMs: 60_000, readerGapMs: 6000, readers, now: () => clock });
    return { feed, at: () => clock, advance: (ms: number) => { clock += ms; } };
  }

  it('reads page by page with a pause, joins the sites, finds surebets and drops matches a site no longer lists', async () => {
    const t = await makeApp();
    const calls: string[] = [];
    let round = 0;
    const a: Reader = { label: 'A', maxPages: 5, async page(_f, n) {
      calls.push(`a${n}`);
      if (n === 1) round += 1;
      const pages = [[match('m1', x12(2.3, 3.4, 3.1))], round === 1 ? [match('m2', x12(1.5, 4, 6), 'Tusker', 'Bandari')] : []];
      return { fixtures: pages[n - 1] ?? [], count: (pages[n - 1] ?? []).length, total: null };
    } };
    const b: Reader = { label: 'B', maxPages: 5, async page(_f, n) {
      calls.push(`b${n}`);
      return { fixtures: n === 1 ? [match('k1', x12(1.9, 4.1, 4.2), 'Gor Mahia FC', 'AFC Leopards SC')] : [], count: n === 1 ? 1 : 0, total: 1 };
    } };
    const f = setup(t.db, { a, b });
    for (let s = 0; s <= 12; s++) { await f.feed.tick(); f.advance(1000); }
    // a: page 1, page 2 six seconds later, then an empty page 3 ends its round. b: one page holds its whole list.
    expect(calls).toEqual(['a1', 'b1', 'a2', 'a3']);
    const v = f.feed.view(f.at());
    const gor = v.fixtures.find((x) => x.home.startsWith('Gor'))!;
    expect(Object.keys(gor.books).sort()).toEqual(['kwikbet', 'sportybet']);
    expect(v.sure.get(gor.key)![0]!.legs.map((l) => `${l.outcome}@${l.bookId}`)).toEqual(['1@sportybet', 'x@kwikbet', '2@kwikbet']);
    expect(v.fixtures.some((x) => x.home === 'Tusker')).toBe(true);
    const st = f.feed.status().readers.find((r) => r.site === 'a')!;
    expect(st).toMatchObject({ bookId: 'sportybet', matches: 2, roundS: 12, error: null });
    // The next round starts a minute after the last one did; Tusker is gone from the list by then.
    for (let s = 0; s < 70; s++) { await f.feed.tick(); f.advance(1000); }
    expect(calls.slice(4, 6)).toEqual(['a1', 'b1']);
    expect(f.feed.view(f.at()).fixtures.some((x) => x.home === 'Tusker')).toBe(false);
  });

  it('leaves a site alone for as long as it asks after a rate limit or bot check', async () => {
    const t = await makeApp();
    let n = 0;
    const a: Reader = { label: 'A', maxPages: 5, async page() { n += 1; throw new ReaderBlocked('rate-limited', 5 * 60_000); } };
    const f = setup(t.db, { a, b: { label: 'B', maxPages: 1, async page() { return { fixtures: [], count: 0, total: 0 }; } } });
    for (let s = 0; s < 290; s += 10) { await f.feed.tick(); f.advance(10_000); }
    expect(n).toBe(1);
    expect(f.feed.status().readers.find((r) => r.site === 'a')).toMatchObject({ error: 'rate-limited' });
    for (let s = 0; s < 3; s++) { await f.feed.tick(); f.advance(10_000); }
    expect(n).toBe(2);
  });

  it('gives SportyBet its readers on sites set up before them, unless an admin changed its sources', async () => {
    const t = await makeApp();
    ensureRoster(t.db);
    const src = () => JSON.parse(String(one(t.db, 'SELECT sources FROM mb_books WHERE id = ?', 'sportybet')!.sources));
    const now = [{ type: 'reader', site: 'sportybet' }, { type: 'reader', site: 'sportybet-basketball' }, { type: 'reader', site: 'sportybet-tennis' }, { type: 'agent' }];
    expect(src()).toEqual(now);
    // Before readers, before basketball and before tennis.
    for (const old of [[{ type: 'agent' }], [{ type: 'reader', site: 'sportybet' }, { type: 'agent' }], now.filter((x) => x.site !== 'sportybet-tennis')]) {
      run(t.db, 'UPDATE mb_books SET sources = ? WHERE id = ?', JSON.stringify(old), 'sportybet');
      ensureRoster(t.db);
      expect(src()).toEqual(now);
    }
    run(t.db, 'UPDATE mb_books SET sources = ? WHERE id = ?', JSON.stringify([{ type: 'feed', url: 'https://x.test/o.json' }]), 'sportybet');
    ensureRoster(t.db);
    expect(src()).toEqual([{ type: 'feed', url: 'https://x.test/o.json' }]);
  });
});
