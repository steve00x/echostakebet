// Kenya readers: run by the agent on a computer in Kenya (fake sites here; nothing leaves this machine).
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { all, run } from '../src/db.ts';
import { betikaToCanonical, kickoff, namedMarket, sportpesaToCanonical } from '../src/services/multibook/readers.ts';
import { liveFeedFor } from '../src/services/multibook/livefeed.ts';
import { Agent } from '../../agent/src/agent.ts';
import { readerTest, startReaders } from '../../agent/src/readers.ts';
import { makeApp, registerUser } from './helpers.ts';

const day = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
const betikaMatch = (id: string, home: string, away: string, h = '2.30', d = '3.40', a = '3.10') => ({
  match_id: id, parent_match_id: `p${id}`, home_team: home, away_team: away, start_time: `${day} 17:00:00`,
  competition_name: 'Premier League', category: 'England', home_odd: h, neutral_odd: d, away_odd: a,
  odds: [
    { name: 'Total', sub_type_id: '18', odds: [{ odd_key: 'over 2.5', odd_value: '1.85', special_bet_value: 'total=2.5' }, { odd_key: 'under 2.5', odd_value: '1.95', special_bet_value: 'total=2.5' }] },
    { name: 'Both Teams To Score (GG/NG)', sub_type_id: '29', odds: [{ odd_key: 'yes', odd_value: '1.70' }, { odd_key: 'no', odd_value: '2.05' }] },
    { name: '1st Half - 1X2', sub_type_id: '60', odds: [{ odd_key: '1', odd_value: '3' }, { odd_key: 'X', odd_value: '2' }, { odd_key: '2', odd_value: '4' }] },
  ],
});

describe('Kenya reader formats', () => {
  it('reads Kenyan local kick-off times and epoch times', () => {
    expect(kickoff('2027-01-02 17:00:00')).toBe('2027-01-02T14:00:00.000Z');
    expect(kickoff('2027-01-02T17:00:00Z')).toBe('2027-01-02T17:00:00.000Z');
    expect(kickoff(1798288200)).toBe(new Date(1798288200000).toISOString());
    expect(kickoff('soon')).toBeNull();
  });

  it('reads markets by name and ignores half-time and other markets', () => {
    expect(namedMarket('3 Way', [{ key: '1', odds: 2 }, { key: 'X', odds: 3.4 }, { key: '2', odds: 3.9 }])[0]!.type).toBe('1x2');
    expect(namedMarket('Over/Under', [{ key: 'Over', odds: 1.9 }, { key: 'Under', odds: 1.9 }], 2.5)).toEqual([{ type: 'totals', line: 2.5, outcomes: [{ key: 'over', odds: 1.9 }, { key: 'under', odds: 1.9 }] }]);
    expect(namedMarket('1st Half - 1X2', [{ key: '1', odds: 3 }, { key: 'X', odds: 2 }, { key: '2', odds: 4 }])).toEqual([]);
    expect(namedMarket('Double Chance', [{ key: '1X', odds: 1.3 }, { key: '12', odds: 1.3 }])).toEqual([]);
  });

  it('turns Betika and SportPesa lists into the bot format', () => {
    const [b] = betikaToCanonical([betikaMatch('1', 'Arsenal', 'Chelsea')]);
    expect(b).toMatchObject({ fixtureId: 'p1', league: 'England Premier League', home: 'Arsenal', startTime: `${day}T14:00:00.000Z` });
    expect(b!.markets.map((m) => `${m.type}${m.line ?? ''}`)).toEqual(['1x2', 'totals2.5', 'btts']);
    const [s] = sportpesaToCanonical([{ id: 9, dateTimestamp: Date.parse(`${day}T14:00:00Z`), competitors: [{ name: 'Arsenal' }, { name: 'Chelsea' }],
      competition: { name: 'Premier League' }, country: { name: 'England' },
      markets: [{ name: '3 Way', selections: [{ shortName: '1', odds: '2.25' }, { shortName: 'X', odds: '3.50' }, { shortName: '2', odds: '3.20' }] },
        { name: 'Total Goals Over/Under', specValue: '2.5', selections: [{ name: 'Over', odds: '1.80' }, { name: 'Under', odds: '2.00' }] },
        { name: 'Draw No Bet', selections: [{ shortName: '1', odds: '1.62' }, { shortName: '2', odds: '2.30' }] }] }]);
    expect(s).toMatchObject({ fixtureId: '9', league: 'England Premier League', away: 'Chelsea' });
    expect(s!.markets.map((m) => `${m.type}${m.line ?? ''}`)).toEqual(['1x2', 'totals2.5', 'dnb']);
  });
});

