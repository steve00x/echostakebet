// Bet Bot agent. Runs on the user's own computer:
//   1. tells the site which bookmakers it can read odds from and place bets at,
//   2. sends the odds it reads every few seconds (AGENT_ODDS_EVERY_SECONDS, default 15),
//   3. takes the user's approved bets one at a time, places them, and reports each result,
//   4. keeps the user's bookmaker logins alive (refreshing each site every few minutes, as set on the website),
//      reports whether they are still logged in, and opens a site's login window when the user presses
//      "Log in" in the app or Telegram. The user types their password in that window; the agent never does.
// The site never gets bookmaker passwords; bets above AGENT_MAX_STAKE_KES are refused here.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, Bet } from './types.ts';
import { mockAdapter } from './adapters/mock.ts';
import { loadSiteConfig, login, siteAdapter } from './adapters/site.ts';
import { readerTest, startReaders } from './readers.ts';
import { report, rosterSites, savePrints, scanSites } from './platforms.ts';
import type { CanonicalFixture } from './types.ts';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const VERSION = '0.1.0';

export interface Work { keepAliveMinutes: number; loginRequests: string[] }
/** How long a login window waits for the user. */
const LOGIN_WAIT_MS = 10 * 60_000;

export interface AgentOptions {
  url: string; token: string; adapters: Adapter[]; maxStakeKes: number;
  fetchImpl?: typeof fetch; log?: (s: string) => void; now?: () => number;
}

export class Agent {
  private opts: Required<Omit<AgentOptions, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  /** Bookmakers whose login window is open right now. */
  readonly loggingIn = new Set<string>();
  work: Work = { keepAliveMinutes: 10, loginRequests: [] };
  private lastLoginCheck = 0;
  private pending: Promise<void>[] = [];
  constructor(opts: AgentOptions) {
    this.opts = { log: console.log, now: Date.now, fetchImpl: fetch, ...opts };
  }

  private setWork(w: Work | undefined): void {
    if (!w) return;
    this.work = w;
    for (const id of w.loginRequests) this.startLogin(id);
  }

  /** Checks every bookmaker's login (refresh = reload its page, which keeps the login alive) and reports it. */
  async checkLogins(refresh: boolean): Promise<Record<string, boolean>> {
    const out: Record<string, boolean> = {};
    const balances: Record<string, number> = {};
    for (const a of this.opts.adapters) {
      if (!a.isLoggedIn || !a.placeBet || this.loggingIn.has(a.id)) continue;
      try { out[a.id] = await a.isLoggedIn(refresh); } catch (e) { this.opts.log(`[agent] ${a.id}: login check failed: ${(e as Error).message}`); }
      // While logged in, the balance too (read only), so the website knows what each account can cover.
      if (out[a.id] && a.readBalance) {
        try { const b = await a.readBalance(); if (b !== null) balances[a.id] = b; } catch { /* not shown on this page */ }
      }
    }
    this.lastLoginCheck = this.opts.now();
    if (Object.keys(out).length) {
      const r = await this.call<{ work?: Work }>('/logins', { logins: out, balances });
      for (const [id, ok] of Object.entries(out)) if (!ok) this.opts.log(`[agent] ${id}: logged out. Press "Log in" for it in Bet Bot.`);
      this.setWork(r.work);
    }
    return out;
  }

  /** Keep-alive: the website's setting, or a plain check every 30 minutes when it is off. */
  loginCheckDue(): boolean {
    const every = (this.work.keepAliveMinutes || 30) * 60_000;
    return this.opts.now() - this.lastLoginCheck >= every;
  }

