// Link previews. WhatsApp, Facebook and X do not run JavaScript, so the server
// writes the right title, description and image into index.html per page.
import { all, one, type DB } from '../db.ts';
import { formatKES } from '../../../../packages/shared/money.ts';

export interface PageMeta {
  title: string;
  description: string;
  image?: string;
  /** Pixel size of image (defaults to the 1200x630 site card). */
  imageSize?: [number, number];
}

// The Crash artwork, used for the Crash page and the games pages.
const CRASH_ART = { image: '/crash-hero.jpg', imageSize: [713, 410] as [number, number] };

const SITE = 'EchoStake';
const DEFAULT: PageMeta = {
  title: `${SITE} | Sports, Live & Jackpots`,
  description: 'Bet on football, basketball and more with live odds, big jackpots and crash. Instant M-Pesa deposits and withdrawals. 18+ only.',
};

const STATIC: Record<string, PageMeta> = {
  '/live': { title: `Live betting | ${SITE}`, description: 'In-play odds and live scores from matches happening right now.' },
  '/sports': { title: `Sports | ${SITE}`, description: 'Football, basketball, tennis, ice hockey and rugby: hundreds of matches with deep markets.' },
  '/crash': { title: `Crash | ${SITE}`, description: 'Ride the rocket and cash out before it crashes. Two bets per round, auto cash-out and provably fair results.', ...CRASH_ART },
  '/games': { title: `Games | ${SITE}`, description: 'Crash, virtual football, Ludo, Dice and Mines: original, provably fair games.', ...CRASH_ART },
  '/virtuals': { title: `Virtual football | ${SITE}`, description: 'A new round of 8 matches every 3 minutes, 24/7. Results sealed before betting.' },
  '/ludo': { title: `Ludo | ${SITE}`, description: 'Play Ludo against the computer and win your stake back nearly twice over. Fair dice you can check.' },
  '/casino': { title: `Dice & Mines | ${SITE}`, description: 'Simple, provably fair casino games. Every result can be checked.' },
  '/centre': { title: `Scores & fixtures | ${SITE}`, description: 'Live scores, fixtures, results and league tables.' },
  '/results': { title: `Results | ${SITE}`, description: 'Final scores and settled markets.' },
  '/promotions': { title: `Offers | ${SITE}`, description: 'The latest EchoStake promotions.' },
  '/help': { title: `Help & FAQ | ${SITE}`, description: 'Deposits, withdrawals, betting rules and how to reach support.' },
  '/register': { title: `Join ${SITE}`, description: 'Open an account in a minute with your Safaricom number. 18+ only.' },
};

const TZ = 'Africa/Nairobi';
const when = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ });

export function pageMeta(db: DB, path: string): PageMeta {
  const p = path.split('?')[0]!.replace(/\/+$/, '') || '/';
  try {
    const m = /^\/m\/(\d+)$/.exec(p);
    if (m) {
      const r = one(db, 'SELECT m.id, m.home, m.away, m.start_time, m.status, m.home_score, m.away_score, c.name AS comp FROM matches m JOIN competitions c ON c.id = m.competition_id WHERE m.id = ?', Number(m[1]));
      if (r) {
        const odds = all(
          db,
          "SELECT o.label, o.odds FROM markets mk JOIN outcomes o ON o.market_id = mk.id WHERE mk.match_id = ? AND mk.code IN ('1X2', 'WIN') AND o.status = 'active' ORDER BY o.id",
          r.id,
        );
        const status = r.status === 'live' ? `LIVE ${r.home_score}-${r.away_score}` : r.status === 'finished' ? `FT ${r.home_score}-${r.away_score}` : `${when.format(r.start_time)} EAT`;
        const price = odds.length ? ` · Odds ${odds.map((o) => o.odds.toFixed(2)).join(' / ')}` : '';
        return { title: `${r.home} vs ${r.away} | ${SITE}`, description: `${r.comp} · ${status}${price}. Bet on ${SITE}.` };
      }
    }
    const s = /^\/share\/([A-Za-z0-9]+)$/.exec(p);
    if (s) {
      const r = one(db, 'SELECT outcome_ids FROM share_codes WHERE code = ?', s[1]!.toUpperCase());
      if (r) {
        const ids = JSON.parse(r.outcome_ids) as number[];
        const picks = ids.length
          ? all(db, `SELECT o.odds, m.home, m.away FROM outcomes o JOIN matches m ON m.id = o.match_id WHERE o.id IN (${ids.map(() => '?').join(',')})`, ...ids)
          : [];
        const total = picks.reduce((a, x) => a * x.odds, 1);
        const games = picks.slice(0, 3).map((x) => `${x.home} v ${x.away}`).join(', ');
        return {
          title: `Betslip: ${picks.length} ${picks.length === 1 ? 'pick' : 'picks'} @ ${total.toFixed(2)} | ${SITE}`,
          description: `${games}${picks.length > 3 ? ` and ${picks.length - 3} more` : ''}. Tap to load this betslip on ${SITE}.`,
        };
      }
    }
    if (p === '/jackpots') {
      const j = one(db, "SELECT name, prize, stake FROM jackpots WHERE status = 'open' ORDER BY closes_at LIMIT 1");
      if (j) return { title: `${formatKES(j.prize)} Jackpot | ${SITE}`, description: `${j.name}: predict every result to win ${formatKES(j.prize)}. Entry ${formatKES(j.stake)}.` };
    }
  } catch {
    /* fall back to defaults */
  }
  return STATIC[p] ?? DEFAULT;
}

/**
 * The address link previews point at: the one the visitor actually opened (the dev tunnel,
 * ngrok, or the real domain), so the preview picture loads from a working address. Only
 * the configured public address and known tunnel hosts are trusted; anything else falls
 * back to PUBLIC_BASE_URL (which stays the M-Pesa callback address either way).
 */
export function linkBase(headers: Record<string, string | string[] | undefined>, publicBaseUrl: string): string {
  const raw = headers['x-forwarded-host'] ?? headers.host;
  const host = String(Array.isArray(raw) ? raw[0] : (raw ?? '')).split(',')[0]!.trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) return publicBaseUrl;
  const configured = publicBaseUrl.replace(/^https?:\/\//, '').toLowerCase();
  const trusted = host === configured || /\.(devtunnels\.ms|ngrok-free\.dev|ngrok-free\.app|ngrok\.app|ngrok\.io)$/.test(host);
  return trusted ? `https://${host}` : publicBaseUrl;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Writes the page's tags into the index.html template. */
export function renderIndex(template: string, meta: PageMeta, url: string, baseUrl: string): string {
  const abs = (u: string) => (/^https?:/.test(u) ? u : `${baseUrl}${u}`);
  const tags = [
    `<meta name="description" content="${esc(meta.description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${SITE}" />`,
    `<meta property="og:title" content="${esc(meta.title)}" />`,
    `<meta property="og:description" content="${esc(meta.description)}" />`,
    `<meta property="og:image" content="${esc(abs(meta.image ?? '/og-default.png'))}" />`,
    `<meta property="og:image:width" content="${meta.imageSize?.[0] ?? 1200}" />`,
    `<meta property="og:image:height" content="${meta.imageSize?.[1] ?? 630}" />`,
    baseUrl ? `<meta property="og:url" content="${esc(abs(url))}" />` : '',
    `<meta name="twitter:card" content="summary_large_image" />`,
  ].filter(Boolean).join('\n    ');
  return template
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(meta.title)}</title>`)
    .replace(/\s*<meta name="description"[^>]*>/, '')
    .replace(/<!-- og:start[\s\S]*?<!-- og:end -->/, tags);
}
