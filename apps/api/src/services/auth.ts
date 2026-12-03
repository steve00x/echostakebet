import { one, run, tx, type DB, type Row } from '../db.ts';
import { newTotpSecret, openSecret, otpauthUri, sealSecret, verifyTotp } from '../lib/totp.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';
import { badRequest, conflict, forbidden, tooMany, unauthorized } from '../lib/errors.ts';
import { hashPassword, otpCode, randomToken, sha256, signAccessToken, verifyPassword } from '../lib/auth.ts';
import { config } from '../config.ts';
import { audit } from './users.ts';
import { normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';
import { getSettings } from './settings.ts';

export type OtpPurpose = 'verify' | 'reset';

export type { SmsSender } from '../lib/sms.ts';
export { consoleSms } from '../lib/sms.ts';
import type { SmsSender } from '../lib/sms.ts';
import { applyReferral } from './bonuses.ts';

const OTP_TTL_MS = 5 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_WINDOW = 3;
const OTP_WINDOW_MS = 10 * 60_000;
const MAX_FAILED_LOGINS = 5;
const LOCK_MS = 15 * 60_000;

export function issueOtp(db: DB, sms: SmsSender, phone: string, purpose: OtpPurpose, now = Date.now()): string {
  const recent = Number(one(db, 'SELECT COUNT(*) AS n FROM otp_codes WHERE phone = ? AND purpose = ? AND created_at > ?', phone, purpose, now - OTP_WINDOW_MS)?.n ?? 0);
  if (recent >= OTP_MAX_PER_WINDOW) throw tooMany('Too many codes requested. Try again in a few minutes.');
  const code = otpCode();
  run(db, 'UPDATE otp_codes SET used = 1 WHERE phone = ? AND purpose = ? AND used = 0', phone, purpose);
  run(db, 'INSERT INTO otp_codes (phone, purpose, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)', phone, purpose, sha256(`${phone}:${code}`), now + OTP_TTL_MS, now);
  sms.send(phone, `Your EchoStake ${purpose === 'verify' ? 'verification' : 'password reset'} code is ${code}. It expires in 5 minutes.`);
  return code;
}

function consumeOtp(db: DB, phone: string, purpose: OtpPurpose, code: string, now: number): void {
  const row = one(db, 'SELECT * FROM otp_codes WHERE phone = ? AND purpose = ? AND used = 0 ORDER BY id DESC LIMIT 1', phone, purpose);
  if (!row || row.expires_at < now) throw badRequest('OTP_INVALID', 'Code is invalid or expired. Request a new one.');
  if (row.attempts >= OTP_MAX_ATTEMPTS) throw badRequest('OTP_INVALID', 'Too many attempts. Request a new code.');
  if (row.code_hash !== sha256(`${phone}:${code}`)) {
    run(db, 'UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', row.id);
    throw badRequest('OTP_INVALID', 'Incorrect code');
  }
  run(db, 'UPDATE otp_codes SET used = 1 WHERE id = ?', row.id);
}

export async function register(db: DB, sms: SmsSender, phone: string, password: string, now = Date.now(), ref?: string) {
  if (!getSettings(db).registrationsEnabled) throw forbidden('REGISTRATION_CLOSED', 'New registrations are temporarily closed.');
  const existing = one(db, 'SELECT * FROM users WHERE phone = ?', phone);
  if (existing?.verified) throw conflict('PHONE_TAKEN', 'An account with this phone number already exists. Log in instead.');
  const hash = await hashPassword(password);
  if (existing) run(db, 'UPDATE users SET password_hash = ? WHERE id = ?', hash, existing.id);
  else run(db, 'INSERT INTO users (phone, password_hash, created_at) VALUES (?, ?, ?)', phone, hash, now);
  const user = one(db, 'SELECT id FROM users WHERE phone = ?', phone)!;
  applyReferral(db, user.id, ref);
  return issueOtp(db, sms, phone, 'verify', now);
}

/** Bootstrap: numbers listed in ADMIN_PHONES become admins on login. */
function maybePromote(db: DB, user: { id: number; phone: string; role: string }, now: number) {
  if (user.role === 'admin') return;
  const admins = config.adminPhones.map((p) => normalizeKenyanPhone(p)).filter(Boolean);
  if (admins.includes(user.phone)) {
    // Bootstrap admins (ADMIN_PHONES) get full access.
    run(db, "UPDATE users SET role = 'admin', admin_role = COALESCE(admin_role, 'ceo') WHERE id = ?", user.id);
    audit(db, user.id, 'admin_bootstrap', null, null, now);
  }
}

async function createSession(db: DB, userId: number, now: number, remember = true) {
  const refresh = randomToken();
  const ttl = remember ? config.refreshTokenTtlMs : config.shortSessionTtlMs;
  run(db, 'INSERT INTO refresh_tokens (user_id, token_hash, expires_at, created_at, remember) VALUES (?, ?, ?, ?, ?)', userId, sha256(refresh), now + ttl, now, remember ? 1 : 0);
  return { userId, accessToken: await signAccessToken(userId), refreshToken: refresh, remember };
}

/** A just-rotated token may be sent again by a second tab refreshing at the same moment. */
const ROTATION_GRACE_MS = 60_000;

export async function verifyAccount(db: DB, phone: string, code: string, ip: string | null, now = Date.now()) {
  const user = one(db, 'SELECT * FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
  if (!user) throw badRequest('OTP_INVALID', 'Code is invalid or expired');
  consumeOtp(db, phone, 'verify', code, now);
  run(db, 'UPDATE users SET verified = 1 WHERE id = ?', user.id);
  audit(db, user.id, 'account_verified', null, ip, now);
  maybePromote(db, user as { id: number; phone: string; role: string }, now);
  return createSession(db, user.id, now);
}

export async function login(db: DB, sms: SmsSender, phone: string, password: string, ip: string | null, now = Date.now(), remember = true) {
  const user = one(db, 'SELECT * FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
  if (user?.locked_until && user.locked_until > now) {
    throw forbidden('ACCOUNT_LOCKED', 'Too many failed attempts. Try again in 15 minutes or reset your password.');
  }
  // Always run a hash comparison to keep timing similar for unknown phones.
  const ok = await verifyPassword(password, user?.password_hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAA');
  if (!user || !ok) {
    if (user) {
      const failed = user.failed_logins + 1;
      run(db, 'UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', failed >= MAX_FAILED_LOGINS ? 0 : failed, failed >= MAX_FAILED_LOGINS ? now + LOCK_MS : null, user.id);
      audit(db, user.id, 'login_failed', null, ip, now);
    }
    throw unauthorized('INVALID_CREDENTIALS', 'Incorrect phone number or password');
  }
  run(db, 'UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', user.id);
  if (user.suspended_at) throw forbidden('ACCOUNT_SUSPENDED', 'Your account is suspended. Please contact support.');
  if (!user.verified) {
    const devCode = issueOtp(db, sms, phone, 'verify', now);
    throw Object.assign(forbidden('NOT_VERIFIED', 'Verify your phone number to continue. We sent you a code.'), {
      // The code is only shown on screen while SMS is not really being sent.
      details: sms.live ? undefined : { devCode },
    });
  }
  maybePromote(db, user as { id: number; phone: string; role: string }, now);
  // Two-step login: the password was right, now ask for the authenticator code.
  if (user.totp_enabled_at) {
    audit(db, user.id, 'login_password_ok', null, ip, now);
    return { mfaToken: issueMfaChallenge(db, user.id, now, remember) };
  }
  audit(db, user.id, 'login', { remember }, ip, now);
  return createSession(db, user.id, now, remember);
}

// ---- Two-step login (authenticator app) ----
const MFA_TTL_MS = 5 * 60_000;
const MFA_MAX_ATTEMPTS = 5;

function issueMfaChallenge(db: DB, userId: number, now: number, remember = true): string {
  const token = randomToken();
  run(db, 'INSERT INTO mfa_challenges (user_id, token_hash, expires_at, created_at, remember) VALUES (?, ?, ?, ?, ?)', userId, sha256(token), now + MFA_TTL_MS, now, remember ? 1 : 0);
  return token;
}

/** Checks the user's current code; on success records the step so it can't be replayed. */
function checkTotp(db: DB, user: Row, code: string, now: number): boolean {
  if (!user.totp_secret) return false;
  const step = verifyTotp(openSecret(user.totp_secret), code, now, user.totp_last_step ?? null);
  if (step == null) return false;
  run(db, 'UPDATE users SET totp_last_step = ? WHERE id = ?', step, user.id);
  return true;
}

export async function completeMfaLogin(db: DB, token: string, code: string, ip: string | null, now = Date.now()) {
  const c = one(db, 'SELECT * FROM mfa_challenges WHERE token_hash = ?', sha256(token));
  if (!c || c.used || c.expires_at < now || c.attempts >= MFA_MAX_ATTEMPTS) {
    throw unauthorized('MFA_EXPIRED', 'This sign-in has expired. Please log in again.');
  }
  const user = one(db, 'SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', c.user_id);
  if (!user || user.suspended_at) throw unauthorized('MFA_EXPIRED', 'This sign-in has expired. Please log in again.');
  if (!checkTotp(db, user, code, now)) {
    run(db, 'UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = ?', c.id);
    audit(db, user.id, 'mfa_failed', null, ip, now);
    const left = MFA_MAX_ATTEMPTS - c.attempts - 1;
    throw unauthorized('MFA_INVALID', left > 0 ? `Wrong code. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Too many wrong codes. Please log in again.');
  }
  run(db, 'UPDATE mfa_challenges SET used = 1 WHERE id = ?', c.id);
  audit(db, user.id, 'login', { mfa: true, remember: !!c.remember }, ip, now);
  return createSession(db, user.id, now, !!c.remember);
}

export function totpStatus(db: DB, userId: number) {
  const u = one(db, 'SELECT totp_enabled_at FROM users WHERE id = ?', userId)!;
  return { enabled: u.totp_enabled_at != null, enabledAt: u.totp_enabled_at ?? null };
}

/** Starts setup: a new secret the player adds to their authenticator app. */
export function startTotpSetup(db: DB, userId: number) {
  const u = one(db, 'SELECT phone, totp_enabled_at FROM users WHERE id = ? AND deleted_at IS NULL', userId)!;
  if (u.totp_enabled_at) throw conflict('MFA_ALREADY_ON', 'Two-step login is already on');
  const secret = newTotpSecret();
  run(db, 'UPDATE users SET totp_pending = ? WHERE id = ?', sealSecret(secret), userId);
  return { secret, uri: otpauthUri(secret, localPhone(u.phone)) };
}

export function enableTotp(db: DB, userId: number, code: string, ip: string | null, now = Date.now()) {
  const u = one(db, 'SELECT totp_pending, totp_enabled_at FROM users WHERE id = ?', userId)!;
  if (u.totp_enabled_at) throw conflict('MFA_ALREADY_ON', 'Two-step login is already on');
  if (!u.totp_pending) throw badRequest('MFA_NO_SETUP', 'Start the setup again');
  const step = verifyTotp(openSecret(u.totp_pending), code, now);
  if (step == null) throw badRequest('MFA_INVALID', 'That code is not right. Check the time on your phone and try the newest code.');
  run(db, 'UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled_at = ?, totp_last_step = ? WHERE id = ?', now, step, userId);
  audit(db, userId, 'mfa_enabled', null, ip, now);
  return totpStatus(db, userId);
}

export async function disableTotp(db: DB, userId: number, password: string, code: string, ip: string | null, now = Date.now()) {
  const u = one(db, 'SELECT * FROM users WHERE id = ?', userId)!;
  if (!u.totp_enabled_at) return totpStatus(db, userId);
  if (!(await verifyPassword(password, u.password_hash))) throw badRequest('WRONG_PASSWORD', 'Current password is incorrect');
  if (!checkTotp(db, u, code, now)) throw badRequest('MFA_INVALID', 'That code is not right');
  run(db, 'UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = ?', userId);
  audit(db, userId, 'mfa_disabled', null, ip, now);
  return totpStatus(db, userId);
}

/** Rotates a refresh token. Reuse of a revoked token revokes all of the user's sessions. */
export async function refresh(db: DB, token: string, now = Date.now()) {
  const row = one(db, 'SELECT rt.*, u.deleted_at, u.suspended_at FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id WHERE rt.token_hash = ?', sha256(token));
  if (!row || row.deleted_at || row.suspended_at) throw unauthorized('SESSION_EXPIRED', 'Session expired. Please log in.');
  if (row.revoked) {
    // Two tabs (or the app and a browser) refreshing together: not theft, keep the player logged in.
    if (row.replaced_at && now - row.replaced_at < ROTATION_GRACE_MS) return createSession(db, row.user_id as number, now, !!row.remember);
    // Reuse of an old token: possible theft, so end every session for this account.
    run(db, 'UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', row.user_id);
    throw unauthorized('SESSION_EXPIRED', 'Session expired. Please log in.');
  }
  if (row.expires_at < now) throw unauthorized('SESSION_EXPIRED', 'Session expired. Please log in.');
  run(db, 'UPDATE refresh_tokens SET revoked = 1, replaced_at = ? WHERE id = ?', now, row.id);
  // Each visit pushes the expiry back: remembered players stay logged in until they log out.
  return createSession(db, row.user_id as number, now, !!row.remember);
}

export function logout(db: DB, token: string | undefined): void {
  if (token) run(db, 'UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?', sha256(token));
}

export function revokeAll(db: DB, userId: number): void {
  run(db, 'UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', userId);
}

export function requestReset(db: DB, sms: SmsSender, phone: string, now = Date.now()): string | null {
  const user = one(db, 'SELECT id FROM users WHERE phone = ? AND deleted_at IS NULL AND verified = 1', phone);
  if (!user) return null; // Do not reveal whether the account exists.
  return issueOtp(db, sms, phone, 'reset', now);
}

export async function resetPassword(db: DB, phone: string, code: string, password: string, ip: string | null, now = Date.now()) {
  const user = one(db, 'SELECT id FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
  if (!user) throw badRequest('OTP_INVALID', 'Code is invalid or expired');
  consumeOtp(db, phone, 'reset', code, now);
  const hash = await hashPassword(password);
  tx(db, () => {
    run(db, 'UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?', hash, user.id);
    revokeAll(db, user.id);
  });
  audit(db, user.id, 'password_reset', null, ip, now);
}

export async function changePassword(db: DB, userId: number, current: string, next: string, ip: string | null) {
  const user = one(db, 'SELECT password_hash FROM users WHERE id = ?', userId);
  if (!user || !(await verifyPassword(current, user.password_hash))) throw badRequest('INVALID_CREDENTIALS', 'Current password is incorrect');
  run(db, 'UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(next), userId);
  audit(db, userId, 'password_changed', null, ip);
}

export async function deleteAccount(db: DB, userId: number, password: string, balanceCents: number, ip: string | null, now = Date.now()) {
  const user = one(db, 'SELECT * FROM users WHERE id = ?', userId);
  if (!user || !(await verifyPassword(password, user.password_hash))) throw badRequest('INVALID_CREDENTIALS', 'Password is incorrect');
  if (balanceCents > 0) throw conflict('BALANCE_NOT_ZERO', 'Withdraw your remaining balance before deleting your account');
  tx(db, () => {
    run(db, 'UPDATE users SET deleted_at = ?, phone = ? WHERE id = ?', now, `deleted:${userId}:${now}`, userId);
    run(db, 'DELETE FROM user_photos WHERE user_id = ?', userId);
    run(db, 'UPDATE users SET username = NULL WHERE id = ?', userId); // the name is free for someone else
    revokeAll(db, userId);
  });
  audit(db, userId, 'account_deleted', null, ip, now);
}
