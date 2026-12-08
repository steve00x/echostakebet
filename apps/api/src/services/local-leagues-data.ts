// Starting data for admin-run real leagues (no data feed covers them).
//
// Kenyan Premier League 2026/27 (FKF / "SportPesa League"): clubs and the
// 11–17 December 2026 fixtures as listed on Soccerway and Flashscore on
// 8 December 2026. Neither site printed kick-off times, so each fixture waits
// in the admin list until an admin sets its kick-off time; only then can
// players see it and bet. Ratings are a starting point (1–100) taken from the
// FKF table at the time (KCB and Gor Mahia top, then Kenya Police, AFC
// Leopards, APS Bomet); admins adjust them and every price follows.

export interface LocalLeagueSeed {
  key: string;
  category: string;
  name: string;
  featured: boolean;
  teams: { name: string; rating: number }[];
  /** [date YYYY-MM-DD (Kenya), home, away] */
  fixtures: [string, string, string][];
  /** Fixtures, results and the table from apifootball.com (needs APIFOOTBALL_KEY). */
  feed?: { apifootballLeagueId: string; aliases: Record<string, string> };
}

export const KENYA_PREMIER: LocalLeagueSeed = {
  key: 'local_ke_premier',
  category: 'Kenya',
  name: 'Kenya Premier League',
  featured: true,
  // The feed's names for clubs whose names differ from ours.
  feed: {
    apifootballLeagueId: '216',
    aliases: {
      'Police FC': 'Kenya Police',
      Leopards: 'AFC Leopards',
      Muranga: "Murang'a SEAL",
      Migori: 'Migori Youth',
      'Mathare Utd.': 'Mathare United',
    },
  },
  teams: [
    { name: 'KCB', rating: 78 },
    { name: 'Gor Mahia', rating: 78 },
    { name: 'Kenya Police', rating: 70 },
    { name: 'AFC Leopards', rating: 68 },
    { name: 'Tusker', rating: 64 },
    { name: 'APS Bomet', rating: 63 },
    { name: 'Nairobi United', rating: 62 },
    { name: 'Shabana', rating: 60 },
    { name: 'Kakamega Homeboyz', rating: 60 },
    { name: 'Ulinzi Stars', rating: 58 },
    { name: 'Bandari', rating: 57 },
    { name: 'Posta Rangers', rating: 55 },
    { name: 'Mathare United', rating: 53 },
    { name: "Murang'a SEAL", rating: 52 },
    { name: 'Mara Sugar', rating: 50 },
    { name: 'Mombasa United', rating: 48 },
    { name: '3K FC', rating: 46 },
    { name: 'Migori Youth', rating: 46 },
  ],
  fixtures: [
    ['2026-12-11', 'Posta Rangers', 'Kakamega Homeboyz'],
    ['2026-12-11', 'Ulinzi Stars', 'KCB'],
    ['2026-12-11', 'Mombasa United', '3K FC'],
    ['2026-12-11', 'Kenya Police', 'Tusker'],
    ['2026-12-12', 'Mathare United', 'Nairobi United'],
    ['2026-12-12', 'Migori Youth', "Murang'a SEAL"],
    ['2026-12-12', 'Mara Sugar', 'Gor Mahia'],
    ['2026-12-13', 'Shabana', 'Bandari'],
    ['2026-12-13', 'AFC Leopards', 'APS Bomet'],
    ['2026-12-15', 'KCB', 'Kenya Police'],
    ['2026-12-16', 'Mathare United', 'Mombasa United'],
    ['2026-12-16', "Murang'a SEAL", 'Kakamega Homeboyz'],
    ['2026-12-16', 'Posta Rangers', 'Migori Youth'],
    ['2026-12-16', 'Nairobi United', 'AFC Leopards'],
    ['2026-12-17', 'APS Bomet', 'Tusker'],
    ['2026-12-17', 'Bandari', 'Mara Sugar'],
    ['2026-12-17', '3K FC', 'Shabana'],
    ['2026-12-17', 'Gor Mahia', 'Ulinzi Stars'],
  ],
};

export const LOCAL_LEAGUES: LocalLeagueSeed[] = [KENYA_PREMIER];
