// Platforms: bookmakers built on the same betting software, recognised from their home pages and covered by
// shared templates (readers here, bet-slip settings in the agent). Nothing here reaches a real site.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent } from '../../agent/src/agent.ts';
import { loadSiteConfig } from '../../agent/src/adapters/site.ts';
import { report, scanSites } from '../../agent/src/platforms.ts';
import { startReaders } from '../../agent/src/readers.ts';
import { run } from '../src/db.ts';
import { fingerprint, groupPlatforms, platformReport, scanPlatforms, siteDomain } from '../src/services/multibook/platforms.ts';
import { READER_USER_AGENT, resolveReader } from '../src/services/multibook/readers.ts';
import { makeApp, registerUser } from './helpers.ts';

// Two sites on one made-up platform (same CDN, same asset layout with different build hashes, same odds API
// path on their own domain) and one built differently. Google Fonts and analytics are on all three.
const platformPage = (brand: string, hash: string) => `<!doctype html><html><head>
<link rel="stylesheet" href="https://cdn.betplatform.net/sb/v3/theme/core.${hash}.css">
<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">
<script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>
<script src="https://cdn.betplatform.net/sb/v3/app/vendor.${hash}.js"></script>
<script src="https://cdn.betplatform.net/sb/v3/app/main.${hash}.js"></script>
<script src="/static/js/brand-${brand}.js"></script>
<script>window.CFG={api:"https://api.${brand}.co.ke/api/v2/sportsbook/events"}</script>
</head><body><h1>${brand}</h1>${'<p>odds</p>'.repeat(40)}</body></html>`;
const otherPage = `<!doctype html><html><head>
<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">
<script src="https://www.googletagmanager.com/gtag/js?id=G-2"></script>
<script src="https://assets.othersoft.io/build/runtime.9f8e7d6c.js"></script>
<script src="/_next/static/chunks/main-1a2b3c4d5e.js"></script>
<script id="__NEXT_DATA__">{}</script>
</head><body>${'<p>other</p>'.repeat(40)}</body></html>`;

const pageFetch = (pages: Record<string, string | number>) => vi.fn(async (url: string | URL) => {
  const u = String(url);
  const page = pages[u];
  if (page === undefined) return new Response('not found', { status: 404 });
  if (typeof page === 'number') return new Response('no', { status: page });
  return new Response(page, { status: 200, headers: { 'content-type': 'text/html', server: 'nginx' } });
}) as unknown as typeof fetch & { mock: { calls: unknown[][] } };

describe('platform fingerprints', () => {
  it('groups sites built on the same platform and leaves out generic hosts and build hashes', () => {
    const a = fingerprint('alpha', 'https://www.alphabet.co.ke/', platformPage('alphabet', 'a1b2c3d4e5'));
    const b = fingerprint('beta', 'https://betaplay.co.ke/', platformPage('betaplay', '0f9e8d7c6b'));
    const c = fingerprint('other', 'https://www.othersite.com/', otherPage);
    expect(a.features).toContain('host:cdn.betplatform.net');
    expect(a.features).toContain('asset:cdn.betplatform.net/sb/v3/app/main.js');
    expect(a.features).toContain('api:{self}/api/v2/sportsbook/events');
    expect(a.features.some((f) => /google|a1b2c3/.test(f))).toBe(false);
    expect(c.info).toContain('Next.js');

    const groups = groupPlatforms([a, b, c]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.sites).toEqual(['alpha', 'beta']);
    expect(groups[0]!.shared).toEqual(expect.arrayContaining(['host:cdn.betplatform.net', 'api:{self}/api/v2/sportsbook/events']));
    expect(groups[0]!.similarity).toBeGreaterThan(0.5);
    expect(siteDomain('www.ke.sportpesa.com')).toBe('sportpesa.com');
    expect(siteDomain('api.betika.co.ke')).toBe('betika.co.ke');
  });
});

