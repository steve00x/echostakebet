// Aggregates for the user and admin dashboards. All amounts are integer cents.
import { all, one, type DB } from '../db.ts';
import { onlineCount } from './presence.ts';

/**
 * "Right now" for the admin dashboard: who's on, VIP, pool, chat moderation and
 * today's money - the things the team checks several times a day.
 */
export function liveNow(db: DB, now = Date.now()) {
  const today = dayStart(now);
  const n = (sql: string, ...p: (string | number)[]) => Number(one(db, sql, ...p)?.n ?? 0);
  return {
    online: onlineCount(),
    active24h: n('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL AND last_seen_at > ?', now - DAY),
    signupsToday: n('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL AND created_at >= ?', today),
    vip: {
      members: n('SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL AND vip_until > ?', now),
      revenue30d: n("SELECT COALESCE(-SUM(amount), 0) AS n FROM ledger WHERE kind = 'vip_subscription' AND created_at >= ?", now - 30 * DAY),
      verified: n("SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL AND (role = 'admin' OR blue_tick = 1)"),
    },
    pool: {
      playing: n("SELECT COUNT(*) AS n FROM pool_matches WHERE status = 'playing'"),
      waiting: n("SELECT COUNT(*) AS n FROM pool_matches WHERE status = 'waiting'"),
      finishedToday: n("SELECT COUNT(*) AS n FROM pool_matches WHERE status = 'finished' AND finished_at >= ?", today),
      playersToday: n("SELECT COUNT(DISTINCT u) AS n FROM (SELECT p1 AS u FROM pool_matches WHERE created_at >= ? UNION SELECT p2 FROM pool_matches WHERE created_at >= ? AND p2 IS NOT NULL)", today, today),
    },
    chat: {
      messagesToday: n('SELECT COUNT(*) AS n FROM chat_messages WHERE created_at >= ? AND event IS NULL', today),
      openFlags: n("SELECT COUNT(*) AS n FROM chat_flags WHERE status = 'open'"),
      openReports: n("SELECT COUNT(*) AS n FROM chat_reports WHERE status = 'open'"),
    },
    money: {
      depositsToday: n("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE direction = 'deposit' AND status = 'completed' AND completed_at >= ?", today),
      withdrawalsToday: n("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE direction = 'withdrawal' AND status = 'completed' AND completed_at >= ?", today),
      withdrawalsWaiting: n("SELECT COUNT(*) AS n FROM payments WHERE direction = 'withdrawal' AND status = 'pending'"),
    },
  };
}

const EAT_OFFSET_MS = 3 * 3600_000;
const DAY = 86_400_000;

export const dayKey = (ts: number) => new Date(ts + EAT_OFFSET_MS).toISOString().slice(0, 10);
const dayStart = (ts: number) => Math.floor((ts + EAT_OFFSET_MS) / DAY) * DAY - EAT_OFFSET_MS;

const STAKE_KINDS = "('bet_stake','crash_stake','virtual_stake','casino_stake')";
const RETURN_KINDS = "('bet_payout','cashout','crash_payout','bet_refund','virtual_payout','casino_payout')";

/** Builds a dense day series (oldest first) from rows keyed by day bucket. */
function series<K extends string>(rows: Record<string, number | string>[], days: number, now: number, keys: K[]) {
  const map = new Map(rows.map((r) => [String(r.day), r]));
  const out: ({ day: string } & Record<K, number>)[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = dayKey(dayStart(now) - i * DAY);
    const r = map.get(day);
    out.push({ day, ...(Object.fromEntries(keys.map((k) => [k, Number(r?.[k] ?? 0)])) as Record<K, number>) });
  }
  return out;
}

const DAY_SQL = `strftime('%Y-%m-%d', (created_at + ${EAT_OFFSET_MS}) / 1000, 'unixepoch')`;