  /** Opens the login window for one bookmaker, in the background, and reports the result. */
  startLogin(id: string): void {
    const a = this.opts.adapters.find((x) => x.id === id);
    if (!a?.openLogin || this.loggingIn.has(id)) return;
    this.loggingIn.add(id);
    this.opts.log(`[agent] ${id}: opening the login window. Log in there.`);
    const p = (async () => {
      let ok = false;
      try { ok = await a.openLogin!(LOGIN_WAIT_MS); } catch (e) { this.opts.log(`[agent] ${id}: login window failed: ${(e as Error).message}`); }
      this.loggingIn.delete(id);
      this.opts.log(`[agent] ${id}: ${ok ? 'logged in' : 'not logged in (window closed or timed out)'}`);
      await this.call('/logins', { logins: { [id]: ok } }).catch(() => {});
    })();
    this.pending.push(p);
    void p.finally(() => { this.pending = this.pending.filter((x) => x !== p); });
  }

  /** One reader round (see readers.ts): shared with every user when the agent belongs to an admin. */
  /** Each bookmaker's address and confirmed platform, so a platform template can stand in for a missing site file. */
  async sites(): Promise<{ id: string; name: string; url: string; platform: string | null }[]> {
    return (await this.call<{ books: { id: string; name: string; url: string; platform: string | null }[] }>('/sites', {})).books;
  }
  sendPlatforms(prints: unknown[]) {
    return this.call<{ ok: boolean; saved: number }>('/platforms', { prints });
  }

  sendRound(bookId: string, site: string, fixtures: CanonicalFixture[], readAt: number) {
    return this.call<{ shared: boolean; matches: number }>('/feed', { bookId, site, readAt, fixtures });
  }

  /** Tests: waits for open login windows to finish. */
  async idle(): Promise<void> { await Promise.all(this.pending); }

