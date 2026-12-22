// A bookmaker's own website, driven in the user's own browser profile (profiles/<book>), where the user
// logs in by hand with `npm run login -- <book>`. The agent never sees or stores bookmaker passwords,
// and never tries to get past logins, CAPTCHAs or bot protection: if the site asks for any of those,
// the bet fails with a message and the user deals with it.
//
// What to click is described per bookmaker in sites/<book>.json (see sites/README.md). Bookmakers built on
// the same betting platform share a template, sites/platforms/<platform>.json: a book file can say
// "extends": "<platform>" and keep only what differs, and a bookmaker the website says is on a platform
// needs no file at all (the template plus its address). No real
// selectors ship with this code: they depend on each site's current pages and must be filled in by
// looking at the site yourself.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, Bet } from '../types.ts';

export interface SiteConfig {
  url: string;
  /** Visible only when logged in (e.g. the balance). */
  loggedIn: string;
  /** Search box for team names, and the first matching result to open. */
  search: string;
  searchResult: string;
  /** Selector for an outcome button; {market} {line} {outcome} are filled in from the bet. */
  outcome: string;
  /** Inside the outcome button: its price. */
  price: string;
  stakeInput: string;
  placeButton: string;
  /** Appears when the bookmaker has accepted the bet. */
  confirmation: string;
  /** Optional: text of the bet reference inside the confirmation. */
  reference?: string;
  /** Optional: where the account balance is shown (e.g. "KES 1,250.00"). Read only. */
  balance?: string;
}

const REQUIRED: (keyof SiteConfig)[] = ['url', 'loggedIn', 'search', 'searchResult', 'outcome', 'price', 'stakeInput', 'placeButton', 'confirmation'];

type RawConfig = Partial<SiteConfig> & { extends?: string };
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A platform template, with the templates it extends in turn (at most 4 deep). */
export function loadPlatform(dir: string, name: string, seen: string[] = []): RawConfig | null {
  if (!NAME.test(name)) throw new Error(`"${name}" is not a platform name (lowercase letters, digits and dashes)`);
  if (seen.includes(name) || seen.length >= 4) throw new Error(`platform templates extend each other in a loop or too deep: ${[...seen, name].join(' → ')}`);
  const file = join(dir, 'platforms', `${name}.json`);
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, 'utf8')) as RawConfig;
  if (!raw.extends) return raw;
  const parent = loadPlatform(dir, raw.extends, [...seen, name]);
  if (!parent) throw new Error(`sites/platforms/${name}.json extends "${raw.extends}", which has no sites/platforms/${raw.extends}.json`);
  return { ...parent, ...raw, extends: undefined };
}

/** {base} in a template is the bookmaker's own address (scheme and host), so one template fits every clone. */
function withBase(cfg: RawConfig): RawConfig {
  let base: string;
  try { base = new URL(cfg.url ?? '').origin; } catch { return cfg; }
  const out: RawConfig = {};
  for (const [k, v] of Object.entries(cfg)) (out as Record<string, unknown>)[k] = typeof v === 'string' && k !== 'url' ? v.replaceAll('{base}', base) : v;
  return out;
}

/**
 * The settings for one bookmaker: sites/<id>.json (with the platform template it extends), or, with no
 * file, the template of the platform the website says it runs on, at its address. null: not usable yet.
 */
export function loadSiteConfig(dir: string, id: string, hint: { url?: string; platform?: string | null } = {}): SiteConfig | null {
  const file = join(dir, `${id}.json`);
  let cfg: RawConfig;
  let from: string;
  try {
    if (existsSync(file)) {
      const own = JSON.parse(readFileSync(file, 'utf8')) as RawConfig;
      from = `sites/${id}.json`;
      if (own.extends) {
        const tpl = loadPlatform(dir, own.extends);
        if (!tpl) { console.warn(`[agent] ${id}: ${from} extends "${own.extends}", but there is no sites/platforms/${own.extends}.json; this bookmaker is not used yet.`); return null; }
        cfg = { ...tpl, ...own };
        from += ` + platforms/${own.extends}.json`;
      } else cfg = own;
      if (!cfg.url && hint.url) cfg.url = hint.url;
    } else if (hint.platform && hint.url) {
      const tpl = loadPlatform(dir, hint.platform);
      if (!tpl) return null;
      cfg = { ...tpl, url: hint.url };
      from = `platforms/${hint.platform}.json (the website says ${id} runs on ${hint.platform})`;
    } else return null;
  } catch (e) {
    console.warn(`[agent] ${id}: ${(e as Error).message}; this bookmaker is not used yet.`);
    return null;
  }
  delete cfg.extends;
  cfg = withBase(cfg);
  const missing = REQUIRED.filter((k) => !cfg[k] || String(cfg[k]).includes('TODO'));
  if (missing.length) {
    console.warn(`[agent] ${id}: ${from} is missing ${missing.join(', ')}; this bookmaker is not used yet.`);
    return null;
  }
  return cfg as SiteConfig;
}