describe('Kenya readers in the agent', () => {
  async function agentFor(t: Awaited<ReturnType<typeof makeApp>>, phone: string, admin: boolean) {
    const u = await registerUser(t, phone);
    if (admin) run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", u.userId);
    const { token } = (await t.app.inject({ method: 'POST', url: '/api/v1/bot/agents', headers: { authorization: `Bearer ${u.token}` }, payload: { name: 'pc' } })).json();
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return { u, agent: new Agent({ url: 'http://site.test', token, adapters: [], maxStakeKes: 500, fetchImpl, log: () => {} }) };
  }
  // A fake Betika: two pages, then an empty one.
  const betikaSite = (calls: string[]) => (async (url: string | URL) => {
    const page = Number(new URL(String(url)).searchParams.get('page'));
    calls.push(`betika p${page}`);
    const data = page === 1 ? [betikaMatch('1', 'Gor Mahia', 'AFC Leopards', '2.6', '3.2', '3.0')] : page === 2 ? [betikaMatch('2', 'Tusker', 'Bandari')] : [];
    return new Response(JSON.stringify({ meta: { total: 2 }, data }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  it("shares an admin's rounds with every user, and keeps anyone else's to themselves", async () => {
    const t = await makeApp();
    const admin = await agentFor(t, '0711000001', true);
    const calls: string[] = [];
    const logs: string[] = [];
    const r = startReaders({ sites: ['betika'], everyMs: 60_000, gapMs: 6000, rounds: 1, fetchImpl: betikaSite(calls), sleep: async () => {}, log: (s) => logs.push(s),
      send: (b, s, f, at) => admin.agent.sendRound(b, s, f, at) });
    await r.done;
    expect(calls).toEqual(['betika p1', 'betika p2']);
    expect(logs[0]).toMatch(/betika: 2 matches in 2 pages, shared with every user/);
    const view = liveFeedFor(t.db).view();
    expect(view.fixtures.filter((f) => f.books.betika).map((f) => f.home).sort()).toEqual(['Gor Mahia', 'Tusker']);
    expect(liveFeedFor(t.db).status().readers.find((x) => x.bookId === 'betika')).toMatchObject({ site: 'betika (admin agent)', matches: 2 });
    // Any other user now has Betika prices without an agent of their own.
    const other = await registerUser(t, '0711000002');
    const books = (await t.app.inject({ method: 'GET', url: '/api/v1/bot', headers: { authorization: `Bearer ${other.token}` } })).json().books;
    expect(books.find((b: { id: string }) => b.id === 'betika').canOdds).toBe(true);

    // A normal user's agent: the round goes only to that user's own odds, never into the shared feed.
    const user = await agentFor(t, '0711000003', false);
    const sent = await user.agent.sendRound('sportpesa', 'sportpesa', [{ home: 'Fake FC', away: 'Made Up', startTime: new Date(Date.now() + 864e5).toISOString(),
      markets: [{ type: '1x2', outcomes: [{ key: '1', odds: 50 }, { key: 'x', odds: 50 }, { key: '2', odds: 50 }] }] }], Date.now());
    expect(sent).toMatchObject({ shared: false, matches: 1 });
    expect(liveFeedFor(t.db).view(Date.now() + 2000).fixtures.some((f) => f.home === 'Fake FC')).toBe(false);
    expect(all(t.db, 'SELECT book_id FROM mb_agent_odds WHERE user_id = ?', user.u.userId).map((x) => x.book_id)).toEqual(['sportpesa']);
  });

  it('reader:test says which sites work from this computer and saves what they answered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      expect(String((init?.headers as Record<string, string>)['user-agent'])).toMatch(/^EchoStakeOddsReader/);
      const host = new URL(String(url)).hostname;
      if (host === 'api.betika.com') return betikaSite([])(url);
      if (host.includes('sportpesa')) return new Response('<html><title>Attention Required! | Cloudflare</title></html>', { status: 403, headers: { 'content-type': 'text/html' } });
      if (host.includes('mozzart')) return new Response(`<html>${'odds '.repeat(500)}</html>`, { headers: { 'content-type': 'text/html' } });
      return new Response('', { headers: { 'content-type': 'text/html' } });
    }) as typeof fetch;
    const lines = await readerTest(dir, ['betika', 'sportpesa', 'mozzart', 'odibets'], fetchImpl);
    expect(lines[0]).toMatch(/^✅ betika: 1 matches on page 1 \(1x2, totals, btts\), 2 in all/);
    expect(lines[1]).toMatch(/^⛔ sportpesa: HTTP 403/);
    expect(lines[2]).toMatch(/^○  mozzart: the site answers from here/);
    expect(lines[3]).toMatch(/^⛔ odibets: an empty page/);
    expect(readFileSync(join(dir, 'betika.txt'), 'utf8')).toMatch(/^200 application\/json\nhttps:\/\/api\.betika\.com/);
  });
});
