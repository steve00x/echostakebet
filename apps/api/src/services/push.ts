// Browser push notifications (Web Push / VAPID) and per-player alert choices.
// Push reaches players even when the site is closed, once they allow it.
import webpush from 'web-push';
import { all, one, run, type DB } from '../db.ts';
import { config } from '../config.ts';

export interface AlertPrefs {
  /** Bet results, cash-outs and wallet activity. */
  pushBets: boolean;
  /** Kick-off reminders and goals for teams the player follows. */
  pushMatches: boolean;
  /** Offers and free bets. */
  pushPromos: boolean;
  /** Text message when a bet wins. */
  smsWins: boolean;
  /** New chat messages (when you're not in the app). */
  pushChat: boolean;
  /** Show the message text in chat alerts (off: just "New message"). */
  pushChatPreview: boolean;
}

export const DEFAULT_PREFS: AlertPrefs = { pushBets: true, pushMatches: true, pushPromos: true, smsWins: false, pushChat: true, pushChatPreview: true };

export function getPrefs(db: DB, userId: number): AlertPrefs {
  const r = one(db, 'SELECT prefs FROM users WHERE id = ?', userId);
  return { ...DEFAULT_PREFS, ...(r?.prefs ? (JSON.parse(r.prefs) as Partial<AlertPrefs>) : {}) };
}

export function setPrefs(db: DB, userId: number, patch: Partial<AlertPrefs>): AlertPrefs {
  const next = { ...getPrefs(db, userId), ...patch };
  run(db, 'UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(next), userId);
  return next;
}

let keys: { publicKey: string; privateKey: string } | null = null;

/** VAPID keys: from the environment, or generated once and kept in the settings table. */
export function vapidKeys(db: DB) {
  if (keys) return keys;
  if (config.push.publicKey && config.push.privateKey) keys = { publicKey: config.push.publicKey, privateKey: config.push.privateKey };
  else {
    const row = one(db, "SELECT value FROM settings WHERE key = 'push.vapid'");
    if (row) keys = JSON.parse(row.value);
    else {
      keys = webpush.generateVAPIDKeys();
      run(db, "INSERT INTO settings (key, value) VALUES ('push.vapid', ?)", JSON.stringify(keys));
    }
  }
  return keys!;
}

export function subscribe(db: DB, userId: number, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, now = Date.now()) {
  run(
    db,
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
    userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, now,
  );
}

export function unsubscribe(db: DB, userId: number, endpoint: string) {
  run(db, 'DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', userId, endpoint);
}

export const pushDeviceCount = (db: DB, userId: number) => Number(one(db, 'SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', userId)!.n);

/** Which notification kinds a player wants pushed. */
export function wantsPush(prefs: AlertPrefs, kind: string) {
  if (kind === 'bet' || kind === 'wallet') return prefs.pushBets;
  if (kind === 'match') return prefs.pushMatches;
  if (kind === 'promo') return prefs.pushPromos;
  if (kind === 'chat') return prefs.pushChat;
  return true; // system messages
}

export type PushSender = (sub: webpush.PushSubscription, payload: string, opts?: { urgent?: boolean; ttl?: number }) => Promise<unknown>;

/** Sends a notification to every device the player enabled. Dead subscriptions are removed. */
export async function sendPush(
  db: DB, userId: number, n: { kind: string; title: string; body: string; link: string | null; tag?: string; extra?: Record<string, unknown>; urgent?: boolean; ttl?: number },
  send: PushSender = (sub, payload, opts) => {
    const k = vapidKeys(db);
    const subject = config.brand.supportEmail ? `mailto:${config.brand.supportEmail}` : config.publicBaseUrl || 'mailto:support@echostake.invalid';
    return webpush.sendNotification(sub, payload, { vapidDetails: { subject, publicKey: k.publicKey, privateKey: k.privateKey }, TTL: opts?.ttl ?? 3600, ...(opts?.urgent ? { urgency: 'high' as const } : {}) });
  },
) {
  if (!wantsPush(getPrefs(db, userId), n.kind)) return 0;
  const subs = all(db, 'SELECT * FROM push_subscriptions WHERE user_id = ?', userId);
  const payload = JSON.stringify({ title: n.title, body: n.body, url: n.link ?? '/notifications', tag: n.tag ?? n.kind, ...(n.extra ?? {}) });
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { urgent: n.urgent, ttl: n.ttl });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) run(db, 'DELETE FROM push_subscriptions WHERE id = ?', s.id);
      }
    }),
  );
  return sent;
}
