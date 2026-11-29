// Usage: npm run make-admin -- 0712345678 [--revoke]
// Grants (or revokes) the admin role for an existing, verified account.
import { config } from './config.ts';
import { one, openDb, run } from './db.ts';
import { normalizeKenyanPhone } from '../../../packages/shared/phone.ts';

const arg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const phone = arg ? normalizeKenyanPhone(arg) : null;
if (!phone) {
  console.error('Usage: npm run make-admin -- <phone> [--revoke]');
  process.exit(1);
}
const revoke = process.argv.includes('--revoke');
const db = openDb(config.dbFile);
const user = one(db, 'SELECT id, verified FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
if (!user?.verified) {
  console.error('No verified account with that phone number. Register and verify it first.');
  process.exit(1);
}
run(db, 'UPDATE users SET role = ? WHERE id = ?', revoke ? 'user' : 'admin', user.id);
run(db, 'INSERT INTO audit_log (user_id, action, detail, created_at) VALUES (?, ?, ?, ?)', user.id, revoke ? 'admin_revoked_cli' : 'admin_granted_cli', null, Date.now());
console.log(`${arg} is ${revoke ? 'no longer an admin' : 'now an admin'}.`);
db.close();
