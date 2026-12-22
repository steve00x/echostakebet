// `npm run platforms`: from a computer in Kenya, reads each bookmaker's home page once (with the readers'
// honest name, no browser, nothing pushed past a bot check), and says which ones look built on the same
// betting platform. With an admin's agent token it also sends the fingerprints to the website
// (Admin → Bet Bot → Platforms), where sites that refuse servers abroad then show up too.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprint, groupPlatforms, readHomePage, type Fingerprint, type PageStatus } from '../../api/src/services/multibook/platforms.ts';
import { ROSTER } from '../../api/src/services/multibook/roster.ts';

export interface SiteToScan { id: string; url: string }
export interface ScannedPrint { bookId: string; url: string; status: PageStatus; note: string; features: string[]; info: string[] }

export async function scanSites(sites: SiteToScan[], o: { fetchImpl?: typeof fetch; gapMs?: number; sleep?: (ms: number) => Promise<void>; log?: (s: string) => void } = {}) {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = o.log ?? console.log;
  const prints: ScannedPrint[] = [];
  for (const [i, s] of sites.entries()) {
    if (i > 0) await sleep(o.gapMs ?? 3000);
    const page = await readHomePage(o.fetchImpl ?? fetch, s.url);
    const fp = page.status === 'ok' ? fingerprint(s.id, page.url, page.html, page.headers) : { features: [], info: [] };
    prints.push({ bookId: s.id, url: page.url, status: page.status, note: page.note, features: fp.features, info: fp.info });
    log(`${page.status === 'ok' ? '✅' : '⛔'} ${s.id}: ${page.note}${page.status === 'ok' ? `, ${fp.features.length} features` : ''}`);
  }
  const groups = groupPlatforms(prints.filter((p) => p.status === 'ok').map((p): Fingerprint => ({ id: p.bookId, host: p.url, features: p.features, info: p.info })));
  return { prints, groups };
}

export function report(groups: ReturnType<typeof groupPlatforms>): string[] {
  if (!groups.length) return ['No two sites look built the same way.'];
  return groups.flatMap((g, i) => [
    `Group ${i + 1}: ${g.sites.join(', ')} (similarity ${Math.round(g.similarity * 100)}%). Shared:`,
    ...g.shared.slice(0, 8).map((f) => `   ${f}`),
    ...(g.shared.length > 8 ? [`   ... and ${g.shared.length - 8} more`] : []),
  ]);
}

/** The sites to scan: the website's list when connected, else the built-in roster. */
export function rosterSites(only: string[]): SiteToScan[] {
  return ROSTER.filter((b) => b.role === 'betting' && b.url && (!only.length || only.includes(b.id))).map((b) => ({ id: b.id, url: b.url }));
}

export function savePrints(dir: string, prints: ScannedPrint[]): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `platforms-${new Date().toISOString().slice(0, 10)}.json`);
  writeFileSync(file, JSON.stringify(prints, null, 1));
  return file;
}