/** "KES 1,250.50" / "Ksh. 1 250" / "1,250.50" → 1250.5; null if no number. */
export function parseBalance(text: string): number | null {
  const m = text.replace(/\u00a0/g, ' ').match(/\d[\d,\s]*(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

const fill = (tpl: string, bet: Bet) => tpl.replaceAll('{market}', bet.marketType).replaceAll('{line}', String(bet.line)).replaceAll('{outcome}', bet.outcome);

export async function siteAdapter(id: string, cfg: SiteConfig, profilesDir: string): Promise<Adapter> {
  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(join(profilesDir, id), { headless: false, viewport: { width: 1280, height: 860 } });
  const page = context.pages()[0] ?? (await context.newPage());

  return {
    id,
    async placeBet(bet) {
      await page.goto(cfg.url, { waitUntil: 'domcontentloaded' });
      if (!(await page.locator(cfg.loggedIn).first().isVisible({ timeout: 8000 }).catch(() => false))) {
        throw new Error(`not logged in to ${id}: press "Log in" for it in Bet Bot (or run "npm run login -- ${id}") and log in yourself`);
      }
      await page.locator(cfg.search).first().fill(bet.home);
      await page.locator(cfg.searchResult).first().click({ timeout: 10_000 });
      const button = page.locator(fill(cfg.outcome, bet)).first();
      await button.waitFor({ timeout: 10_000 });
      const shown = Number((await button.locator(cfg.price).first().innerText()).replace(',', '.').trim());
      if (!(shown >= bet.minOdds)) throw new Error(`price moved: ${shown} is below ${bet.minOdds}`);
      await button.click();
      await page.locator(cfg.stakeInput).first().fill(String(bet.stake));
      await page.locator(cfg.placeButton).first().click();
      const ok = page.locator(cfg.confirmation).first();
      await ok.waitFor({ timeout: 20_000 }).catch(() => { throw new Error('no confirmation from the bookmaker: check your account before retrying'); });
      const reference = cfg.reference ? (await ok.locator(cfg.reference).first().innerText().catch(() => '')).trim() : '';
      return reference ? { reference } : {};
    },
    async readBalance() {
      if (!cfg.balance || cfg.balance.includes('TODO')) return null;
      const text = await page.locator(cfg.balance).first().innerText({ timeout: 5000 }).catch(() => '');
      return parseBalance(text);
    },
    async isLoggedIn(refresh) {
      if (refresh || !page.url().startsWith('http')) await page.goto(cfg.url, { waitUntil: 'domcontentloaded' });
      return page.locator(cfg.loggedIn).first().isVisible({ timeout: 8000 }).catch(() => false);
    },
    async openLogin(timeoutMs) {
      // A separate tab in the same profile: a login there counts for the whole profile.
      const tab = await context.newPage();
      try {
        await tab.goto(cfg.url, { waitUntil: 'domcontentloaded' });
        await tab.bringToFront();
        const until = Date.now() + timeoutMs;
        while (Date.now() < until && !tab.isClosed()) {
          if (await tab.locator(cfg.loggedIn).first().isVisible({ timeout: 1000 }).catch(() => false)) return true;
          await new Promise((r) => setTimeout(r, 3000));
        }
        return false;
      } finally {
        if (!tab.isClosed()) await tab.close().catch(() => {});
      }
    },
    close: () => context.close(),
  };
}

/** Opens the bookmaker in the agent's browser profile so the user can log in by hand. */
export async function login(id: string, url: string, profilesDir: string): Promise<void> {
  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(join(profilesDir, id), { headless: false });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(url);
  console.log(`Log in to ${id} in the browser window, then close it. The login stays in ${join(profilesDir, id)}.`);
  await new Promise<void>((resolve) => context.on('close', () => resolve()));
}
