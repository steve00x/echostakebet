// Usage: npm run make-admin -- 0712345678 [--role=ceo|director|finance|support|trader] [--revoke | --reset-2fa]
// Grants (or revokes) the admin role for an existing, verified account.
// --reset-2fa turns off two-step login for that account (lost phone); the
// admin then sets it up again on their next visit to the admin area.
import { config } from './config.ts';
import { one, openDb, run } from './db.ts';
import { normalizeKenyanPhone } from '../../../packages/shared/phone.ts';

const arg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const phone = arg ? normalizeKenyanPhone(arg) : null;
if (!phone) {
  console.error('Usage: npm run make-admin -- <phone> [--role=ceo|director|finance|support|trader] [--revoke | --reset-2fa]');
  process.exit(1);
}
const revoke = process.argv.includes('--revoke');
const roleArg = process.argv.find((a) => a.startsWith('--role='))?.slice(7) ?? 'ceo';
const ROLES = ['ceo', 'director', 'finance', 'support', 'trader'];
if (!ROLES.includes(roleArg)) {
  console.error('Role must be one of: ' + ROLES.join(', '));
  process.exit(1);
}
const reset2fa = process.argv.includes('--reset-2fa');
const db = openDb(config.dbFile);
const user = one(db, 'SELECT id, verified FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
if (!user?.verified) {
  console.error('No verified account with that phone number. Register and verify it first.');
  process.exit(1);
}
if (reset2fa) {
  run(db, 'UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = ?', user.id);
  run(db, 'UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', user.id);
  run(db, "INSERT INTO audit_log (user_id, action, detail, created_at) VALUES (?, 'mfa_reset_cli', NULL, ?)", user.id, Date.now());
  console.log(`Two-step login is off for ${arg}. They have been logged out everywhere and must set it up again.`);
} else {
  run(db, 'UPDATE users SET role = ?, admin_role = ? WHERE id = ?', revoke ? 'user' : 'admin', revoke ? null : roleArg, user.id);
  run(db, 'INSERT INTO audit_log (user_id, action, detail, created_at) VALUES (?, ?, ?, ?)', user.id, revoke ? 'admin_revoked_cli' : 'admin_granted_cli', null, Date.now());
  console.log(`${arg} is ${revoke ? 'no longer an admin' : `now an admin (${roleArg.toUpperCase() === 'CEO' ? 'CEO' : roleArg[0]!.toUpperCase() + roleArg.slice(1)})`}.`);
}
db.close();
