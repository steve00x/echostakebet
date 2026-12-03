import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { config } from '../src/config.ts';

// A tiny web build in a temp folder stands in for apps/web/dist.
const dist = mkdtempSync(join(tmpdir(), 'es-dist-'));
mkdirSync(join(dist, 'assets'));
writeFileSync(join(dist, 'index.html'), '<!doctype html><html><head><title>EchoStake</title></head><body><div id="app"></div><script type="module" src="/assets/index-old.js"></script></body></html>');
writeFileSync(join(dist, 'assets', 'index-old.js'), 'console.log("old")');
const prev = config.webDist;
(config as { webDist: string }).webDist = relative(process.cwd(), dist);
const { makeApp } = await import('./helpers.ts');
afterAll(() => {
  (config as { webDist: string }).webDist = prev;
  rmSync(dist, { recursive: true, force: true });
});

describe('serving the web app', () => {
  it('serves files from a build made after start-up, 404s missing files, and pages get the app', async () => {
    const t = await makeApp();
    // A new release lands while the server keeps running.
    writeFileSync(join(dist, 'assets', 'index-new.js'), 'console.log("new")');
    const fresh = await t.app.inject({ url: '/assets/index-new.js' });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.headers['content-type']).toContain('javascript');
    expect(fresh.headers['cache-control']).toContain('immutable');
    // Missing build files are a real 404, never the HTML page in their place.
    const gone = await t.app.inject({ url: '/assets/index-deleted.js' });
    expect(gone.statusCode).toBe(404);
    expect(gone.headers['content-type']).not.toContain('html');
    // Pages, including the home page, get the app.
    for (const url of ['/', '/casino?game=wheel', '/account/deposit']) {
      const r = await t.app.inject({ url });
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toContain('text/html');
      expect(r.body).toContain('id="app"');
    }
    // The page may show files the app loaded itself (chat photos, voice notes, your own photo).
    const csp = String((await t.app.inject({ url: '/' })).headers['content-security-policy']);
    expect(csp).toMatch(/img-src [^;]*blob:/);
    expect(csp).toMatch(/media-src [^;]*blob:/);
    // The API is unaffected.
    expect((await t.app.inject({ url: '/api/v1/config' })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/v1/nope' })).statusCode).toBe(404);
  });
});
