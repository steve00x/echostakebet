import { describe, expect, it } from 'vitest';
import { all, one, openDb, run, type DB } from '../src/db.ts';
import { seed } from '../src/services/engine.ts';
import { Feed, FEED_LEAGUES, applyExtraOdds, applyOddsEvents, applyScores, consensus, ensureFeedCompetitions, extraConsensus, localTick } from '../src/services/feed.ts';
import { grade } from '../src/lib/model.ts';
import { OddsApiClient, type Fetcher, type OddsApiOddsEvent } from '../src/lib/oddsapi.ts';
import { placeBet } from '../src/services/bets.ts';
import { post, balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';

const HOUR = 3600_000;
const EPL = FEED_LEAGUES.find((l) => l.key === 'soccer_epl')!;
const NHL = FEED_LEAGUES.find((l) => l.key === 'icehockey_nhl')!;

function world() {
  const db = openDb(':memory:');
  seed(db, Date.now(), Math.random, 'oddsapi');
  const comps = ensureFeedCompetitions(db, [EPL, NHL]);
  return { db, epl: comps.get(EPL.key)!, nhl: comps.get(NHL.key)! };
}

const book = (key: string, h: number, d: number | null, a: number, line = 2.5, over = 1.9, under = 1.9, spread?: number) => ({
  key, title: key, last_update: new Date().toISOString(),
  markets: [
    { key: 'h2h', outcomes: [{ name: 'Home FC', price: h }, ...(d ? [{ name: 'Draw', price: d }] : []), { name: 'Away FC', price: a }] },
    { key: 'totals', outcomes: [{ name: 'Over', price: over, point: line }, { name: 'Under', price: under, point: line }] },
    ...(spread != null ? [{ key: 'spreads', outcomes: [{ name: 'Home FC', price: 1.95, point: spread }, { name: 'Away FC', price: 1.85, point: -spread }] }] : []),
  ],
});

const extraBook = (key: string, yes: number, no: number, lines: [number, number, number][]) => ({
  key, title: key, last_update: new Date().toISOString(),
  markets: [
    { key: 'btts', outcomes: [{ name: 'Yes', price: yes }, { name: 'No', price: no }] },
    { key: 'alternate_totals', outcomes: lines.flatMap(([point, o, u]) => [{ name: 'Over', price: o, point }, { name: 'Under', price: u, point }]) },
  ],
});

const event = (id: string, startsInMs: number, books: ReturnType<typeof book>[]): OddsApiOddsEvent => ({
  id, sport_key: 'soccer_epl', commence_time: new Date(Date.now() + startsInMs).toISOString(), home_team: 'Home FC', away_team: 'Away FC', bookmakers: books,
});

function user(db: DB, kes: number) {
  const { id } = run(db, "INSERT INTO users (phone, password_hash, verified, created_at) VALUES ('254700000001', 'x', 1, ?)", Date.now());
  post(db, id, kes * 100, 'deposit', 't', 'test');
  return id;
}

describe('consensus pricing', () => {
  it('removes bookmaker margin and averages across books', () => {
    const c = consensus(event('e1', HOUR, [book('a', 2.0, 3.5, 4.0), book('b', 2.1, 3.4, 3.8)]), true);
    const sum = c.h2h!['1']! + c.h2h!.X! + c.h2h!['2']!;
    expect(sum).toBeCloseTo(1, 9);
    expect(c.h2h!['1']!).toBeGreaterThan(c.h2h!['2']!);
    expect(c.books).toBe(2);
    expect(c.totals).toMatchObject({ line: 2.5 });
    expect(c.totals!.over + c.totals!.under).toBeCloseTo(1, 9);
  });

  it('uses the most quoted totals line', () => {
    const c = consensus(event('e1', HOUR, [book('a', 2, 3.5, 4, 2.5), book('b', 2, 3.5, 4, 3.5), book('c', 2, 3.5, 4, 2.5)]), true);
    expect(c.totals!.line).toBe(2.5);
  });
});

describe('settlement grading', () => {
  it('handles pushes and voids for every market', () => {
    expect(grade('DNB', '1', null, 1, 1)).toBe('void');
    expect(grade('DNB', '1', null, 2, 1)).toBe('won');
    expect(grade('AH', '1', -1, 2, 1)).toBe('void'); // home -1, wins by exactly 1
    expect(grade('AH', '1', -1.5, 2, 0)).toBe('won');
    expect(grade('AH', '2', 1.5, 0, 1)).toBe('lost'); // home +1.5 loses by 1: away side loses
    expect(grade('TOTAL', 'over', 220, 110, 110)).toBe('void');
    expect(grade('OUA', 'under', 1.5, 1, 0)).toBe('won');
    expect(grade('WIN', '1', null, 3, 3)).toBe('void');
    expect(grade('1X2', 'X', null, 0, 0)).toBe('won');
  });
});

describe('handicaps, draw no bet and extras', () => {
  it('prices handicaps from whole/half lines only and derives Draw No Bet exactly', () => {
    const quarter = consensus(event('q', HOUR, [book('a', 2, 3.5, 4, 2.5, 1.9, 1.9, -0.25)]), true);
    expect(quarter.spread).toBeNull();
    const c = consensus(event('e', HOUR, [book('a', 2, 3.5, 4, 2.5, 1.9, 1.9, -1), book('b', 2, 3.5, 4, 2.5, 1.9, 1.9, -1), book('c', 2, 3.5, 4, 2.5, 1.9, 1.9, -1.5)]), true);
    expect(c.spread!.line).toBe(-1);
    expect(c.spread!.home + c.spread!.away).toBeCloseTo(1, 9);

    const { db, epl } = world();
    applyOddsEvents(db, epl, [event('e1', 3 * HOUR, [book('a', 2.0, 3.5, 4.0, 2.5, 1.9, 1.9, -1)])], Date.now());
    const m = one(db, "SELECT id FROM matches WHERE external_id = 'e1'")!;
    const markets = all(db, 'SELECT code, name, line FROM markets WHERE match_id = ? ORDER BY sort', m.id);
    expect(markets.map((x) => x.code)).toEqual(['1X2', 'DC', 'DNB', 'OU', 'AH']);
    expect(markets.find((x) => x.code === 'AH')).toMatchObject({ name: 'Handicap Home FC -1', line: -1 });
    const dnb = all(db, "SELECT o.code, o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.code = 'DNB' AND o.match_id = ?", m.id);
    const one1x2 = one(db, "SELECT o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.code = '1X2' AND o.code = '1' AND o.match_id = ?", m.id)!;
    expect(dnb.find((o) => o.code === '1')!.odds).toBeLessThan(one1x2.odds); // home DNB is safer than home win
  });

  it('adds BTTS and alternative goal lines that league refreshes never suspend', () => {
    const { db, epl } = world();
    applyOddsEvents(db, epl, [event('e1', 3 * HOUR, [book('a', 2.0, 3.5, 4.0)])], Date.now());
    const m = one(db, "SELECT id FROM matches WHERE external_id = 'e1'")!;
    const ev = event('e1', 3 * HOUR, [
      extraBook('x', 1.8, 2.0, [[1.5, 1.3, 3.4], [2.5, 1.9, 1.9], [3.5, 3.0, 1.38], [2.25, 1.7, 2.1]]),
      extraBook('y', 1.85, 1.95, [[1.5, 1.28, 3.5], [3.5, 3.1, 1.36]]),
      extraBook('z', 1.8, 2.0, [[4.5, 6.0, 1.1]]), // single-book line: dropped
    ]);
    const e = extraConsensus(ev, 2.5);
    expect(e.btts!.yes + e.btts!.no).toBeCloseTo(1, 9);
    expect(e.lines.map((l) => l.line)).toEqual([1.5, 3.5]); // main 2.5, quarter 2.25 and thin 4.5 excluded
    applyExtraOdds(db, m.id, e, 0.06);
    applyOddsEvents(db, epl, [event('e1', 3 * HOUR, [book('a', 2.1, 3.4, 3.8)])], Date.now());
    const extra = all(db, "SELECT o.status FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.code IN ('BTTS','OUA') AND o.match_id = ?", m.id);
    expect(extra).toHaveLength(6);
    expect(extra.every((o) => o.status === 'active')).toBe(true);
  });
});

describe('fixtures & odds', () => {
  it('creates real fixtures with priced markets and real teams without squads', () => {
    const { db, epl } = world();
    applyOddsEvents(db, epl, [event('e1', 3 * HOUR, [book('a', 2.0, 3.5, 4.0)])], Date.now());
    const m = one(db, "SELECT * FROM matches WHERE external_id = 'e1'")!;
    expect(m).toMatchObject({ source: 'oddsapi', status: 'upcoming', home: 'Home FC' });
    expect(all(db, 'SELECT code FROM markets WHERE match_id = ? ORDER BY sort', m.id).map((x) => x.code)).toEqual(['1X2', 'DC', 'DNB', 'OU']);
    // Our price is below the fair price (margin applied).
    const home = one(db, "SELECT odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.code = '1X2' AND o.code = '1' AND o.match_id = ?", m.id)!;
    expect(home.odds).toBeLessThan(2.0);
    expect(Number(one(db, 'SELECT COUNT(*) AS n FROM players')!.n)).toBe(0);
    expect(JSON.parse(one(db, 'SELECT teams FROM competitions WHERE id = ?', epl.id)!.teams)).toEqual(['Home FC', 'Away FC']);
  });

  it('is idempotent and updates prices; a moved totals line suspends the old one', () => {
    const { db, epl } = world();
    applyOddsEvents(db, epl, [event('e1', 3 * HOUR, [book('a', 2.0, 3.5, 4.0)])], Date.now());
    const changes = applyOddsEvents(db, epl, [event('e1', 3 * HOUR, [book('a', 1.7, 3.8, 5.0, 3.5)])], Date.now());
    expect(Number(one(db, "SELECT COUNT(*) AS n FROM matches WHERE external_id = 'e1'")!.n)).toBe(1);
    expect(changes.length).toBeGreaterThan(0);
    const ou = all(db, "SELECT mk.line, o.status FROM markets mk JOIN outcomes o ON o.market_id = mk.id WHERE mk.code = 'OU'");
    expect(ou.filter((r) => r.line === 2.5).every((r) => r.status === 'suspended')).toBe(true);
    expect(ou.filter((r) => r.line === 3.5).every((r) => r.status === 'active')).toBe(true);
  });

  it('suspends in-play markets at kick-off and settles bets from final scores', () => {
    const { db, epl } = world();
    const start = Date.now() + 10 * 60_000;
    applyOddsEvents(db, epl, [event('e1', 10 * 60_000, [book('a', 2.0, 3.5, 4.0)])], Date.now());
    const m = one(db, "SELECT * FROM matches WHERE external_id = 'e1'")!;
    const home = one(db, "SELECT o.* FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.code = '1X2' AND o.code = '1' AND o.match_id = ?", m.id)!;
    const uid = user(db, 100);
    placeBet(db, uid, { selections: [{ outcomeId: home.id, odds: home.odds }], stake: 100, acceptOddsChanges: false, idempotencyKey: 'feed-bet-001' });

    localTick(db, start + 60_000);
    expect(one(db, 'SELECT status FROM matches WHERE id = ?', m.id)!.status).toBe('live');
    expect(one(db, 'SELECT status FROM outcomes WHERE id = ?', home.id)!.status).toBe('suspended');

    applyScores(db, [{ id: 'e1', sport_key: 'soccer_epl', commence_time: '', home_team: 'Home FC', away_team: 'Away FC', completed: true, last_update: null, scores: [{ name: 'Home FC', score: '2' }, { name: 'Away FC', score: '1' }] }], start + 2 * HOUR);
    expect(one(db, 'SELECT status, home_score, away_score FROM matches WHERE id = ?', m.id)).toMatchObject({ status: 'finished', home_score: 2, away_score: 1 });
    expect(one(db, 'SELECT status FROM bets WHERE user_id = ?', uid)!.status).toBe('won');
    expect(balance(db, uid)).toBeGreaterThan(10_000);
  });

  it('voids a two-way winner market on a level final score and voids stale fixtures', () => {
    const { db, nhl } = world();
    applyOddsEvents(db, nhl, [{ ...event('h1', 5 * 60_000, [book('a', 1.8, null, 2.1, 5.5)]), sport_key: 'icehockey_nhl' }], Date.now());
    const m = one(db, "SELECT * FROM matches WHERE external_id = 'h1'")!;
    expect(all(db, 'SELECT code FROM markets WHERE match_id = ? ORDER BY sort', m.id).map((x) => x.code)).toEqual(['WIN', 'TOTAL']);
    applyScores(db, [{ id: 'h1', sport_key: 'icehockey_nhl', commence_time: '', home_team: 'Home FC', away_team: 'Away FC', completed: true, last_update: null, scores: [{ name: 'Home FC', score: '3' }, { name: 'Away FC', score: '3' }] }], Date.now());
    const win = all(db, "SELECT o.status FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.code = 'WIN' AND o.match_id = ?", m.id);
    expect(win.every((o) => o.status === 'void')).toBe(true);

    applyOddsEvents(db, nhl, [{ ...event('h2', 60_000, [book('a', 1.8, null, 2.1, 5.5)]), sport_key: 'icehockey_nhl' }], Date.now());
    localTick(db, Date.now() + 20 * HOUR);
    expect(one(db, "SELECT status, voided FROM matches WHERE external_id = 'h2'")).toMatchObject({ status: 'finished', voided: 1 });
  });
});

describe('feed scheduler', () => {
  function fakeClient(log: string[], remaining = { n: 5000 }) {
    const fetcher: Fetcher = async (url) => {
      const u = new URL(url);
      expect(u.searchParams.get('apiKey')).toBe('test-key');
      const path = u.pathname;
      let cost = 0;
      let body: unknown = [];
      if (path.endsWith('/events')) body = [event('s1', 5 * HOUR, [])];
      else if (path.includes('/events/') && path.endsWith('/odds')) {
        cost = 2;
        body = event('s1', 5 * HOUR, [extraBook('x', 1.8, 2.0, [[1.5, 1.3, 3.4]]), extraBook('y', 1.85, 1.95, [[1.5, 1.28, 3.5]])]);
      } else if (path.endsWith('/odds')) {
        cost = 3;
        body = [event('s1', 5 * HOUR, [book('a', 2, 3.4, 3.9)])];
      } else if (path.endsWith('/scores')) {
        cost = 2;
        body = [];
      }
      remaining.n -= cost;
      log.push(path.split('/').slice(-2).join('/'));
      return { status: 200, headers: { get: (h: string) => (h === 'x-requests-remaining' ? String(remaining.n) : h === 'x-requests-last' ? String(cost) : '0') }, json: async () => body };
    };
    return new OddsApiClient({ key: 'test-key', baseUrl: 'https://example.test/v4', fetcher });
  }

  it('syncs fixtures and odds, tracks spend and respects the daily budget', async () => {
    const { db } = world();
    const log: string[] = [];
    const feed = new Feed(db, fakeClient(log), [EPL]);
    feed.init();
    const now = Date.now();
    await feed.tick(now);
    // League odds, then per-match extras for the featured league (s1/odds).
    expect(log).toEqual(['soccer_epl/events', 'soccer_epl/odds', 's1/odds']);
    expect(feed.spentToday(now)).toBe(5);
    expect(feed.extraSpentToday(now)).toBe(2);
    expect(Number(one(db, "SELECT COUNT(*) AS n FROM markets WHERE code IN ('BTTS','OUA')")!.n)).toBe(2);

    // Not due again for a while: no further calls (extras are not refetched until inside 3h).
    await feed.tick(now + 60_000);
    expect(log).toHaveLength(3);

    // Budget exhausted: odds are skipped even when due.
    updateSettings(db, { feedDailyBudget: 5 });
    await feed.tick(now + 2 * HOUR);
    expect(log.filter((l) => l === 'soccer_epl/odds')).toHaveLength(1);
    expect(feed.status(now + 2 * HOUR).leagues[0]!.error).toMatch(/budget/i);
  });

  it('caps per-match extras at their share of the daily budget', async () => {
    const { db } = world();
    updateSettings(db, { feedDailyBudget: 4 }); // extras may use 40% = 1.6 credits: none fit
    const log: string[] = [];
    const feed = new Feed(db, fakeClient(log), [EPL]);
    feed.init();
    await feed.tick(Date.now());
    expect(log).toEqual(['soccer_epl/events', 'soccer_epl/odds']);
  });

  it('prioritises score checks for live matches', async () => {
    const { db } = world();
    const log: string[] = [];
    const feed = new Feed(db, fakeClient(log), [EPL]);
    feed.init();
    const now = Date.now();
    await feed.tick(now);
    const kickoff = one(db, "SELECT start_time FROM matches WHERE external_id = 's1'")!.start_time as number;
    log.length = 0;
    await feed.tick(kickoff + 30 * 60_000);
    expect(log[0]).toBe('soccer_epl/scores');
  });
});
