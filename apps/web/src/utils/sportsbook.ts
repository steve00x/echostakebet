// The betting part of the site. An admin switches it on or off (Admin → Settings → Sportsbook);
// while it is off these pages redirect away and their links are hidden.
export const SPORTSBOOK_PATHS = [
  '/sports', '/s', '/m', '/live', '/betslip', '/share', '/jackpots', '/virtuals', '/promotions', '/mybets',
  '/account/auto-bet', '/account/bonuses', '/account/referrals',
];

export function isSportsbookPath(path: string): boolean {
  return SPORTSBOOK_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

/** Where visitors land instead of the sportsbook home page while it is off. */
export const SPORTSBOOK_OFF_HOME = '/centre';
