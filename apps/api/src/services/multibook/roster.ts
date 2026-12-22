// The bookmakers users can choose from. Seeded once; admins edit them afterwards (Admin → Bet Bot).
// role 'reference' = a read-only benchmark (Pinnacle, bet365): its prices are compared, never bet on.
// licenseStatus: 'listed' (on the regulator's current list), 'not_listed' or 'unknown'. Everything starts
// as 'unknown': check the current BCLB list and set it in the admin page.
// sources, tried in order: 'oddspapi' (needs ODDSPAPI_API_KEY), 'agent' (odds read by the user's own
// agent on their computer), 'feed' (a JSON URL set by an admin), 'theoddsapi' (The Odds API, live feed only),
// 'reader' (the live feed reads the bookmaker's public odds list itself, see readers.ts).
import { all, run, type DB } from '../../db.ts';

export type BookRole = 'betting' | 'reference';
export type LicenseStatus = 'listed' | 'not_listed' | 'unknown';
export type OddsSource = { type: 'oddspapi'; slug: string } | { type: 'theoddsapi'; key: string } | { type: 'reader'; site: string }
  | { type: 'agent' } | { type: 'feed'; url: string };
export interface Book { id: string; name: string; tier: number; role: BookRole; url: string; licenseStatus: LicenseStatus; sources: OddsSource[]; available: boolean;
  /** The betting platform it runs on, once an admin has confirmed it (null: not known). */
  platform: string | null }

const op = (slug: string): OddsSource => ({ type: 'oddspapi', slug });
const agent: OddsSource = { type: 'agent' };
const reader = (site: string): OddsSource => ({ type: 'reader', site });
const b = (id: string, name: string, tier: number, url: string, sources: OddsSource[], role: BookRole = 'betting') =>
  ({ id, name, tier, url, sources, role });

export const ROSTER = [
  b('betika', 'Betika', 1, 'https://www.betika.com/en-ke/', [op('betika'), agent]),
  b('sportpesa', 'SportPesa', 1, 'https://www.ke.sportpesa.com/', [agent]),
  b('odibets', 'OdiBets', 1, 'https://odibets.com/', [agent]),
  b('sportybet', 'SportyBet', 1, 'https://www.sportybet.com/ke/', [reader('sportybet'), reader('sportybet-basketball'), reader('sportybet-tennis'), agent]),
  b('mozzart', 'Mozzart Bet', 1, 'https://www.mozzartbet.co.ke/', [op('mozzartbet'), agent]),
  b('betway', 'Betway', 1, 'https://www.betway.co.ke/', [agent]),
  b('betpawa', 'betPawa', 2, 'https://www.betpawa.co.ke/', [agent]),
  b('kwikbet', 'KwikBet', 2, 'https://www.kwikbet.co.ke/', [agent]),
  b('bangbet', 'BangBet', 2, 'https://www.bangbet.com/', [agent]),
  b('shabiki', 'Shabiki', 2, '', [agent]),
  b('betlion', 'Betlion', 2, 'https://betlion.ke/', [agent]),
  b('ilotbet', 'iLotBet', 2, '', [agent]),
  b('betgr8', 'BetGr8', 2, 'https://betgr8.com/', [agent]),
  b('bongobongo', 'BongoBongo', 2, '', [agent]),
  b('chezacash', 'ChezaCash', 2, '', [agent]),
  b('betfalme', 'BetFalme', 2, 'https://www.betfalme.co.ke/', [agent]),
  b('starbet', 'StarBet', 2, '', [agent]),
  b('1xbet', '1xBet', 3, '', [op('1xbet'), agent]),
  b('22bet', '22Bet', 3, '', [op('22bet'), agent]),
  b('betwinner', 'BetWinner', 3, '', [op('betwinner'), agent]),
  b('melbet', 'MelBet', 3, '', [op('melbet'), agent]),
  b('megapari', 'MegaPari', 3, '', [op('megapari'), agent]),
  b('helabet', 'Helabet', 3, '', [agent]),
  b('888starz', '888Starz', 3, '', [agent]),
  b('1win', '1Win', 3, '', [agent]),
  b('pinnacle', 'Pinnacle', 0, 'https://www.pinnacle.com/', [op('pinnacle+30')], 'reference'),
  b('bet365', 'bet365', 0, 'https://www.bet365.com/', [op('bet365')], 'reference'),
];

const UPGRADES: [string, OddsSource[]][] = [['sportybet', [agent]], ['sportybet', [reader('sportybet'), agent]],
  ['sportybet', [reader('sportybet'), reader('sportybet-basketball'), agent]]];

/** Adds roster books that are missing. Never overwrites an admin's edits. */
export function ensureRoster(db: DB): void {
  for (const x of ROSTER) {
    run(db, 'INSERT OR IGNORE INTO mb_books (id, name, tier, role, url, sources) VALUES (?, ?, ?, ?, ?, ?)',
      x.id, x.name, x.tier, x.role, x.url, JSON.stringify(x.sources));
  }
  // Readers added after a site was set up: give them to bookmakers whose sources were never edited.
  for (const [id, old] of UPGRADES) {
    const x = ROSTER.find((r) => r.id === id)!;
    run(db, 'UPDATE mb_books SET sources = ? WHERE id = ? AND sources = ?', JSON.stringify(x.sources), id, JSON.stringify(old));
  }
}

export function listBooks(db: DB): Book[] {
  return all(db, 'SELECT * FROM mb_books ORDER BY tier = 0, tier, name').map((r) => ({
    id: String(r.id), name: String(r.name), tier: Number(r.tier), role: r.role as BookRole, url: String(r.url),
    licenseStatus: r.license_status as LicenseStatus, sources: JSON.parse(String(r.sources)) as OddsSource[], available: !!r.available,
    platform: r.platform ? String(r.platform) : null,
  }));
}

export function licenseWarning(book: Book): string | null {
  if (book.licenseStatus === 'listed') return null;
  return `${book.name}: licence status is "${book.licenseStatus}". Check that it is on the current BCLB list of licensed bookmakers before betting there.`;
}
