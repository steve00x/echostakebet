// Readers: the live feed reads a bookmaker's public odds list itself, the same list its website loads for any
// visitor, with no login and no browser. A bookmaker source `reader:<site>` turns one on.
//
// Rules every reader keeps:
//  - It says what it is (READER_USER_AGENT); it never pretends to be a browser.
//  - It reads one page at a time with a pause between pages, and a full round at most once a minute.
//  - If the site rate-limits it, answers with a web page instead of data (a bot check, a CAPTCHA), or refuses,
//    it stops and backs off (ReaderBlocked). It never tries to get past such a check: that bookmaker then
//    stays with users' agents.
import type { CanonicalFixture } from './normalize.ts';

export const READER_USER_AGENT = 'EchoStakeOddsReader/1.0 (odds comparison; reads public prices once a minute)';

/** The site refused, rate-limited or answered with a bot check: wait `retryMs` before reading it again. */
export class ReaderBlocked extends Error {
  retryMs: number;
  constructor(message: string, retryMs: number) {
    super(message);
    this.retryMs = retryMs;
  }
}

export interface ReaderPage {
  fixtures: CanonicalFixture[];
  /** Matches on this page as the site listed them (some may have no usable market). 0 ends the round. */
  count: number;
  /** Matches the site says it has in all, if known. */
  total: number | null;
}
export interface Reader {
  /** Shown in the admin page. */
  label: string;
  /** Reads page `n` (1-based). */
  page(fetchImpl: typeof fetch, n: number): Promise<ReaderPage>;
  maxPages: number;
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const resp = await fetchImpl(url, {
    headers: { 'user-agent': READER_USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (resp.status === 429) throw new ReaderBlocked('rate-limited (HTTP 429)', 5 * 60_000);
  if (resp.status === 401 || resp.status === 403) throw new ReaderBlocked(`refused (HTTP ${resp.status}): a bot check or not reachable from this server's country`, 60 * 60_000);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  if (!/json/i.test(resp.headers.get('content-type') ?? '')) {
    throw new ReaderBlocked('answered with a web page instead of odds (a bot check?)', 60 * 60_000);
  }
  return resp.json();
}

const num = (s: unknown): number => (typeof s === 'number' ? s : Number.parseFloat(String(s)));
const okOdds = (x: number) => Number.isFinite(x) && x >= 1.01 && x <= 1000;

// ---- SportyBet ----------------------------------------------------------------------------------------
// GET /api/ke/factsCenter/pcUpcomingEvents?sportId=sr:sport:1&marketId=1,18,29,11,16&pageSize=100&pageNum=N
// → { bizCode: 10000, data: { totalNum, tournaments: [{ name, events: [{ eventId, estimateStartTime (ms),
//     homeTeamName, awayTeamName, sport: { category: { name, tournament: { name } } },
//     markets: [{ id, specifier?, outcomes: [{ id, desc, odds: "2.30", isActive }] }] }] }] } }
// bizCode 19411 = "Rate limit exceeded".
interface SpOutcome { id: string; desc?: string; odds: string; isActive?: number }
interface SpMarket { id: string; specifier?: string; outcomes?: SpOutcome[] }
interface SpEvent {
  eventId: string; estimateStartTime: number; homeTeamName: string; awayTeamName: string;
  sport?: { category?: { name?: string; tournament?: { name?: string } } }; markets?: SpMarket[];
}

export function sportybetToCanonical(events: SpEvent[]): CanonicalFixture[] {
  const out: CanonicalFixture[] = [];
  for (const e of events) {
    if (!e?.eventId || !e.homeTeamName || !e.awayTeamName || !Number.isFinite(e.estimateStartTime)) continue;
    const markets: CanonicalFixture['markets'] = [];
    for (const m of e.markets ?? []) {
      const oc = (m.outcomes ?? []).map((o) => ({ ...o, price: num(o.odds), on: o.isActive !== 0 }));
      if (oc.length < 2 || oc.some((o) => !okOdds(o.price))) continue;
      const by = (id: string) => oc.find((o) => o.id === id);
      const spec = (k: string) => {
        const v = (m.specifier ?? '').split('|').map((p) => p.split('=')).find(([key]) => key === k)?.[1];
        return v === undefined ? NaN : Number.parseFloat(v);
      };
      const two = (type: string, keys: [string, string], ids: [string, string], line?: number) => {
        const a = by(ids[0]); const b = by(ids[1]);
        if (a && b) markets.push({ type, ...(line === undefined ? {} : { line }), outcomes: [{ key: keys[0], odds: a.price, active: a.on }, { key: keys[1], odds: b.price, active: b.on }] });
      };
      if (m.id === '1') {
        const h = by('1'); const d = by('2'); const a = by('3');
        if (h && d && a) markets.push({ type: '1x2', outcomes: [{ key: '1', odds: h.price, active: h.on }, { key: 'x', odds: d.price, active: d.on }, { key: '2', odds: a.price, active: a.on }] });
      } else if (m.id === '18') {
        const line = spec('total');
        if (Number.isFinite(line)) two('totals', ['over', 'under'], ['12', '13'], line);
      } else if (m.id === '16') {
        // Asian handicap; hcp is the home side's handicap, as the bot's line is.
        const line = spec('hcp');
        const h = oc.find((o) => /^home/i.test(o.desc ?? '')); const a = oc.find((o) => /^away/i.test(o.desc ?? ''));
        if (Number.isFinite(line) && h && a) markets.push({ type: 'ah', line, outcomes: [{ key: 'home', odds: h.price, active: h.on }, { key: 'away', odds: a.price, active: a.on }] });
      } else if (m.id === '29') {
        const y = oc.find((o) => /^(yes|gg)$/i.test(o.desc ?? '')); const n = oc.find((o) => /^(no|ng)$/i.test(o.desc ?? ''));
        if (y && n) markets.push({ type: 'btts', outcomes: [{ key: 'yes', odds: y.price, active: y.on }, { key: 'no', odds: n.price, active: n.on }] });
      } else if (m.id === '11') {
        const h = oc.find((o) => /^home/i.test(o.desc ?? '')); const a = oc.find((o) => /^away/i.test(o.desc ?? ''));
        if (h && a) markets.push({ type: 'dnb', outcomes: [{ key: '1', odds: h.price, active: h.on }, { key: '2', odds: a.price, active: a.on }] });
      }
    }
    if (!markets.length) continue;
    const cat = e.sport?.category;
    out.push({
      fixtureId: e.eventId, league: [cat?.name, cat?.tournament?.name].filter(Boolean).join(' ').slice(0, 120),
      home: e.homeTeamName.slice(0, 100), away: e.awayTeamName.slice(0, 100), startTime: new Date(e.estimateStartTime).toISOString(), markets,
    });
  }
  return out;
}

const sportybet: Reader = {
  label: 'SportyBet (public odds list)',
  maxPages: 20,
  async page(fetchImpl, n) {
    const url = 'https://www.sportybet.com/api/ke/factsCenter/pcUpcomingEvents?sportId=sr%3Asport%3A1'
      + `&marketId=1%2C18%2C29%2C11%2C16&pageSize=100&pageNum=${n}&option=1`;
    const body = (await getJson(fetchImpl, url)) as { bizCode?: number; message?: string; data?: { totalNum?: number; tournaments?: { events?: SpEvent[] }[] } };
    if (body.bizCode === 19411) throw new ReaderBlocked('rate-limited by SportyBet', 5 * 60_000);
    if (body.bizCode !== 10000) throw new Error(`SportyBet answered ${body.bizCode}: ${String(body.message ?? '').slice(0, 80)}`);
    const events = (body.data?.tournaments ?? []).flatMap((t) => t.events ?? []);
    return { fixtures: sportybetToCanonical(events), count: events.length, total: body.data?.totalNum ?? null };
  },
};

export const READERS: Record<string, Reader> = { sportybet };
