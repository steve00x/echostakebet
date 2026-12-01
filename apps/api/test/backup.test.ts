import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { run } from '../src/db.ts';
import { config } from '../src/config.ts';
import { backupIfDue, backupNow } from '../src/services/backup.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'es-backup-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('database backups', () => {
  it('writes a readable copy, a second copy, and keeps only the newest files', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 250);
    const dir = tmp();
    const copyDir = tmp();
    const day = 86_400_000;
    const base = Date.UTC(2026, 11, 1, 0, 0);
    for (let i = 0; i < 4; i++) backupNow(t.db, { dir, copyDir, keep: 3 }, base + i * day);
    const files = readdirSync(dir).sort();
    expect(files).toEqual(['echostake-2026-12-02_0300.db', 'echostake-2026-12-03_0300.db', 'echostake-2026-12-04_0300.db']);
    expect(readdirSync(copyDir)).toHaveLength(3);

    const copy = new DatabaseSync(join(dir, files.at(-1)!), { readOnly: true });
    const bal = copy.prepare('SELECT SUM(amount) AS b FROM ledger WHERE user_id = ?').get(u.userId) as { b: number };
    expect(bal.b).toBe(25_000);
    copy.close();

    // Only once a day.
    expect(backupIfDue(t.db, { dir, keep: 3 }, base + 3 * day + 3600_000)).toBeNull();
    expect(backupIfDue(t.db, { dir, keep: 3 }, base + 4 * day + 1)).not.toBeNull();
  });

  it('lets an admin list backups and make one now', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
    const dir = tmp();
    const old = config.backup.dir;
    config.backup.dir = dir;
    try {
      const h = { authorization: `Bearer ${a.token}` };
      const made = (await t.app.inject({ method: 'POST', url: '/api/v1/admin/backups', headers: h })).json();
      expect(existsSync(join(dir, made.backup.name))).toBe(true);
      const st = (await t.app.inject({ url: '/api/v1/admin/backups', headers: h })).json();
      expect(st.files).toHaveLength(1);
      expect(st.last.name).toBe(made.backup.name);
    } finally {
      config.backup.dir = old;
    }
  });
});
