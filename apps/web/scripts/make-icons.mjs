// Renders the PWA / social icons from public/favicon.svg with Playwright's Chromium.
// Run from the repo root: node apps/web/scripts/make-icons.mjs
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pub = fileURLToPath(new URL('../public/', import.meta.url));
const svg = readFileSync(`${pub}favicon.svg`, 'utf8');
const b64 = Buffer.from(svg).toString('base64');

// [file, size, inset fraction, background]. Maskable icons keep the logo in the 80% safe zone.
const ICONS = [
  ['icon-192.png', 192, 0, 'transparent'],
  ['icon-512.png', 512, 0, 'transparent'],
  ['icon-maskable-512.png', 512, 0.14, '#0f0c17'],
  ['apple-touch-icon.png', 180, 0.08, '#0f0c17'],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, inset, bg] of ICONS) {
  await page.setViewportSize({ width: size, height: size });
  const pad = Math.round(size * inset);
  await page.setContent(
    `<html><body style="margin:0;background:${bg};width:${size}px;height:${size}px;display:grid;place-items:center">
       <img src="data:image/svg+xml;base64,${b64}" style="width:${size - pad * 2}px;height:${size - pad * 2}px" /></body></html>`,
  );
  await page.screenshot({ path: `${pub}${file}`, omitBackground: bg === 'transparent' });
  console.log('wrote', file);
}

// Social share card (1200×630) used for link previews.
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<html><body style="margin:0;width:1200px;height:630px;font-family:system-ui,sans-serif;color:#fff;
  background:radial-gradient(900px 500px at 0% 100%,rgba(255,90,78,.35),transparent 60%),radial-gradient(700px 500px at 100% 0%,rgba(124,92,255,.35),transparent 60%),#0f0c17;
  display:flex;flex-direction:column;justify-content:center;padding:0 90px;box-sizing:border-box">
  <div style="display:flex;align-items:center;gap:26px"><img src="data:image/svg+xml;base64,${b64}" style="width:120px;height:120px"/>
  <span style="font-size:86px;font-weight:800;letter-spacing:-2px">echostake</span></div>
  <div style="margin-top:34px;font-size:46px;font-weight:700;line-height:1.15">Live odds, jackpots &amp; crash.<br/><span style="color:#ff7a45">Instant M-Pesa.</span></div>
  <div style="margin-top:28px;font-size:24px;opacity:.7">18+ · Bet responsibly</div></body></html>`);
await page.screenshot({ path: `${pub}og-default.png` });
console.log('wrote og-default.png');
await browser.close();
