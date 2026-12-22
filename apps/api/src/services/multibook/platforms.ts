// Platforms: many bookmakers rent the same betting software and only change the name, colours and logo
// ("white-label" or "clone" sites). Sites on one platform share their page layout, bet slip and odds list,
// so one template (bet-slip settings in the agent, a reader here) can cover all of them.
//
// This file recognises them from what any visitor's browser gets: each site's home page is read once
// (with the reader's honest name) and reduced to a fingerprint of how it is built:
//  - the outside hosts its scripts, styles and fonts come from (generic ones such as Google Fonts or
//    analytics left out),
//  - the shape of those asset paths, with build hashes taken out (".../core/core.5361234c58.js" → ".../core/core.js"),
//  - addresses of its odds data that look like an API, with the site's own domain replaced by {self},
//  - a <meta name="generator"> if there is one, and the web server / framework headers.
// Sites are grouped when their fingerprints overlap enough. Nothing is guessed: a group is only a
// suggestion to check, with the shared features listed as the evidence.

import { all, run, type DB } from '../../db.ts';
import { READER_USER_AGENT } from './readers.ts';
import { listBooks } from './roster.ts';

export interface Fingerprint { id: string; host: string; features: string[]; info: string[] }
export interface PlatformGroup { sites: string[]; shared: string[]; similarity: number }

// Hosts nearly every site uses: they say nothing about the platform.
const GENERIC = /(^|\.)(googleapis|gstatic|googletagmanager|google-analytics|google|doubleclick|facebook|fbcdn|cloudflareinsights|jsdelivr|cdnjs|unpkg|hotjar|clarity|tiktok|twitter|x|youtube|jquery|bootstrapcdn|fontawesome|intercom|zendesk|tawk|livechatinc|onesignal|sentry|newrelic|nr-data|segment|mixpanel|bugsnag|recaptcha)\.(com|net|io|org|ms|to)$/i;

/** The registered part of a host ("www.ke.sportpesa.com" → "sportpesa.com", "betika.co.ke" → "betika.co.ke"). */
export function siteDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^\.+|\.+$/g, '').split('.');
  const second = new Set(['co', 'com', 'net', 'org', 'ac', 'or', 'go', 'bet']);
  const n = parts.length >= 3 && second.has(parts[parts.length - 2]!) && parts[parts.length - 1]!.length === 2 ? 3 : 2;
  return parts.slice(-n).join('.');
}