export function userStats(db: DB, userId: number, now = Date.now(), days = 14) {
  const b = one(
    db,
    `SELECT COUNT(*) AS bets,
            COALESCE(SUM(stake), 0) AS staked,
            COALESCE(SUM(CASE WHEN status != 'open' THEN payout ELSE 0 END), 0) AS returned,
            COALESCE(SUM(status = 'won'), 0) AS won,
            COALESCE(SUM(status IN ('won','lost','cashed_out')), 0) AS decided,
            COALESCE(SUM(status = 'open'), 0) AS open,
            COALESCE(MAX(payout), 0) AS biggest
     FROM bets WHERE user_id = ?`,
    userId,
  )!;
  const c = one(
    db,
    `SELECT COUNT(*) AS rounds, COALESCE(SUM(stake), 0) AS staked, COALESCE(SUM(payout), 0) AS returned,
            COALESCE(MAX(cashout_at), 0) AS best FROM crash_bets WHERE user_id = ? AND status != 'active'`,
    userId,
  )!;
  const daily = all(
    db,
    `SELECT ${DAY_SQL} AS day,
            SUM(CASE WHEN kind IN ${STAKE_KINDS} THEN -amount ELSE 0 END) AS staked,
            SUM(CASE WHEN kind IN ${RETURN_KINDS} THEN amount ELSE 0 END) AS returned
     FROM ledger WHERE user_id = ? AND created_at >= ? GROUP BY day`,
    userId, dayStart(now) - (days - 1) * DAY,
  );
  const staked = Number(b.staked) + Number(c.staked);
  const returned = Number(b.returned) + Number(c.returned);
  return {
    totals: {
      bets: Number(b.bets),
      openBets: Number(b.open),
      staked,
      returned,
      net: returned - staked,
      winRate: Number(b.decided) ? Number(b.won) / Number(b.decided) : null,
      biggestWin: Math.max(Number(b.biggest), 0),
      crashRounds: Number(c.rounds),
      bestCrash: Number(c.best) || null,
    },
    daily: series(daily, days, now, ['staked', 'returned']),
  };
}

