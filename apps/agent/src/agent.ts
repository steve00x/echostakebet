// Bet Bot agent. Runs on the user's own computer:
//   1. tells the site which bookmakers it can read odds from and place bets at,
//   2. sends the odds it reads every few seconds (AGENT_ODDS_EVERY_SECONDS, default 15),
//   3. takes the user's approved bets one at a time, places them, and reports each result.
// The site never gets bookmaker passwords; bets above AGENT_MAX_STAKE_KES are refused here.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, Bet } from './types.ts';
import { mockAdapter } from './adapters/mock.ts';
import { loadSiteConfig, login, siteAdapter } from './adapters/site.ts';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const VERSION = '0.1.0';

export interface AgentOptions {
  url: string; token: string; adapters: Adapter[]; maxStakeKes: number;
  fetchImpl?: typeof fetch; log?: (s: string) => void; now?: () => number;
}

export class Agent {
  private opts: Required<Omit<AgentOptions, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  constructor(opts: AgentOptions) {
    this.opts = { log: console.log, now: Date.now, fetchImpl: fetch, ...opts };
  }

  private async call<T>(path: string, body: unknown): Promise<T> {
    const r = await this.opts.fetchImpl(`${this.opts.url.replace(/\/+$/, '')}/api/v1/bot/agent${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.token}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
    return j;
  }

  hello() {
    const a = this.opts.adapters;
    return this.call<{ ok: boolean; enabled: boolean; books: string[] }>('/hello', {
      odds: a.filter((x) => x.readOdds).map((x) => x.id), bets: a.filter((x) => x.placeBet).map((x) => x.id), version: VERSION,
    });
  }

  async pushOdds(): Promise<void> {
    for (const a of this.opts.adapters) {
      if (!a.readOdds) continue;
      try {
        const fixtures = await a.readOdds();
        if (fixtures.length) await this.call('/odds', { bookId: a.id, fixtures });
        this.opts.log(`[agent] ${a.id}: sent odds for ${fixtures.length} matches`);
      } catch (e) {
        this.opts.log(`[agent] ${a.id}: could not read odds: ${(e as Error).message}`);
      }
    }
  }

  /** Why this agent refuses a bet before touching the bookmaker, or null. */
  check(bet: Bet): string | null {
    if (bet.stake > this.opts.maxStakeKes) return `stake KES ${bet.stake} is above this agent's limit of KES ${this.opts.maxStakeKes}`;
    if (Date.parse(bet.startTime) <= this.opts.now()) return 'the match has already started';
    if (!(bet.minOdds > 1)) return 'no minimum price on the bet';
    return null;
  }

  /** Claims and handles one bet. Returns false when there was nothing to do. */
  async step(): Promise<boolean> {
    const { bet } = await this.call<{ bet: Bet | null }>('/claim', {});
    if (!bet) return false;
    const adapter = this.opts.adapters.find((a) => a.id === bet.bookId);
    const refused = !adapter?.placeBet ? `no adapter for ${bet.bookId}` : this.check(bet);
    if (refused) {
      await this.call('/report', { betId: bet.betId, status: 'error', detail: refused });
      this.opts.log(`[agent] refused bet ${bet.betId}: ${refused}`);
      return true;
    }
    try {
      const r = await adapter!.placeBet!(bet);
      await this.call('/report', { betId: bet.betId, status: 'placed', detail: r.reference ? `ref ${r.reference}` : undefined });
      this.opts.log(`[agent] placed bet ${bet.betId} at ${bet.bookId}${r.reference ? ` (ref ${r.reference})` : ''}`);
    } catch (e) {
      await this.call('/report', { betId: bet.betId, status: 'error', detail: (e as Error).message.slice(0, 280) });
      this.opts.log(`[agent] bet ${bet.betId} failed: ${(e as Error).message}`);
    }
    return true;
  }
}

async function main(): Promise<void> {
  const env = process.env;
  const profiles = env.AGENT_PROFILES_DIR ?? join(ROOT, 'profiles');
  const sites = join(ROOT, 'sites');
  const books = (env.AGENT_BOOKS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  if (process.argv[2] === 'login') {
    const id = process.argv[3];
    const cfg = id ? loadSiteConfig(sites, id) : null;
    if (!id || !cfg) { console.error('Usage: npm run login -- <book>   (needs a complete sites/<book>.json)'); process.exit(1); }
    await login(id, cfg.url, profiles);
    return;
  }
  if (!env.ECHOSTAKE_URL || !env.ECHOSTAKE_AGENT_TOKEN) {
    console.error('Set ECHOSTAKE_URL and ECHOSTAKE_AGENT_TOKEN in apps/agent/.env (token: website → Bet Bot → Settings → Agents).');
    process.exit(1);
  }
  const adapters: Adapter[] = [];
  for (const id of books) {
    if (env.AGENT_MOCK_ODDS) { adapters.push(mockAdapter(id, env.AGENT_MOCK_ODDS)); continue; }
    const cfg = loadSiteConfig(sites, id);
    if (cfg) adapters.push(await siteAdapter(id, cfg, profiles));
  }
  if (env.AGENT_MOCK_ODDS) console.warn('[agent] PRACTICE MODE (AGENT_MOCK_ODDS): odds come from a file and no bet is placed anywhere.');
  const agent = new Agent({ url: env.ECHOSTAKE_URL, token: env.ECHOSTAKE_AGENT_TOKEN, adapters, maxStakeKes: Number(env.AGENT_MAX_STAKE_KES ?? 500) });
  const hi = await agent.hello();
  console.log(`[agent] connected. Bookmakers: ${adapters.map((a) => a.id).join(', ') || 'none'}. Turned on at the site: ${hi.books.join(', ') || 'none'}.`);
  const oddsEvery = Number(env.AGENT_ODDS_EVERY_SECONDS ?? 15) * 1000;
  let lastOdds = 0;
  let stop = false;
  process.once('SIGINT', () => { stop = true; });
  while (!stop) {
    try {
      if (Date.now() - lastOdds > oddsEvery) { await agent.pushOdds(); lastOdds = Date.now(); }
      if (!(await agent.step())) await new Promise((r) => setTimeout(r, 3000));
    } catch (e) {
      console.error('[agent]', (e as Error).message);
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
  for (const a of adapters) await a.close?.();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();