describe('reader templates', () => {
  it('points a known reader format at another site, and refuses addresses that are not a public host', () => {
    const r = resolveReader('betika-platform:api.newbook.co.ke')!;
    expect(r.url!(2)).toMatch(/^https:\/\/api\.newbook\.co\.ke\/v1\/uo\/matches\?page=2&/);
    expect(resolveReader('sportpesa-platform:www.clone.co.ke')!.url!(1)).toMatch(/^https:\/\/www\.clone\.co\.ke\/api\/upcoming\/games\?/);
    expect(resolveReader('sportybet-platform:ng')!.url!(1)).toContain('/api/ng/factsCenter/');
    expect(resolveReader('sportybet')).not.toBeNull();
    for (const bad of ['betika-platform:localhost', 'betika-platform:127.0.0.1', 'betika-platform:10.0.0.5', 'betika-platform:api.x.internal',
      'betika-platform:', 'sportybet-platform:nga', 'nope:api.x.co.ke', 'toString:x', 'betika-platform:http://x.co.ke/']) {
      expect(resolveReader(bad), bad).toBeNull();
    }
  });
});

describe('platforms on the website', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('scans home pages politely, keeps an agent\'s result when this server is refused, and reports groups', async () => {
    const t = await makeApp();
    run(t.db, "UPDATE mb_books SET url = 'https://www.alphabet.co.ke/' WHERE id = 'kwikbet'");
    run(t.db, "UPDATE mb_books SET url = 'https://betaplay.co.ke/' WHERE id = 'bangbet'");
    run(t.db, "UPDATE mb_books SET url = 'https://www.othersite.com/' WHERE id = 'betlion'");
    const f = pageFetch({ 'https://www.alphabet.co.ke/': platformPage('alphabet', 'a1b2c3d4e5'), 'https://betaplay.co.ke/': platformPage('betaplay', '99887766aa'),
      'https://www.othersite.com/': otherPage });
    const slept: number[] = [];
    const out = await scanPlatforms(t.db, { fetchImpl: f, only: ['kwikbet', 'bangbet', 'betlion'], gapMs: 2500, sleep: async (ms) => { slept.push(ms); } });
    expect(out.map((p) => p.status)).toEqual(['ok', 'ok', 'ok']);
    expect(slept).toEqual([2500, 2500]);
    const init = (f.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(init['user-agent']).toBe(READER_USER_AGENT);

    let rep = platformReport(t.db);
    expect(rep.groups).toHaveLength(1);
    expect(rep.groups[0]).toMatchObject({ sites: ['bangbet', 'kwikbet'], platform: null });

    // Refused from here on a later scan: what was found before stays.
    await scanPlatforms(t.db, { fetchImpl: pageFetch({ 'https://www.alphabet.co.ke/': 403 }), only: ['kwikbet'], sleep: async () => {} });
    expect(platformReport(t.db).prints.find((p) => p.bookId === 'kwikbet')!.status).toBe('ok');
    // A site that refuses and was never read is kept as refused, with the reason.
    run(t.db, "UPDATE mb_books SET url = 'https://www.refuses.co.ke/' WHERE id = 'betfalme'");
    await scanPlatforms(t.db, { fetchImpl: pageFetch({ 'https://www.refuses.co.ke/': 403 }), only: ['betfalme'], sleep: async () => {} });
    expect(platformReport(t.db).prints.find((p) => p.bookId === 'betfalme')).toMatchObject({ status: 'blocked', note: expect.stringContaining('HTTP 403') });

    run(t.db, "UPDATE mb_books SET platform = 'betplatform' WHERE id = 'kwikbet'");
    rep = platformReport(t.db);
    expect(rep.groups[0]!.platform).toBe('betplatform');
    expect(rep.platforms).toEqual([{ name: 'betplatform', books: ['kwikbet'] }]);
  });

  it('lets admins confirm platforms, add clone bookmakers with a template reader, and start a scan', async () => {
    const t = await makeApp();
    const admin = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", admin.userId);
    const user = await registerUser(t, '0711111111');
    const as = (tok: string) => (method: string, url: string, payload?: unknown) =>
      t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${tok}` }, payload: payload as object });
    const api = as(admin.token);

    expect((await as(user.token)('GET', '/admin/bot/platforms')).statusCode).toBe(403);
    const view = (await api('GET', '/admin/bot/platforms')).json();
    expect(view.templates.map((x: { id: string }) => x.id)).toEqual(['betika-platform', 'sportpesa-platform', 'sportybet-platform']);
    expect(view.scanning).toBe(false);

    expect((await api('PUT', '/admin/bot/books/kwikbet', { platform: 'betplatform' })).json().book.platform).toBe('betplatform');
    expect((await api('PUT', '/admin/bot/books/kwikbet', { platform: 'Bad Name!' })).statusCode).toBe(400);

    const added = await api('POST', '/admin/bot/books', {
      id: 'newbook', name: 'NewBook', url: 'https://www.newbook.co.ke/', platform: 'betplatform',
      sources: [{ type: 'reader', site: 'betika-platform:api.newbook.co.ke' }, { type: 'agent' }],
    });
    expect(added.statusCode).toBe(200);
    expect(added.json().book).toMatchObject({ id: 'newbook', role: 'betting', tier: 2, platform: 'betplatform', available: true });
    expect((await api('POST', '/admin/bot/books', { id: 'newbook', name: 'Again', url: 'https://x.co.ke/' })).statusCode).toBe(409);
    expect((await api('POST', '/admin/bot/books', { id: 'x2', name: 'X', url: 'http://x.co.ke/' })).statusCode).toBe(400);
    expect((await api('POST', '/admin/bot/books', { id: 'x3', name: 'X', url: 'https://x.co.ke/', sources: [{ type: 'reader', site: 'betika-platform:localhost' }] })).statusCode).toBe(400);
    expect((await api('PUT', '/admin/bot/books/newbook', { sources: [{ type: 'reader', site: 'betika-platform:127.0.0.1' }] })).statusCode).toBe(400);
    // Users can now choose it.
    expect((await as(user.token)('GET', '/bot')).json().books.some((b: { id: string }) => b.id === 'newbook')).toBe(true);
    expect(platformReport(t.db).platforms).toEqual([{ name: 'betplatform', books: ['kwikbet', 'newbook'] }]);

    // A scan runs in the background, one at a time.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async () => { await gate; return new Response('<html>' + 'x'.repeat(400) + '</html>', { status: 200, headers: { 'content-type': 'text/html' } }); }));
    expect((await api('POST', '/admin/bot/platforms/scan', { books: ['newbook'] })).json()).toEqual({ started: true, scanning: true });
    expect((await api('POST', '/admin/bot/platforms/scan', {})).json()).toEqual({ started: false, scanning: true });
    expect((await api('GET', '/admin/bot/platforms')).json().scanning).toBe(true);
    release();
    await vi.waitFor(async () => expect((await api('GET', '/admin/bot/platforms')).json().scanning).toBe(false));
    expect(platformReport(t.db).prints.map((p) => p.bookId)).toEqual(['newbook']);
  });
});

describe('platforms in the agent', () => {
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), 'sites-'));
    mkdirSync(join(d, 'platforms'));
    return d;
  };
  const full = {
    loggedIn: '.balance', search: 'input.search', searchResult: '.result a', outcome: "[data-m='{market}'] [data-o='{outcome}']", price: '.odd',
    stakeInput: 'input.stake', placeButton: 'button.place', confirmation: '.done', reference: '.ref', balance: '.balance',
  };

  it('builds a bookmaker\'s settings from its platform template, with what differs in its own file', () => {
    const d = dir();
    writeFileSync(join(d, 'platforms', 'betplatform.json'), JSON.stringify({ ...full, confirmation: "a[href^='{base}/bets/']" }));
    writeFileSync(join(d, 'platforms', 'betplatform-v2.json'), JSON.stringify({ extends: 'betplatform', placeButton: 'button.place-v2' }));
    writeFileSync(join(d, 'alpha.json'), JSON.stringify({ extends: 'betplatform', url: 'https://www.alphabet.co.ke/en', balance: '#bal' }));
    writeFileSync(join(d, 'beta.json'), JSON.stringify({ extends: 'betplatform-v2', url: 'https://betaplay.co.ke/' }));
    writeFileSync(join(d, 'loop.json'), JSON.stringify({ extends: 'l1', url: 'https://x.co.ke/' }));
    writeFileSync(join(d, 'platforms', 'l1.json'), JSON.stringify({ extends: 'l2' }));
    writeFileSync(join(d, 'platforms', 'l2.json'), JSON.stringify({ extends: 'l1' }));
    writeFileSync(join(d, 'missing.json'), JSON.stringify({ extends: 'nothere', url: 'https://x.co.ke/' }));
    writeFileSync(join(d, 'platforms', 'half.json'), JSON.stringify({ ...full, stakeInput: 'TODO' }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(loadSiteConfig(d, 'alpha')).toMatchObject({ url: 'https://www.alphabet.co.ke/en', balance: '#bal', stakeInput: 'input.stake',
      confirmation: "a[href^='https://www.alphabet.co.ke/bets/']" });
    expect(loadSiteConfig(d, 'beta')).toMatchObject({ placeButton: 'button.place-v2', stakeInput: 'input.stake' });
    // No file of its own: the website says it is on the platform, and gives its address.
    expect(loadSiteConfig(d, 'gamma', { url: 'https://gammabet.co.ke/', platform: 'betplatform' })).toMatchObject({ url: 'https://gammabet.co.ke/', price: '.odd' });
    expect(loadSiteConfig(d, 'gamma')).toBeNull();
    expect(loadSiteConfig(d, 'gamma', { url: 'https://gammabet.co.ke/', platform: 'unknown' })).toBeNull();
    expect(loadSiteConfig(d, 'delta', { url: 'https://d.co.ke/', platform: 'half' })).toBeNull();
    expect(loadSiteConfig(d, 'loop')).toBeNull();
    expect(loadSiteConfig(d, 'missing')).toBeNull();
    expect(loadSiteConfig(d, 'evil', { url: 'https://e.co.ke/', platform: '../alpha' })).toBeNull();
    const said = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(said).toMatch(/delta: platforms\/half\.json .* is missing stakeInput/);
    expect(said).toMatch(/loop: .*loop/);
    expect(said).toMatch(/missing: .*no sites\/platforms\/nothere\.json/);
    warn.mockRestore();
  });

  it('reads a clone with a template reader under its own bookmaker id, and scans sites for platforms', async () => {
    const urls: string[] = [];
    const f = (async (url: string | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ data: [], meta: { total: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const sent: string[] = [];
    const r = startReaders({ sites: ['newbook=betika-platform:api.newbook.co.ke'], everyMs: 1, gapMs: 1, rounds: 1, fetchImpl: f, log: () => {}, sleep: async () => {},
      send: async (bookId, site) => { sent.push(`${bookId} ${site}`); return { shared: true, matches: 0 }; } });
    await r.done;
    expect(urls[0]).toMatch(/^https:\/\/api\.newbook\.co\.ke\/v1\/uo\/matches/);
    expect(sent).toEqual(['newbook betika-platform:api.newbook.co.ke']);

    const pages = pageFetch({ 'https://a.co.ke/': platformPage('aaa', '1234567890'), 'https://b.co.ke/': platformPage('bbb', 'abcdef1234'), 'https://c.co.ke/': 403 });
    const { prints, groups } = await scanSites([{ id: 'a', url: 'https://a.co.ke/' }, { id: 'b', url: 'https://b.co.ke/' }, { id: 'c', url: 'https://c.co.ke/' }],
      { fetchImpl: pages, sleep: async () => {}, log: () => {} });
    expect(prints.map((p) => p.status)).toEqual(['ok', 'ok', 'blocked']);
    expect(groups.map((g) => g.sites)).toEqual([['a', 'b']]);
    expect(report(groups)[0]).toMatch(/^Group 1: a, b/);
  });

  it('sends fingerprints to the website from an admin\'s agent only, and gives agents each bookmaker\'s platform', async () => {
    const t = await makeApp();
    const admin = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", admin.userId);
    const user = await registerUser(t, '0711111111');
    run(t.db, "UPDATE mb_books SET platform = 'betplatform' WHERE id = 'kwikbet'");
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const agentFor = async (tok: string) => {
      const { token } = (await t.app.inject({ method: 'POST', url: '/api/v1/bot/agents', headers: { authorization: `Bearer ${tok}` }, payload: { name: 'pc' } })).json();
      return new Agent({ url: 'http://site.test', token, adapters: [], maxStakeKes: 0, fetchImpl, log: () => {} });
    };
    const mine = await agentFor(admin.token);
    const theirs = await agentFor(user.token);

    expect((await theirs.sites()).find((b) => b.id === 'kwikbet')).toMatchObject({ platform: 'betplatform', url: 'https://www.kwikbet.co.ke/' });
    const print = { bookId: 'sportpesa', url: 'https://www.ke.sportpesa.com/', status: 'ok', note: '90 KB', features: ['host:cdn.x.net'], info: [] };
    await expect(theirs.sendPlatforms([print])).rejects.toThrow(/admin/);
    expect(await mine.sendPlatforms([print, { ...print, bookId: 'nobook' }])).toEqual({ ok: true, saved: 1 });
    expect(platformReport(t.db).prints).toMatchObject([{ bookId: 'sportpesa', source: 'agent', status: 'ok', features: ['host:cdn.x.net'] }]);
  });
});