export function adminOverview(db: DB, now = Date.now(), days = 14) {
  const today = dayStart(now);
  const users = one(
    db,
    `SELECT COUNT(*) AS total, COALESCE(SUM(created_at >= ?), 0) AS today, COALESCE(SUM(suspended_at IS NOT NULL), 0) AS suspended,
            COALESCE(SUM(role = 'admin'), 0) AS admins
     FROM users WHERE deleted_at IS NULL`,
    today,
  )!;
  const money = one(
    db,
    `SELECT COALESCE(SUM(CASE WHEN direction = 'deposit' AND status = 'completed' THEN amount END), 0) AS deposits,
            COALESCE(SUM(CASE WHEN direction = 'withdrawal' AND status = 'completed' THEN amount END), 0) AS withdrawals,
            COALESCE(SUM(status = 'pending'), 0) AS pending
     FROM payments`,
  )!;
  const ledger = one(
    db,
    `SELECT COALESCE(SUM(CASE WHEN kind IN ${STAKE_KINDS} THEN -amount END), 0) AS staked,
            COALESCE(SUM(CASE WHEN kind IN ${RETURN_KINDS} THEN amount END), 0) AS paid,
            COALESCE(SUM(amount), 0) AS player_balances
     FROM ledger`,
  )!;
  const open = one(db, "SELECT COUNT(*) AS n, COALESCE(SUM(potential_win), 0) AS liability FROM bets WHERE status = 'open'")!;
  const matches = one(db, "SELECT COALESCE(SUM(status = 'live'), 0) AS live, COALESCE(SUM(status = 'upcoming'), 0) AS upcoming FROM matches")!;
  const dailyBets = all(
    db,
    `SELECT ${DAY_SQL} AS day,
            SUM(CASE WHEN kind IN ${STAKE_KINDS} THEN -amount ELSE 0 END) AS staked,
            SUM(CASE WHEN kind IN ${RETURN_KINDS} THEN amount ELSE 0 END) AS paid
     FROM ledger WHERE created_at >= ? GROUP BY day`,
    today - (days - 1) * DAY,
  );
  const dailyPayments = all(
    db,
    `SELECT ${DAY_SQL} AS day,
            SUM(CASE WHEN direction = 'deposit' THEN amount ELSE 0 END) AS deposits,
            SUM(CASE WHEN direction = 'withdrawal' THEN amount ELSE 0 END) AS withdrawals
     FROM payments WHERE status = 'completed' AND created_at >= ? GROUP BY day`,
    today - (days - 1) * DAY,
  );
  // A multi's stake is split evenly across its selections' sports.
  const bySport = all(
    db,
    `SELECT s.name AS sport, ROUND(SUM(b.stake * 1.0 / n.cnt)) AS staked
     FROM bet_selections bs
     JOIN bets b ON b.id = bs.bet_id
     JOIN (SELECT bet_id, COUNT(*) AS cnt FROM bet_selections GROUP BY bet_id) n ON n.bet_id = bs.bet_id
     JOIN matches m ON m.id = bs.match_id JOIN sports s ON s.id = m.sport_id
     GROUP BY s.id ORDER BY staked DESC`,
  ).map((r) => ({ sport: r.sport as string, staked: Number(r.staked) }));
  const activity = all(
    db,
    `SELECT day, SUM(bets) AS bets, SUM(signups) AS signups FROM (
       SELECT ${DAY_SQL} AS day, 1 AS bets, 0 AS signups FROM bets WHERE created_at >= ?
       UNION ALL
       SELECT ${DAY_SQL} AS day, 0, 1 FROM users WHERE created_at >= ? AND deleted_at IS NULL
     ) GROUP BY day`,
    today - (days - 1) * DAY, today - (days - 1) * DAY,
  );
  const activeUsers = Number(one(db, 'SELECT COUNT(DISTINCT user_id) AS n FROM ledger WHERE created_at >= ?', now - 7 * DAY)!.n);
  const topCompetitions = all(
    db,
    `SELECT c.name AS competition, ROUND(SUM(b.stake * 1.0 / n.cnt)) AS staked
     FROM bet_selections bs JOIN bets b ON b.id = bs.bet_id
     JOIN (SELECT bet_id, COUNT(*) AS cnt FROM bet_selections GROUP BY bet_id) n ON n.bet_id = bs.bet_id
     JOIN matches m ON m.id = bs.match_id JOIN competitions c ON c.id = m.competition_id
     GROUP BY c.id ORDER BY staked DESC LIMIT 6`,
  ).map((r) => ({ competition: r.competition as string, staked: Number(r.staked) }));
  const engagement = one(
    db,
    `SELECT (SELECT COUNT(*) FROM favorites) AS favorites, (SELECT COUNT(*) FROM notifications) AS notifications,
            (SELECT COUNT(*) FROM notifications WHERE read_at IS NOT NULL) AS read`,
  )!;
  const staked = Number(ledger.staked);
  const paid = Number(ledger.paid);
  return {
    live: liveNow(db, now),
    activeUsers7d: activeUsers,
    dailyActivity: series(activity, days, now, ['bets', 'signups']),
    topCompetitions,
    engagement: { favorites: Number(engagement.favorites), notifications: Number(engagement.notifications), read: Number(engagement.read) },
    users: { total: Number(users.total), today: Number(users.today), suspended: Number(users.suspended), admins: Number(users.admins) },
    money: { deposits: Number(money.deposits), withdrawals: Number(money.withdrawals), pendingPayments: Number(money.pending), playerBalances: Number(ledger.player_balances) },
    betting: { staked, paid, ggr: staked - paid, margin: staked ? (staked - paid) / staked : null, openBets: Number(open.n), liability: Number(open.liability) },
    matches: { live: Number(matches.live), upcoming: Number(matches.upcoming) },
    daily: series(dailyBets, days, now, ['staked', 'paid']),
    dailyPayments: series(dailyPayments, days, now, ['deposits', 'withdrawals']),
    bySport,
  };
}
