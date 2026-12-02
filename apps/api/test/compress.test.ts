import { describe, expect, it } from 'vitest';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { makeApp } from './helpers.ts';

describe('response compression', () => {
  it('compresses JSON with brotli or gzip, and the content is unchanged', async () => {
    const t = await makeApp();
    const plain = await t.app.inject({ url: '/api/v1/matches?tab=highlights' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    const raw = plain.body;
    expect(raw.length).toBeGreaterThan(1024);

    const br = await t.app.inject({ url: '/api/v1/matches?tab=highlights', headers: { 'accept-encoding': 'gzip, deflate, br' } });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toMatch(/accept-encoding/i);
    expect(brotliDecompressSync(br.rawPayload).toString()).toBe(raw);
    expect(br.rawPayload.length).toBeLessThan(raw.length / 2);

    const gz = await t.app.inject({ url: '/api/v1/matches?tab=highlights', headers: { 'accept-encoding': 'gzip' } });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.rawPayload).toString()).toBe(raw);
  });

  it('leaves tiny responses alone', async () => {
    const t = await makeApp();
    const r = await t.app.inject({ url: '/api/v1/health', headers: { 'accept-encoding': 'br' } });
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.json().ok).toBe(true);
  });
});