  private async call<T>(path: string, body: unknown): Promise<T> {
    const r = await this.opts.fetchImpl(`${this.opts.url.replace(/\/+$/, '')}/api/v1/bot/agent${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.token}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
    return j;
  }

  async hello() {
    const a = this.opts.adapters;
    const r = await this.call<{ ok: boolean; enabled: boolean; books: string[]; work?: Work }>('/hello', {
      odds: a.filter((x) => x.readOdds).map((x) => x.id), bets: a.filter((x) => x.placeBet).map((x) => x.id), version: VERSION,
    });
    this.setWork(r.work);
    return r;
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
    const { bet, work } = await this.call<{ bet: Bet | null; work?: Work }>('/claim', {});
    this.setWork(work);
    if (!bet) return false;
    const adapter = this.opts.adapters.find((a) => a.id === bet.bookId);
    const refused = !adapter?.placeBet ? `no adapter for ${bet.bookId}`
      : this.loggingIn.has(bet.bookId) ? `the ${bet.bookId} login window is open: not logged in yet` : this.check(bet);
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
    const hint = id && env.ECHOSTAKE_URL && env.ECHOSTAKE_AGENT_TOKEN
      ? (await new Agent({ url: env.ECHOSTAKE_URL, token: env.ECHOSTAKE_AGENT_TOKEN, adapters: [], maxStakeKes: 0 }).sites().catch(() => [])).find((b) => b.id === id)
      : undefined;
    const cfg = id ? loadSiteConfig(sites, id, hint ?? {}) : null;
    if (!id || !cfg) { console.error('Usage: npm run login -- <book>   (needs a complete sites/<book>.json, or a platform template for a bookmaker the website puts on a platform)'); process.exit(1); }
    await login(id, cfg.url, profiles);
    return;
  }
  if (process.argv[2] === 'reader-test') {
    const dir = join(ROOT, 'reader-samples');
    console.log('Reading page 1 of each Kenyan bookmaker once, from this computer...');
    for (const line of await readerTest(dir, process.argv.slice(3))) console.log(line);
    console.log(`What each site answered is in ${dir} (public odds only).`);
    return;
  }
  if (process.argv[2] === 'platforms') {
    const only = process.argv.slice(3);
    const connected = env.ECHOSTAKE_URL && env.ECHOSTAKE_AGENT_TOKEN
      ? new Agent({ url: env.ECHOSTAKE_URL, token: env.ECHOSTAKE_AGENT_TOKEN, adapters: [], maxStakeKes: 0 }) : null;
    const list = connected
      ? (await connected.sites()).filter((b) => b.url && (!only.length || only.includes(b.id))).map((b) => ({ id: b.id, url: b.url }))
      : rosterSites(only);
    console.log(`Reading the home page of ${list.length} bookmakers once, a few seconds apart, from this computer...`);
    const { prints, groups } = await scanSites(list);
    console.log('');
    for (const line of report(groups)) console.log(line);
    console.log(`\nFingerprints saved in ${savePrints(join(ROOT, 'platform-samples'), prints)} (how each site is built: no odds, no accounts).`);
    if (connected) {
      try {
        const r = await connected.sendPlatforms(prints);
        console.log(`Sent to the website: ${r.saved} bookmakers. Check the groups in Admin → Bet Bot → Platforms.`);
      } catch (e) { console.log(`Not sent to the website: ${(e as Error).message}`); }
    }
    console.log('A group is a suggestion: open the sites and check they really work the same before giving them one template.');
    return;
  }
  if (!env.ECHOSTAKE_URL || !env.ECHOSTAKE_AGENT_TOKEN) {
    console.error('Set ECHOSTAKE_URL and ECHOSTAKE_AGENT_TOKEN in apps/agent/.env (token: website → Bet Bot → Settings → Agents).');
    process.exit(1);
  }
  const adapters: Adapter[] = [];
  const agent = new Agent({ url: env.ECHOSTAKE_URL, token: env.ECHOSTAKE_AGENT_TOKEN, adapters, maxStakeKes: Number(env.AGENT_MAX_STAKE_KES ?? 500) });
  // Addresses and platforms from the website: a bookmaker with no site file can use its platform's template.
  const hints = new Map((await agent.sites().catch(() => [])).map((b) => [b.id, b]));
  for (const id of books) {
    if (env.AGENT_MOCK_ODDS) { adapters.push(mockAdapter(id, env.AGENT_MOCK_ODDS)); continue; }
    const cfg = loadSiteConfig(sites, id, hints.get(id) ?? {});
    if (cfg) adapters.push(await siteAdapter(id, cfg, profiles));
  }
  if (env.AGENT_MOCK_ODDS) console.warn('[agent] PRACTICE MODE (AGENT_MOCK_ODDS): odds come from a file and no bet is placed anywhere.');
  const hi = await agent.hello();
  console.log(`[agent] connected. Bookmakers: ${adapters.map((a) => a.id).join(', ') || 'none'}. Turned on at the site: ${hi.books.join(', ') || 'none'}.`);
  await agent.checkLogins(false).catch((e) => console.error('[agent] login check:', (e as Error).message));
  const readerSites = (env.AGENT_READERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const readers = readerSites.length ? startReaders({
    sites: readerSites, everyMs: Number(env.AGENT_READER_SECONDS || 60) * 1000, gapMs: Number(env.AGENT_READER_GAP_SECONDS || 6) * 1000,
    send: (bookId, site, fixtures, readAt) => agent.sendRound(bookId, site, fixtures, readAt),
  }) : null;
  if (readers) console.log(`[agent] reading public odds lists: ${readerSites.join(', ')}`);
  const oddsEvery = Number(env.AGENT_ODDS_EVERY_SECONDS ?? 15) * 1000;
  let lastOdds = 0;
  let stop = false;
  process.once('SIGINT', () => { stop = true; });
  process.once('SIGTERM', () => { stop = true; });
  while (!stop) {
    try {
      if (Date.now() - lastOdds > oddsEvery) { await agent.pushOdds(); lastOdds = Date.now(); }
      if (agent.loginCheckDue()) await agent.checkLogins(true);
      if (!(await agent.step())) await new Promise((r) => setTimeout(r, 3000));
    } catch (e) {
      console.error('[agent]', (e as Error).message);
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
  readers?.stop();
  for (const a of adapters) await a.close?.();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();
