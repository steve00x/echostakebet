// Usernames: what other players see instead of a masked phone number. Unique
// (ignoring capitals), checked against the shared rules, and changeable once
// every 30 days so nobody can keep switching to look like someone else.
import { one, run, type DB } from '../db.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { maskPhone } from '../../../../packages/shared/phone.ts';
import { USERNAME_CHANGE_DAYS, usernameProblem } from '../../../../packages/shared/username.ts';
import { audit } from './users.ts';
import { notify } from './notifications.ts';

const DAY = 24 * 3600_000;

/** The name to show other players: their username, or their masked number until they set one. */
export const displayName = (u: { username?: unknown; phone?: unknown }): string => (u.username ? String(u.username) : maskPhone(String(u.phone ?? '')));

/** When this player may next change their username (null = now). */
export function nextUsernameChange(u: { username?: string | null; username_changed_at?: number | null }, now = Date.now()): number | null {
  if (!u.username || !u.username_changed_at) return null;
  const at = u.username_changed_at + USERNAME_CHANGE_DAYS * DAY;
  return at > now ? at : null;
}

function taken(db: DB, name: string, exceptUserId: number) {
  return !!one(db, 'SELECT 1 AS x FROM users WHERE username = ? COLLATE NOCASE AND id != ?', name, exceptUserId);
}

/** Is this name free and allowed? (for the live check while typing) */
export function checkUsername(db: DB, userId: number, raw: string): { ok: boolean; message: string | null } {
  const name = raw.trim();
  const problem = usernameProblem(name);
  if (problem) return { ok: false, message: problem };
  if (taken(db, name, userId)) return { ok: false, message: 'That username is taken' };
  return { ok: true, message: null };
}

export function setUsername(db: DB, userId: number, raw: string, ip: string | null, now = Date.now()) {
  const name = raw.trim();
  const problem = usernameProblem(name);
  if (problem) throw badRequest('INVALID_USERNAME', problem);
  const u = one(db, 'SELECT id, username, username_changed_at FROM users WHERE id = ?', userId);
  if (!u) throw notFound('Account not found');
  if (u.username === name) return; // nothing to do
  // Changing only the capitals of your own name is always fine.
  const sameName = (u.username ?? '').toLowerCase() === name.toLowerCase();
  const wait = sameName ? null : nextUsernameChange(u, now);
  if (wait) throw conflict('USERNAME_LOCKED', `You can change your username again on ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi' }).format(wait)}`);
  if (taken(db, name, userId)) throw conflict('USERNAME_TAKEN', 'That username is taken');
  try {
    run(db, 'UPDATE users SET username = ?, username_changed_at = ? WHERE id = ?', name, sameName ? u.username_changed_at ?? now : now, userId);
  } catch {
    throw conflict('USERNAME_TAKEN', 'That username is taken'); // lost a race for the same name
  }
  audit(db, userId, 'username_set', { from: u.username ?? null, to: name }, ip, now);
}

/** An admin removes a username that breaks the rules; the player can pick a new one straight away. */
export function resetUsername(db: DB, userId: number, adminId: number, reason: string, ip: string | null, now = Date.now()) {
  const u = one(db, 'SELECT id, username FROM users WHERE id = ?', userId);
  if (!u) throw notFound('Player not found');
  if (!u.username) return;
  run(db, 'UPDATE users SET username = NULL, username_changed_at = NULL WHERE id = ?', userId);
  notify(db, userId, { kind: 'system', title: 'Please choose a new username', body: `Your username "${u.username}" was removed: ${reason}`, link: '/account' }, now);
  audit(db, adminId, 'username_reset', { userId, was: u.username, reason }, ip, now);
}