const stripHash = (p: string) => p
  .replace(/[?#].*$/, '')
  .replace(/([./_-])[0-9a-f]{6,}(?=[./_-]|$)/gi, '$1')
  .replace(/\.{2,}/g, '.').replace(/\/{2,}/g, '/').replace(/[._-]+(?=\.[a-z0-9]+$)/i, '')
  .replace(/\.$/, '');

/** A site's fingerprint, from its home page and response headers. */
export function fingerprint(id: string, pageUrl: string, html: string, headers: Record<string, string> = {}): Fingerprint {
  const own = siteDomain(new URL(pageUrl).hostname);
  const features = new Set<string>();
  const info: string[] = [];
  const assets = [...html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]!);
  for (const raw of assets) {
    let u: URL;
    try { u = new URL(raw, pageUrl); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    const host = u.hostname.toLowerCase();
    if (GENERIC.test(host)) continue;
    const isOwn = siteDomain(host) === own;
    // Links to other pages of a site (not assets) say little: keep files only.
    if (!/\.(js|mjs|css|woff2?|ttf|svg|png|webp|ico)$/i.test(u.pathname) && !/\/(static|assets|_next|build|dist|js|css)\//i.test(u.pathname)) continue;
    if (!isOwn) features.add(`host:${host}`);
    const shape = stripHash(u.pathname).split('/').slice(0, 8).join('/');
    features.add(`asset:${isOwn ? '{self}' : host}${shape}`);
  }
  for (const m of html.matchAll(/https?:\/\/([a-z0-9.-]+)(\/(?:api|v\d|rest|graphql|feed|sportsbook|services?)\/[a-z0-9/_-]{0,40})/gi)) {
    const host = m[1]!.toLowerCase();
    if (GENERIC.test(host)) continue;
    const path = m[2]!.replace(/\/\d+(?=\/|$)/g, '/{n}').replace(/\/+$/, '');
    features.add(`api:${siteDomain(host) === own ? '{self}' : host}${path}`);
  }
  const gen = /<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1];
  if (gen) features.add(`generator:${gen.toLowerCase().replace(/[\d.]+/g, '').trim()}`);
  const powered = headers['x-powered-by'];
  if (powered) features.add(`powered-by:${powered.toLowerCase().replace(/[\d.]+/g, '').trim()}`);
  // Common frameworks: shown, but not used to group (thousands of unrelated sites use them).
  if (/__NEXT_DATA__|\/_next\//.test(html)) info.push('Next.js');
  if (/__NUXT__|id=["']__nuxt["']/.test(html)) info.push('Nuxt');
  if (/ng-version=/.test(html)) info.push('Angular');
  if (headers.server) info.push(`server: ${headers.server}`);
  return { id, host: new URL(pageUrl).hostname, features: [...features].sort(), info };
}

const jaccard = (a: Set<string>, b: Set<string>) => {
  let same = 0;
  for (const x of a) if (b.has(x)) same += 1;
  const union = a.size + b.size - same;
  return { same, score: union ? same / union : 0 };
};

/**
 * Groups sites built on the same platform: two sites are linked when they share at least `minShared`
 * features and `minSimilarity` of all their features; groups are the linked sets.
 */
export function groupPlatforms(prints: Fingerprint[], o: { minShared?: number; minSimilarity?: number } = {}): PlatformGroup[] {
  const minShared = o.minShared ?? 3;
  const minSim = o.minSimilarity ?? 0.3;
  const sets = prints.map((p) => new Set(p.features));
  const parent = prints.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const scores: number[] = [];
  for (let i = 0; i < prints.length; i++) {
    for (let j = i + 1; j < prints.length; j++) {
      const { same, score } = jaccard(sets[i]!, sets[j]!);
      if (same >= minShared && score >= minSim) { parent[find(i)] = find(j); scores.push(score); }
    }
  }
  const groups = new Map<number, number[]>();
  prints.forEach((_, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(i); });
  const out: PlatformGroup[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const shared = [...sets[members[0]!]!].filter((f) => members.every((m) => sets[m]!.has(f)));
    let sim = 0; let n = 0;
    for (let a = 0; a < members.length; a++) for (let b = a + 1; b < members.length; b++) { sim += jaccard(sets[members[a]!]!, sets[members[b]!]!).score; n += 1; }
    out.push({ sites: members.map((m) => prints[m]!.id).sort(), shared: shared.sort(), similarity: Math.round((sim / n) * 100) / 100 });
  }
  return out.sort((a, b) => b.sites.length - a.sites.length || b.similarity - a.similarity);
}

// ---- reading home pages and keeping the results ------------------------------------------------------

export type PageStatus = 'ok' | 'blocked' | 'error';
export interface PageRead { status: PageStatus; note: string; html: string; headers: Record<string, string>; url: string }

const BOT_CHECK = /attention required|just a moment|cf-chl|captcha|access denied|are you a robot|verify you are human/i;

/** One home page, read the way the readers read: honest name, no browser, nothing pushed past a bot check. */
export async function readHomePage(fetchImpl: typeof fetch, url: string): Promise<PageRead> {
  try {
    const resp = await fetchImpl(url, { headers: { 'user-agent': READER_USER_AGENT, accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    const headers: Record<string, string> = {};
    for (const k of ['server', 'x-powered-by', 'content-type']) { const v = resp.headers.get(k); if (v) headers[k] = v.slice(0, 80); }
    const finalUrl = resp.url || url;
    if (resp.status === 403 || resp.status === 429 || resp.status === 401) return { status: 'blocked', note: `HTTP ${resp.status}: refused here (a bot check, or not reachable from this country)`, html: '', headers, url: finalUrl };
    if (!resp.ok) return { status: 'error', note: `HTTP ${resp.status}`, html: '', headers, url: finalUrl };
    const html = (await resp.text()).slice(0, 2_000_000);
    if (BOT_CHECK.test(html.slice(0, 8000)) && html.length < 60_000) return { status: 'blocked', note: 'answered with a bot check', html: '', headers, url: finalUrl };
    if (html.length < 300) return { status: 'error', note: 'an empty page', html: '', headers, url: finalUrl };
    return { status: 'ok', note: `${Math.round(html.length / 1024)} KB`, html, headers, url: finalUrl };
  } catch (e) {
    return { status: 'error', note: (e as Error).message.slice(0, 120), html: '', headers: {}, url };
  }
}

export interface StoredPrint { bookId: string; url: string; status: PageStatus; note: string; features: string[]; info: string[]; source: 'server' | 'agent'; readAt: number }

export function savePrint(db: DB, p: StoredPrint): void {
  run(db, 'INSERT OR REPLACE INTO mb_platform_prints (book_id, url, status, features, info, source, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    p.bookId, p.url.slice(0, 200), `${p.status}${p.note ? `|${p.note.slice(0, 160)}` : ''}`, JSON.stringify(p.features.slice(0, 400)), JSON.stringify(p.info.slice(0, 20)), p.source, p.readAt);
}

export function loadPrints(db: DB): StoredPrint[] {
  return all(db, 'SELECT * FROM mb_platform_prints ORDER BY book_id').map((r) => {
    const [status, ...note] = String(r.status).split('|');
    return { bookId: String(r.book_id), url: String(r.url), status: status as PageStatus, note: note.join('|'), features: JSON.parse(String(r.features)) as string[],
      info: JSON.parse(String(r.info)) as string[], source: r.source as 'server' | 'agent', readAt: Number(r.read_at) };
  });
}

/** Reads the home page of every betting bookmaker with a website, a few seconds apart, and keeps each fingerprint. */
export async function scanPlatforms(db: DB, o: { fetchImpl?: typeof fetch; gapMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number; only?: string[] } = {}) {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const books = listBooks(db).filter((b) => b.role === 'betting' && b.url && (!o.only || o.only.includes(b.id)));
  const out: StoredPrint[] = [];
  for (const [i, b] of books.entries()) {
    if (i > 0) await sleep(o.gapMs ?? 3000);
    const page = await readHomePage(o.fetchImpl ?? fetch, b.url);
    const fp = page.status === 'ok' ? fingerprint(b.id, page.url, page.html, page.headers) : { features: [], info: [] };
    const p: StoredPrint = { bookId: b.id, url: page.url, status: page.status, note: page.note, features: fp.features, info: fp.info, source: 'server', readAt: now() };
    // A site that only answers from Kenya keeps what an agent there found, rather than a refusal from here.
    const prev = loadPrints(db).find((x) => x.bookId === b.id);
    if (p.status !== 'ok' && prev?.status === 'ok') { out.push(prev); continue; }
    savePrint(db, p);
    out.push(p);
  }
  return out;
}

export interface PlatformReport {
  prints: StoredPrint[];
  /** Sites that look built alike: suggestions to check, with the shared features as evidence. */
  groups: (PlatformGroup & { platform: string | null })[];
  /** Platforms admins have confirmed, and their bookmakers. */
  platforms: { name: string; books: string[] }[];
}

export function platformReport(db: DB): PlatformReport {
  const prints = loadPrints(db);
  const books = listBooks(db);
  const ok = prints.filter((p) => p.status === 'ok' && p.features.length);
  const groups = groupPlatforms(ok.map((p) => ({ id: p.bookId, host: p.url, features: p.features, info: p.info }))).map((g) => {
    const named = [...new Set(g.sites.map((s) => books.find((b) => b.id === s)?.platform).filter((x): x is string => !!x))];
    return { ...g, platform: named.length === 1 ? named[0]! : null };
  });
  const byName = new Map<string, string[]>();
  for (const b of books) if (b.platform) (byName.get(b.platform) ?? byName.set(b.platform, []).get(b.platform)!).push(b.id);
  return { prints, groups, platforms: [...byName].map(([name, ids]) => ({ name, books: ids })).sort((a, b) => b.books.length - a.books.length) };
}
