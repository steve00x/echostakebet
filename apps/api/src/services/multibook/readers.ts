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
  /** For readers that read one JSON address per page: that address, and how its answer is read. */
  url?(n: number): string;
  parse?(body: unknown): ReaderPage;
  /** false: written from the site's known format but not yet checked against it (sites that only answer
   *  from Kenya). `npm run reader:test` in the agent checks them. */
  verified?: boolean;
  /** Where it is meant to run: 'server' (the site answers from anywhere, the default) or 'agent' (only from
   *  Kenya: a user's agent runs it, or the server does if it is in Kenya and an admin adds reader:<site>). */
  runs?: 'server' | 'agent';
}

function jsonReader(def: Omit<Reader, 'page'> & { url(n: number): string; parse(body: unknown): ReaderPage }): Reader {
  return { ...def, page: async (fetchImpl, n) => def.parse(await getJson(fetchImpl, def.url(n))) };
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const resp = await fetchImpl(url, {
    headers: { 'user-agent': READER_USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (resp.status === 429) throw new ReaderBlocked('rate-limited (HTTP 429)', 5 * 60_000);
  if (resp.status === 401 || resp.status === 403) throw new ReaderBlocked(`refused (HTTP ${resp.status}): a bot check, or not reachable from this country`, 60 * 60_000);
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

// Basketball (sr:sport:2), checked from here (Dec 2026): 219 winner incl. overtime (outcomes 4 home, 5 away),
// 223 handicap incl. overtime (hcp = the home side's line, outcomes "Home (+2.5)" / "Away (-2.5)"),
// 225 over/under incl. overtime, and 1 (1X2) and 18 (over/under), which are regular time only.
// Tennis (sr:sport:5): Sportradar's market numbers, which SportyBet uses for football and basketball too:
// 186 winner (outcomes 4 home, 5 away), 187 game handicap and 188 set handicap (hcp = the home player's line,
// outcomes "Home (+2.5)" / "Away (-2.5)"), 189 total games (12 over, 13 under). Checked from here (Dec 2026):
// 92 matches, ITF to United Cup; team events (country v country) are listed beside their singles.
export function sportybetToCanonical(events: SpEvent[], sport: 'football' | 'basketball' | 'tennis' = 'football'): CanonicalFixture[] {
  if (sport === 'tennis') return sportybetTennis(events);
  const bb = sport === 'basketball';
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
        if (h && d && a) markets.push({ type: '1x2', ...(bb ? { period: 'regular' } : {}), outcomes: [{ key: '1', odds: h.price, active: h.on }, { key: 'x', odds: d.price, active: d.on }, { key: '2', odds: a.price, active: a.on }] });
      } else if (m.id === '18') {
        const line = spec('total');
        if (Number.isFinite(line)) {
          two('totals', ['over', 'under'], ['12', '13'], line);
          if (bb && markets.at(-1)?.type === 'totals') markets.at(-1)!.period = 'regular';
        }
      } else if (bb && m.id === '219') {
        two('ml', ['1', '2'], ['4', '5']);
      } else if (bb && m.id === '225') {
        const line = spec('total');
        if (Number.isFinite(line)) two('totals', ['over', 'under'], ['12', '13'], line);
      } else if ((bb && m.id === '223') || (!bb && m.id === '16')) {
        // Asian handicap; hcp is the home side's handicap, as the bot's line is.
        const line = spec('hcp');
        const h = oc.find((o) => /^home/i.test(o.desc ?? '')); const a = oc.find((o) => /^away/i.test(o.desc ?? ''));
        if (Number.isFinite(line) && h && a) markets.push({ type: 'ah', line, outcomes: [{ key: 'home', odds: h.price, active: h.on }, { key: 'away', odds: a.price, active: a.on }] });
      } else if (bb) {
        continue;
      } else if (m.id === '29') {
        const y = oc.find((o) => /^(yes|gg)$/i.test(o.desc ?? '')); const n = oc.find((o) => /^(no|ng)$/i.test(o.desc ?? ''));
        if (y && n) markets.push({ type: 'btts', outcomes: [{ key: 'yes', odds: y.price, active: y.on }, { key: 'no', odds: n.price, active: n.on }] });
      } else if (m.id === '11') {
        const h = oc.find((o) => /^home/i.test(o.desc ?? '')); const a = oc.find((o) => /^away/i.test(o.desc ?? ''));
        if (h && a) markets.push({ type: 'dnb', outcomes: [{ key: '1', odds: h.price, active: h.on }, { key: '2', odds: a.price, active: a.on }] });
      } else if (m.id === '10') {
        // Double chance: Sportradar's outcomes 9 (1X), 10 (12) and 11 (X2). A label that says otherwise drops it.
        const want: [string, string, RegExp][] = [['9', '1x', /^(1x|1\/x|home or draw|home\/draw)$/i], ['10', '12', /^(12|1\/2|home or away|home\/away)$/i], ['11', 'x2', /^(x2|x\/2|draw or away|draw\/away)$/i]];
        const got = want.map(([id, key, re]) => { const x = by(id); return x && (!x.desc || re.test(x.desc.trim())) ? { key, odds: x.price, active: x.on } : null; });
        if (got.every(Boolean)) markets.push({ type: 'dc', outcomes: got as { key: string; odds: number; active: boolean }[] });
      }
    }
    if (!markets.length) continue;
    const cat = e.sport?.category;
    out.push({
      ...(bb ? { sport } : {}), fixtureId: e.eventId, league: [cat?.name, cat?.tournament?.name].filter(Boolean).join(' ').slice(0, 120),
      home: e.homeTeamName.slice(0, 100), away: e.awayTeamName.slice(0, 100), startTime: new Date(e.estimateStartTime).toISOString(), markets,
    });
  }
  return out;
}

/** Home and away of a handicap market: by description, else by Sportradar's outcome ids. */
function sides<T extends { id: string; desc?: string }>(oc: T[]): [T, T] | null {
  const h = oc.find((o) => /^home/i.test(o.desc ?? '')) ?? oc.find((o) => o.id === '1714');
  const a = oc.find((o) => /^away/i.test(o.desc ?? '')) ?? oc.find((o) => o.id === '1715');
  return h && a ? [h, a] : null;
}

function sportybetTennis(events: SpEvent[]): CanonicalFixture[] {
  const out: CanonicalFixture[] = [];
  for (const e of events) {
    if (!e?.eventId || !e.homeTeamName || !e.awayTeamName || !Number.isFinite(e.estimateStartTime)) continue;
    const markets: CanonicalFixture['markets'] = [];
    for (const m of e.markets ?? []) {
      const oc = (m.outcomes ?? []).map((o) => ({ ...o, price: num(o.odds), on: o.isActive !== 0 }));
      if (oc.length !== 2 || oc.some((o) => !okOdds(o.price))) continue;
      const spec = (k: string) => {
        const v = (m.specifier ?? '').split('|').map((p) => p.split('=')).find(([key]) => key === k)?.[1];
        return v === undefined ? NaN : Number.parseFloat(v);
      };
      const out2 = (type: string, keys: [string, string], pair: [typeof oc[number], typeof oc[number]], line?: number) =>
        markets.push({ type, ...(line === undefined ? {} : { line }), outcomes: [{ key: keys[0], odds: pair[0].price, active: pair[0].on }, { key: keys[1], odds: pair[1].price, active: pair[1].on }] });
      if (m.id === '186') {
        const h = oc.find((o) => o.id === '4'); const a = oc.find((o) => o.id === '5');
        if (h && a) out2('ml', ['1', '2'], [h, a]);
      } else if (m.id === '187' || m.id === '188') {
        const p = sides(oc); const hcp = spec('hcp');
        // The home player's line, from its description when it shows one ("Home (+2.5)"), else hcp.
        const shown = /\(([+-]?\d+(?:\.\d+)?)\)/.exec(p?.[0].desc ?? '')?.[1];
        const line = shown !== undefined ? Number(shown) : hcp;
        // Lines that can't be games or sets: a list read by mistake.
        if (p && Number.isFinite(line) && Math.abs(line) <= (m.id === '188' ? 2.5 : 15)) out2(m.id === '187' ? 'ah' : 'sh', ['home', 'away'], p, line);
      } else if (m.id === '189') {
        const total = spec('total');
        const o = oc.find((x) => x.id === '12'); const u = oc.find((x) => x.id === '13');
        if (o && u && total >= 12 && total <= 70) out2('totals', ['over', 'under'], [o, u], total);
      }
    }
    if (!markets.length) continue;
    const cat = e.sport?.category;
    out.push({
      sport: 'tennis', fixtureId: e.eventId, league: [...new Set([cat?.name, cat?.tournament?.name].filter(Boolean))].join(' ').slice(0, 120),
      home: e.homeTeamName.slice(0, 100), away: e.awayTeamName.slice(0, 100), startTime: new Date(e.estimateStartTime).toISOString(), markets,
    });
  }
  return out;
}

const SPORTY_LIST: Record<string, { id: number; markets: string }> = {
  football: { id: 1, markets: '1%2C18%2C29%2C11%2C16%2C10' }, basketball: { id: 2, markets: '1%2C18%2C219%2C223%2C225' },
  tennis: { id: 5, markets: '186%2C187%2C188%2C189' },
};
const sportybetAt = (cc: string, label: string, verified: boolean, sport: 'football' | 'basketball' | 'tennis' = 'football') => jsonReader({
  label, maxPages: 20, verified, runs: 'server',
  url: (n) => `https://www.sportybet.com/api/${cc}/factsCenter/pcUpcomingEvents?sportId=sr%3Asport%3A${SPORTY_LIST[sport]!.id}`
    + `&marketId=${SPORTY_LIST[sport]!.markets}&pageSize=100&pageNum=${n}&option=1`,
  parse(raw) {
    const body = raw as { bizCode?: number; message?: string; data?: { totalNum?: number; tournaments?: { events?: SpEvent[] }[] } };
    if (body.bizCode === 19411) throw new ReaderBlocked('rate-limited by SportyBet', 5 * 60_000);
    if (body.bizCode !== 10000) throw new Error(`SportyBet answered ${body.bizCode}: ${String(body.message ?? '').slice(0, 80)}`);
    const events = (body.data?.tournaments ?? []).flatMap((t) => t.events ?? []);
    return { fixtures: sportybetToCanonical(events, sport), count: events.length, total: body.data?.totalNum ?? null };
  },
});
const sportybet = sportybetAt('ke', 'SportyBet (public odds list)', true);
const sportybetBasketball = sportybetAt('ke', 'SportyBet basketball (public odds list)', true, 'basketball');
const sportybetTennisReader = sportybetAt('ke', 'SportyBet tennis (public odds list)', true, 'tennis');

// ---- shared helpers for sites read by market name ------------------------------------------------------
/** Kick-off times: epoch seconds or ms, ISO with a zone, or Kenyan local time "YYYY-MM-DD HH:MM(:SS)". */
export function kickoff(v: unknown): string | null {
  if (typeof v === 'number' || (typeof v === 'string' && /^\d{9,13}$/.test(v))) {
    const n = Number(v);
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim().replace(' ', 'T');
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}+03:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

interface Pick { key: string; odds: number; line?: number }
/** Turns one named market and its selections into the bot's markets: 1X2, totals, both teams to score, draw
 *  no bet. Other markets are ignored. `line` is the market's line when the site gives it separately. */
export function namedMarket(name: string, picks: Pick[], line?: number, sport: 'football' | 'basketball' = 'football'): CanonicalFixture['markets'] {
  const n = name.toLowerCase();
  const ok = picks.filter((p) => okOdds(p.odds));
  const k = (re: RegExp) => ok.find((p) => re.test(p.key.trim().toLowerCase()));
  if (sport === 'basketball') return basketballMarket(n, ok, k, line);
  if (/^(1x2|3 ?way|match result|full ?time result|1 ?x ?2)\b/.test(n) && !/half|double|handicap/.test(n)) {
    const h = k(/^(1|home)$/); const d = k(/^(x|draw)$/); const a = k(/^(2|away)$/);
    return h && d && a ? [{ type: '1x2', outcomes: [{ key: '1', odds: h.odds }, { key: 'x', odds: d.odds }, { key: '2', odds: a.odds }] }] : [];
  }
  if (/both teams to score|^gg|btts|gg\/ng/.test(n) && !/half/.test(n)) {
    const y = k(/^(yes|gg)$/); const no = k(/^(no|ng)$/);
    return y && no ? [{ type: 'btts', outcomes: [{ key: 'yes', odds: y.odds }, { key: 'no', odds: no.odds }] }] : [];
  }
  if (/draw no bet|^dnb/.test(n) && !/half/.test(n)) {
    const h = k(/^(1|home)$/); const a = k(/^(2|away)$/);
    return h && a ? [{ type: 'dnb', outcomes: [{ key: '1', odds: h.odds }, { key: '2', odds: a.odds }] }] : [];
  }
  if (/double chance|^dc$/.test(n) && !/half|and|&|\+/.test(n)) {
    const a = k(/^(1x|1\/x|1 or x|home or draw|home\/draw)$/); const b = k(/^(12|1\/2|1 or 2|home or away|home\/away)$/); const c = k(/^(x2|x\/2|x or 2|draw or away|draw\/away)$/);
    return a && b && c ? [{ type: 'dc', outcomes: [{ key: '1x', odds: a.odds }, { key: '12', odds: b.odds }, { key: 'x2', odds: c.odds }] }] : [];
  }
  if (/over ?\/ ?under|^total|total goals/.test(n) && !/half|team|corner|card|asian/.test(n)) {
    // Selections like "over 2.5" / "under 2.5", or "over"/"under" with the market's line.
    const out: CanonicalFixture['markets'] = [];
    const lines = new Map<number, { over?: number; under?: number }>();
    for (const p of ok) {
      const m = p.key.trim().toLowerCase().match(/^(over|under)\s*([\d.]+)?$/);
      const l = m?.[2] !== undefined ? Number(m[2]) : (p.line ?? line);
      if (!m || l === undefined || !Number.isFinite(l)) continue;
      const e = lines.get(l) ?? {};
      e[m[1] as 'over' | 'under'] = p.odds;
      lines.set(l, e);
    }
    for (const [l, e] of lines) if (e.over && e.under) out.push({ type: 'totals', line: l, outcomes: [{ key: 'over', odds: e.over }, { key: 'under', odds: e.under }] });
    return out;
  }
  return [];
}
/**
 * Basketball by market name. Only what can't be mistaken: 1X2 is regular time (only then can it be a draw),
 * a two-way winner includes overtime, and totals only when the name says whether overtime counts. Anything
 * else (handicaps, unlabelled totals) is left out: a wrong guess would pair regular-time with overtime prices.
 */
function basketballMarket(n: string, ok: Pick[], k: (re: RegExp) => Pick | undefined, line?: number): CanonicalFixture['markets'] {
  if (/half|quarter|period|team|player|race|odd|even|margin|\b[1-4](st|nd|rd|th)\b/.test(n)) return [];
  const withOt = /incl\.? ?(ot|overtime)|including overtime|\(ot\)|with overtime/.test(n);
  const regular = /regular|regulation|excl|90 ?min|4 ?quarters/.test(n);
  if (/^(1x2|3 ?way|match result|full ?time result|1 ?x ?2)\b/.test(n) && !/double|handicap/.test(n)) {
    const h = k(/^(1|home)$/); const d = k(/^(x|draw)$/); const a = k(/^(2|away)$/);
    if (h && d && a) return [{ type: '1x2', period: 'regular', outcomes: [{ key: '1', odds: h.odds }, { key: 'x', odds: d.odds }, { key: '2', odds: a.odds }] }];
  }
  if (/winner|money ?line|moneyline|2 ?way|home ?\/ ?away|match result/.test(n) && !regular && !/handicap|spread|total/.test(n)) {
    const h = k(/^(1|home)$/); const a = k(/^(2|away)$/);
    return h && a && ok.length === 2 ? [{ type: 'ml', outcomes: [{ key: '1', odds: h.odds }, { key: '2', odds: a.odds }] }] : [];
  }
  if (/over ?\/ ?under|^total|total points/.test(n) && !/handicap|spread/.test(n) && (withOt || regular)) {
    const lines = new Map<number, { over?: number; under?: number }>();
    for (const p of ok) {
      const m = p.key.trim().toLowerCase().match(/^(over|under)\s*([\d.]+)?$/);
      const l = m?.[2] !== undefined ? Number(m[2]) : (p.line ?? line);
      // A basketball total is never this low: a football list read by mistake.
      if (!m || l === undefined || !Number.isFinite(l) || l < 60) continue;
      const e = lines.get(l) ?? {};
      e[m[1] as 'over' | 'under'] = p.odds;
      lines.set(l, e);
    }
    return [...lines].filter(([, e]) => e.over && e.under)
      .map(([l, e]) => ({ type: 'totals', ...(withOt ? {} : { period: 'regular' }), line: l, outcomes: [{ key: 'over', odds: e.over! }, { key: 'under', odds: e.under! }] }));
  }
  return [];
}
const lineOf = (spec: unknown): number | undefined => {
  const m = String(spec ?? '').match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : undefined;
};

// Not checked yet: Betika's odds list refuses servers abroad (Cloudflare). Fields from its known format.
// ---- Betika (from Kenya only) ------------------------------------------------------------------------
// GET https://api.betika.com/v1/uo/matches?page=N&limit=50&tab=upcoming&sub_type_id=1,186,340&sport_id=14...
// → { meta: { total, current_page }, data: [{ match_id, parent_match_id, home_team, away_team, start_time
//     ("YYYY-MM-DD HH:MM:SS", Kenyan time), competition_name, category, home_odd, neutral_odd, away_odd,
//     odds?: [{ name, sub_type_id, odds: [{ odd_key, odd_value, special_bet_value }] }] }] }
interface BkOdd { odd_key?: string; display?: string; odd_value?: string | number; special_bet_value?: string }
interface BkMatch {
  match_id?: string | number; parent_match_id?: string | number; home_team?: string; away_team?: string; start_time?: string;
  competition_name?: string; category?: string; home_odd?: string; neutral_odd?: string; away_odd?: string;
  odds?: { name?: string; sub_type_id?: string | number; odds?: BkOdd[] }[];
}
export function betikaToCanonical(list: BkMatch[], sport: 'football' | 'basketball' = 'football'): CanonicalFixture[] {
  const out: CanonicalFixture[] = [];
  const bb = sport === 'basketball';
  for (const m of list) {
    const start = kickoff(m.start_time);
    if (!m.home_team || !m.away_team || !start) continue;
    const markets: CanonicalFixture['markets'] = [];
    const h = num(m.home_odd); const d = num(m.neutral_odd); const a = num(m.away_odd);
    if ([h, d, a].every(okOdds)) markets.push({ type: '1x2', ...(bb ? { period: 'regular' } : {}), outcomes: [{ key: '1', odds: h }, { key: 'x', odds: d }, { key: '2', odds: a }] });
    // Basketball with no draw price: the two-way winner, overtime included.
    else if (bb && okOdds(h) && okOdds(a) && !okOdds(d)) markets.push({ type: 'ml', outcomes: [{ key: '1', odds: h }, { key: '2', odds: a }] });
    for (const mk of m.odds ?? []) {
      if (String(mk.sub_type_id) === '1' && markets.length) continue;
      for (const x of namedMarket(mk.name ?? '', (mk.odds ?? []).map((o) => ({ key: String(o.odd_key ?? o.display ?? ''), odds: num(o.odd_value), line: lineOf(o.special_bet_value) })), undefined, sport)) {
        if (!markets.some((y) => y.type === x.type && y.period === x.period && y.line === x.line)) markets.push(x);
      }
    }
    if (!markets.length) continue;
    out.push({ ...(bb ? { sport } : {}), fixtureId: String(m.parent_match_id ?? m.match_id ?? `${m.home_team}|${start}`).slice(0, 80),
      league: [m.category, m.competition_name].filter(Boolean).join(' ').slice(0, 120), home: m.home_team.slice(0, 100), away: m.away_team.slice(0, 100), startTime: start, markets });
  }
  return out;
}
// Basketball is sport_id 30 on Betika's site (not checked from Kenya yet: `npm run reader:test -- betika-basketball`).
const betikaAt = (host: string, label: string, sport: 'football' | 'basketball' = 'football') => jsonReader({
  label, maxPages: 40, verified: false, runs: 'agent',
  url: (n) => sport === 'basketball'
    ? `https://${host}/v1/uo/matches?page=${n}&limit=50&tab=upcoming&sport_id=30&sort_id=2&period_id=-1&esports=false`
    : `https://${host}/v1/uo/matches?page=${n}&limit=50&tab=upcoming&sub_type_id=1,186,340&sport_id=14&sort_id=2&period_id=-1&esports=false`,
  parse(raw) {
    const body = raw as { data?: BkMatch[]; meta?: { total?: number | string } };
    const list = Array.isArray(body.data) ? body.data : [];
    return { fixtures: betikaToCanonical(list, sport), count: list.length, total: body.meta?.total !== undefined ? Number(body.meta.total) : null };
  },
});
const betika = betikaAt('api.betika.com', 'Betika (public odds list, from Kenya)');
const betikaBasketball = betikaAt('api.betika.com', 'Betika basketball (public odds list, from Kenya; not checked yet)', 'basketball');

// ---- SportPesa (from Kenya only) ---------------------------------------------------------------------
// Checked from a server abroad (Dec 2026): page 1 answered (50 matches, match result only; other markets need
// another address that refused), then further pages were refused. How pag_min counts is not confirmed.
// GET https://www.ke.sportpesa.com/api/upcoming/games?type=prematch&sportId=1&section=upcoming&markets_layout=multiple&o=startTime&pag_count=50&pag_min=N
// → [{ id, date | dateTimestamp, competitors: [{ name }, { name }], competition: { name }, country: { name },
//      markets: [{ name, specValue?, selections: [{ name | shortName, odds }] }] }]
interface SpSel { name?: string; shortName?: string; odds?: string | number; specValue?: string | number }
interface SpGame {
  id?: string | number; date?: string | number; dateTimestamp?: number; competitors?: { name?: string }[];
  competition?: { name?: string }; country?: { name?: string }; markets?: { name?: string; specValue?: string | number; selections?: SpSel[] }[];
}
export function sportpesaToCanonical(list: SpGame[], sport: 'football' | 'basketball' = 'football'): CanonicalFixture[] {
  const out: CanonicalFixture[] = [];
  for (const g of list) {
    const [home, away] = [g.competitors?.[0]?.name, g.competitors?.[1]?.name];
    const start = kickoff(g.dateTimestamp ?? g.date);
    if (!home || !away || !start) continue;
    const markets: CanonicalFixture['markets'] = [];
    for (const mk of g.markets ?? []) {
      markets.push(...namedMarket(mk.name ?? '', (mk.selections ?? []).map((x) => ({ key: String(x.shortName ?? x.name ?? ''), odds: num(x.odds), line: lineOf(x.specValue) })), lineOf(mk.specValue), sport));
    }
    if (!markets.length) continue;
    out.push({ ...(sport === 'basketball' ? { sport } : {}), fixtureId: String(g.id ?? `${home}|${start}`).slice(0, 80), league: [g.country?.name, g.competition?.name].filter(Boolean).join(' ').slice(0, 120),
      home: home.slice(0, 100), away: away.slice(0, 100), startTime: start, markets });
  }
  return out;
}
// Basketball is sportId 2 on SportPesa's site (not checked from Kenya yet: `npm run reader:test -- sportpesa-basketball`).
const sportpesaAt = (host: string, label: string, sport: 'football' | 'basketball' = 'football') => jsonReader({
  label, maxPages: 40, verified: false, runs: 'agent',
  url: (n) => `https://${host}/api/upcoming/games?type=prematch&sportId=${sport === 'basketball' ? 2 : 1}&section=upcoming&markets_layout=multiple&o=startTime&pag_count=50&pag_min=${n}`,
  parse(raw) {
    const list = (Array.isArray(raw) ? raw : ((raw as { games?: SpGame[]; data?: SpGame[] })?.games ?? (raw as { data?: SpGame[] })?.data ?? [])) as SpGame[];
    return { fixtures: sportpesaToCanonical(list, sport), count: list.length, total: null };
  },
});
const sportpesa = sportpesaAt('www.ke.sportpesa.com', 'SportPesa (public odds list, from Kenya)');
const sportpesaBasketball = sportpesaAt('www.ke.sportpesa.com', 'SportPesa basketball (public odds list, from Kenya; not checked yet)', 'basketball');

export const READERS: Record<string, Reader> = {
  sportybet, betika, sportpesa,
  'sportybet-basketball': sportybetBasketball, 'sportybet-tennis': sportybetTennisReader, 'betika-basketball': betikaBasketball, 'sportpesa-basketball': sportpesaBasketball,
};

// ---- platform templates -------------------------------------------------------------------------------
// Bookmakers that rent the same betting platform list their odds the same way, at their own address. A
// template is one of the readers above pointed at another site: `reader:<template>:<address>` as an odds
// source, e.g. reader:betika-platform:api.example.co.ke. Point one only at a site checked to be on that
// platform (Admin → Bet Bot → Platforms finds candidates); a wrong one reads nothing and says so.
const HOST = /^(?=.{4,100}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
const PRIVATE_HOST = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|example|invalid)$/;
const hostArg = (arg: string) => (HOST.test(arg) && !PRIVATE_HOST.test(arg) ? arg : null);
export interface ReaderTemplate {
  /** Shown to admins. */
  label: string;
  /** What goes after the second colon. */
  argument: string;
  example: string;
  make(arg: string): Reader | null;
}
export const READER_TEMPLATES: Record<string, ReaderTemplate> = {
  'betika-platform': {
    label: 'Sites built like Betika (its odds list format)', argument: 'the odds API host', example: 'api.betika.com',
    make: (a) => (hostArg(a) ? betikaAt(a, `Betika platform at ${a}`) : null),
  },
  'sportpesa-platform': {
    label: 'Sites built like SportPesa (its odds list format)', argument: 'the website host', example: 'www.ke.sportpesa.com',
    make: (a) => (hostArg(a) ? sportpesaAt(a, `SportPesa platform at ${a}`) : null),
  },
  'sportybet-platform': {
    label: 'SportyBet in another country', argument: 'the two-letter country code', example: 'ng',
    make: (a) => (/^[a-z]{2}$/.test(a) ? sportybetAt(a, `SportyBet (${a})`, false) : null),
  },
};

const fromTemplate = new Map<string, Reader>();
/** The reader called `site`: a named reader, or a template with its address (`betika-platform:api.x.co.ke`). */
export function resolveReader(site: string): Reader | null {
  if (Object.hasOwn(READERS, site)) return READERS[site]!;
  const i = site.indexOf(':');
  if (i < 0) return null;
  const t = READER_TEMPLATES[site.slice(0, i)];
  if (!t || !Object.hasOwn(READER_TEMPLATES, site.slice(0, i))) return null;
  const arg = site.slice(i + 1).trim().toLowerCase();
  const key = `${site.slice(0, i)}:${arg}`;
  let r = fromTemplate.get(key);
  if (!r) {
    const made = t.make(arg);
    if (!made) return null;
    r = made;
    fromTemplate.set(key, r);
  }
  return r;
}

/** Kenyan bookmakers without a reader yet: `npm run reader:test` checks whether their site answers at all. */
export const PROBE_ONLY: Record<string, string> = {
  odibets: 'https://odibets.com/', mozzart: 'https://www.mozzartbet.co.ke/', betway: 'https://www.betway.co.ke/',
  betpawa: 'https://www.betpawa.co.ke/', ilotbet: 'https://www.ilotbet.co.ke/', betlion: 'https://betlion.ke/',
  kwikbet: 'https://www.kwikbet.co.ke/', bangbet: 'https://www.bangbet.com/', betfalme: 'https://www.betfalme.co.ke/',
};

/** One full round of a reader: pages `gapMs` apart until the site's list ends. Throws ReaderBlocked. */
export async function readRound(r: Reader, fetchImpl: typeof fetch, gapMs: number, sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))) {
  const byId = new Map<string, CanonicalFixture>();
  const fixtures = () => [...byId.values()];
  let seen = 0;
  for (let n = 1; n <= r.maxPages; n++) {
    if (n > 1) await sleep(gapMs);
    const p = await r.page(fetchImpl, n);
    // Pages can overlap (a site that counts by offset, or a list that moved): each match once.
    for (const f of p.fixtures) byId.set(f.fixtureId ?? `${f.home}|${f.away}|${f.startTime}`, f);
    seen += p.count;
    if (p.count === 0 || (p.total !== null && seen >= p.total)) return { fixtures: fixtures(), pages: n };
  }
  return { fixtures: fixtures(), pages: r.maxPages };
}
