// Readers in the agent: on a computer in Kenya, the agent reads the public odds lists of bookmakers that
// don't answer servers abroad (Betika, SportPesa, ...), one page every few seconds and a full round about once
// a minute, and sends each round to the site. An admin's agent feeds the prices every user sees; anyone
// else's feed only their own surebets.
//
// The readers are the server's (apps/api/src/services/multibook/readers.ts): they name themselves, never
// pretend to be a browser, and stop when a site rate-limits them or shows a bot check.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROBE_ONLY, READERS, READER_USER_AGENT, ReaderBlocked, readRound, resolveReader } from '../../api/src/services/multibook/readers.ts';
import type { CanonicalFixture } from './types.ts';

export interface ReaderLoopOptions {
  sites: string[]; everyMs: number; gapMs: number;
  send(bookId: string, site: string, fixtures: CanonicalFixture[], readAt: number): Promise<{ shared: boolean; matches: number }>;
  fetchImpl?: typeof fetch; log?: (s: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number;
  /** Tests: stop after this many rounds per site. */
  rounds?: number;
}

/** Runs each site's rounds until stop() is called. Returns stop(). */
export function startReaders(o: ReaderLoopOptions): { stop(): void; done: Promise<void> } {
  const log = o.log ?? console.log;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  let stopped = false;
  // "betika" reads Betika; "newbook=betika-platform:api.newbook.co.ke" reads a clone with the Betika template.
  const loop = async (entry: string) => {
    const eq = entry.indexOf('=');
    const bookId = eq > 0 ? entry.slice(0, eq).trim() : entry;
    const site = eq > 0 ? entry.slice(eq + 1).trim() : entry;
    const r = resolveReader(site);
    if (!r) { log(`[reader] ${site}: no reader called that (have: ${Object.keys(READERS).join(', ')}, or a template such as betika-platform:<odds API host>)`); return; }
    for (let round = 0; !stopped && (o.rounds === undefined || round < o.rounds); round++) {
      const start = now();
      let wait = 0;
      try {
        const res = await readRound(r, o.fetchImpl ?? fetch, o.gapMs, sleep);
        const sent = await o.send(bookId, site, res.fixtures as CanonicalFixture[], start);
        log(`[reader] ${bookId}: ${res.fixtures.length} matches in ${res.pages} pages, ${sent.shared ? 'shared with every user' : 'for your own surebets'}`);
        wait = Math.max(0, start + o.everyMs - now());
      } catch (e) {
        if (e instanceof ReaderBlocked) {
          log(`[reader] ${site}: ${e.message}. Leaving it alone for ${Math.round(e.retryMs / 60_000)} min.`);
          wait = e.retryMs;
        } else {
          log(`[reader] ${site}: ${(e as Error).message}`);
          wait = 60_000;
        }
      }
      if (!stopped && (o.rounds === undefined || round + 1 < o.rounds)) await sleep(wait);
    }
  };
  const done = Promise.all(o.sites.map(loop)).then(() => {});
  return { stop: () => { stopped = true; }, done };
}

/** `npm run reader:test`: reads page 1 of each reader once, says which work from this computer, and saves
 *  what each site answered in reader-samples/ (public odds only) so a reader can be fixed if its format is off. */
export async function readerTest(dir: string, only: string[], fetchImpl: typeof fetch = fetch): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  const sites = only.length ? only : [...Object.keys(READERS), ...Object.keys(PROBE_ONLY)];
  for (const site of sites) {
    const r = resolveReader(site) ?? undefined;
    const url = r?.url?.(1) ?? PROBE_ONLY[site];
    if (!url) { lines.push(`?  ${site}: unknown`); continue; }
    try {
      const resp = await fetchImpl(url, { headers: { 'user-agent': READER_USER_AGENT, accept: r ? 'application/json' : 'text/html' }, signal: AbortSignal.timeout(20_000) });
      const type = resp.headers.get('content-type') ?? '';
      const text = await resp.text();
      writeFileSync(join(dir, `${site}.txt`), `${resp.status} ${type}\n${url}\n\n${text.slice(0, 400_000)}`);
      const page = /attention required|just a moment|cf-chl|captcha|access denied/i.test(text.slice(0, 5000));
      if (!r) {
        lines.push(resp.ok && !page && text.length > 500
          ? `○  ${site}: the site answers from here (${Math.round(text.length / 1024)} KB): no reader written yet; send reader-samples/${site}.txt`
          : `⛔ ${site}: ${resp.ok ? (page ? 'a bot check' : 'an empty page') : `HTTP ${resp.status}`}: stays with the browser agent`);
        continue;
      }
      if (!resp.ok || page || !/json/i.test(type)) {
        lines.push(`⛔ ${site}: ${!resp.ok ? `HTTP ${resp.status}` : page ? 'a bot check' : `a ${type || 'non-JSON'} page instead of odds`}: stays with the browser agent`);
        continue;
      }
      const p = r.parse!(JSON.parse(text));
      const types = new Set(p.fixtures.flatMap((f) => f.markets.map((m) => m.type)));
      lines.push(p.fixtures.length
        ? `✅ ${site}: ${p.fixtures.length} matches on page 1 (${[...types].join(', ')})${p.total ? `, ${p.total} in all` : ''}`
        : `⚠️ ${site}: answered with data but no matches were understood (${p.count} items): send reader-samples/${site}.txt to fix the reader`);
    } catch (e) {
      lines.push(e instanceof ReaderBlocked ? `⛔ ${site}: ${e.message}` : `⛔ ${site}: ${(e as Error).message}`);
    }
  }
  return lines;
}
