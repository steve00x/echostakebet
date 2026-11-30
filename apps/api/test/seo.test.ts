import { describe, expect, it } from 'vitest';
import { one } from '../src/db.ts';
import { pageMeta, renderIndex } from '../src/lib/seo.ts';
import { makeApp } from './helpers.ts';

const TEMPLATE = `<html><head><title>EchoStake</title>
<meta name="description" content="old" />
<!-- og:start -->
<meta property="og:title" content="old" />
<!-- og:end -->
</head><body></body></html>`;

describe('link previews', () => {
  it('describes a match with its teams, competition and odds', async () => {
    const t = await makeApp();
    const m = one(t.db, "SELECT m.id, m.home, m.away FROM matches m JOIN markets mk ON mk.match_id = m.id AND mk.code = '1X2' WHERE m.status = 'upcoming' LIMIT 1")!;
    const meta = pageMeta(t.db, `/m/${m.id}?ref=wa`);
    expect(meta.title).toBe(`${m.home} vs ${m.away} | EchoStake`);
    expect(meta.description).toMatch(/EAT · Odds \d+\.\d\d \/ \d+\.\d\d \/ \d+\.\d\d\. Bet on EchoStake\.$/);
  });

  it('falls back to defaults for unknown pages and missing records', async () => {
    const t = await makeApp();
    expect(pageMeta(t.db, '/m/99999999').title).toContain('Sports, Live & Jackpots');
    expect(pageMeta(t.db, '/share/NOPE').title).toContain('Sports, Live & Jackpots');
    expect(pageMeta(t.db, '/crash').title).toBe('Crash | EchoStake');
    expect(pageMeta(t.db, '/jackpots').title).toMatch(/^KES [\d,]+ Jackpot \| EchoStake$/);
  });

  it('writes escaped tags with absolute URLs into the page', () => {
    const html = renderIndex(TEMPLATE, { title: 'A <b> & "C"', description: 'x' }, '/m/1', 'https://echostake.example');
    expect(html).toContain('<title>A &lt;b&gt; &amp; &quot;C&quot;</title>');
    expect(html).toContain('<meta property="og:image" content="https://echostake.example/og-default.png" />');
    expect(html).toContain('<meta property="og:url" content="https://echostake.example/m/1" />');
    expect(html).not.toContain('content="old"');
    expect(html.match(/name="description"/g)).toHaveLength(1);
  });
});
