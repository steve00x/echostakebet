// The Odds API (the-odds-api.com, v4): a second source of international prices for the live feed.
// One call returns every bookmaker of the chosen regions for every upcoming match of one league, and
// costs (markets × regions) credits of the monthly quota. The sports list is free. For soccer, handicap and
// totals are rarely offered ("mainly available for US sports"), so only match result is asked for by default.
//   GET /v4/sports                                  → [{ key, group, title, active, has_outrights }]
//   GET /v4/sports/{sport}/odds?regions&markets&oddsFormat=decimal&dateFormat=iso
//     → [{ id, sport_key, sport_title, commence_time, home_team, away_team,
//          bookmakers: [{ key, title, last_update, markets: [{ key: h2h|spreads|totals, outcomes: [{ name, price, point? }] }] }] }]
// Remaining and used credits come back in the x-requests-remaining / x-requests-used headers.
import type { CanonicalFixture } from './normalize.ts';
import { QuotaExceededError } from './sources.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exchanges charge commission, so their prices aren't comparable with bookmakers'. */
export const TOA_EXCHANGE = /betfair_ex|matchbook|smarkets|prophetx|novig|sporttrade|kalshi|polymarket/;

export class TheOddsApi {
  calls = 0;
  remaining: number | null = null;
  used: number | null = null;
  private apiKey: string;
  private fetchImpl: typeof fetch;
  private baseUrl: string;
  constructor(apiKey: string, fetchImpl: typeof fetch = fetch, baseUrl = 'https://api.the-odds-api.com/v4') {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
  }

  async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

    for (let attempt = 1; ; attempt++) {
      this.calls += 1;
      // The key goes in a header, not the URL, so it never ends up in logs.
      const resp = await this.fetchImpl(url, { headers: { 'x-api-key': this.apiKey }, signal: AbortSignal.timeout(20_000) });
      const rem = resp.headers.get('x-requests-remaining');
      const used = resp.headers.get('x-requests-used');
      if (rem !== null && rem !== '') this.remaining = Number(rem);
      if (used !== null && used !== '') this.used = Number(used);
      const text = await resp.text();
      if (resp.ok) return JSON.parse(text) as T;
      // 401 means a bad key or a used-up quota; the body says which.
      if (/OUT_OF_USAGE_CREDITS|quota|usage limit/i.test(text)) throw new QuotaExceededError('The Odds API usage quota used up');
      if ((resp.status === 429 || resp.status >= 500) && attempt < 4) { await sleep(1000 * attempt); continue; }
      throw new Error(`The Odds API ${path}: HTTP ${resp.status}${resp.status === 401 ? ' (key refused)' : ''}`);
    }
  }
}

export interface ToaSport { key: string; title: string; active: boolean; has_outrights: boolean }
export interface ToaBook { title: string; fixtures: CanonicalFixture[] }

/** One league's events → canonical fixtures per bookmaker key (exchanges left out).
 *  Asian handicap lines are stated from the home side, like OddsPapi's. */
export function toaToCanonical(events: unknown): Map<string, ToaBook> {
  const out = new Map<string, ToaBook>();
  for (const ev of (Array.isArray(events) ? events : []) as Record<string, any>[]) {
    const home = String(ev.home_team ?? '');
    const away = String(ev.away_team ?? '');
    if (!home || !away || !ev.commence_time) continue;
    for (const bk of (ev.bookmakers ?? []) as Record<string, any>[]) {
      const key = String(bk.key ?? '');
      if (!key || TOA_EXCHANGE.test(key)) continue;
      const markets: CanonicalFixture['markets'] = [];
      for (const m of (bk.markets ?? []) as Record<string, any>[]) {
        const oc = ((m.outcomes ?? []) as { name: string; price: number; point?: number }[]).filter((o) => typeof o.price === 'number' && o.price >= 1.01);
        const by = (name: string) => oc.find((o) => o.name === name);
        if (m.key === 'h2h') {
          const h = by(home); const a = by(away); const d = by('Draw');
          if (h && a && d) markets.push({ type: '1x2', outcomes: [{ key: '1', odds: h.price }, { key: 'x', odds: d.price }, { key: '2', odds: a.price }] });
          // No draw offered (basketball: overtime decides it): a two-way money line. Only when the market has
          // exactly the two teams listed, so a soccer market whose draw price is unusable is never taken for one.
          else if (h && a && (m.outcomes ?? []).length === 2 && !(m.outcomes as { name: string }[]).some((o) => o.name === 'Draw')) markets.push({ type: 'ml', outcomes: [{ key: '1', odds: h.price }, { key: '2', odds: a.price }] });
        } else if (m.key === 'spreads') {
          const h = by(home); const a = by(away);
          if (h && a && typeof h.point === 'number' && a.point === -h.point) {
            markets.push({ type: 'ah', line: h.point, outcomes: [{ key: 'home', odds: h.price }, { key: 'away', odds: a.price }] });
          }
        } else if (m.key === 'totals') {
          const o = by('Over'); const u = by('Under');
          if (o && u && typeof o.point === 'number' && o.point === u.point) {
            markets.push({ type: 'totals', line: o.point, outcomes: [{ key: 'over', odds: o.price }, { key: 'under', odds: u.price }] });
          }
        }
      }
      if (!markets.length) continue;
      const entry = out.get(key) ?? out.set(key, { title: String(bk.title ?? key), fixtures: [] }).get(key)!;
      const sk = String(ev.sport_key ?? '');
      const sport = sk.startsWith('basketball') ? { sport: 'basketball' } : sk && !sk.startsWith('soccer') ? { sport: sk.split('_')[0]!.replace(/[^a-z]/g, '').slice(0, 20) || 'other' } : {};
      entry.fixtures.push({ ...sport, fixtureId: String(ev.id), league: String(ev.sport_title ?? ''), home, away,
        startTime: new Date(ev.commence_time).toISOString(), statusId: 0, markets });
    }
  }
  return out;
}
