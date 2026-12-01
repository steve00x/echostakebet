// Daily database backups. SQLite's VACUUM INTO writes a consistent copy while
// the site keeps running. A second copy can go to another folder (for example
// a OneDrive / Google Drive folder that syncs to the cloud).
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { one, run, type DB } from '../db.ts';
import { config } from '../config.ts';

const PREFIX = 'echostake-';
const DAY = 86_400_000;
const EAT = 3 * 3600_000;

export interface BackupInfo { name: string; size: number; createdAt: number; copied: boolean }
export interface BackupOptions { dir?: string; copyDir?: string; keep?: number }

const opts = (o: BackupOptions = {}) => ({
  dir: resolve(o.dir ?? config.backup.dir),
  copyDir: (o.copyDir ?? config.backup.copyDir) ? resolve(o.copyDir ?? config.backup.copyDir) : '',
  keep: Math.max(1, o.keep ?? config.backup.keep),
});

function stamp(now: number): string {
  // Nairobi time, e.g. 2026-12-01_0300
  return new Date(now + EAT).toISOString().slice(0, 16).replace('T', '_').replace(':', '');
}

function list(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db')).sort();
}

/** Makes a backup now. Returns the new file's info. */
export function backupNow(db: DB, o: BackupOptions = {}, now = Date.now()): BackupInfo {
  const { dir, copyDir, keep } = opts(o);
  mkdirSync(dir, { recursive: true });
  let name = `${PREFIX}${stamp(now)}.db`;
  for (let i = 2; existsSync(join(dir, name)); i++) name = `${PREFIX}${stamp(now)}-${i}.db`;
  const file = join(dir, name);
  // VACUUM INTO takes a file name literal; escape quotes to be safe.
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  let copied = false;
  if (copyDir) {
    try {
      mkdirSync(copyDir, { recursive: true });
      copyFileSync(file, join(copyDir, name));
      copied = true;
      prune(copyDir, keep);
    } catch (e) {
      console.error('[backup] could not copy to the second folder:', e instanceof Error ? e.message : e);
    }
  }
  prune(dir, keep);
  run(db, "INSERT INTO settings (key, value) VALUES ('backup.last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ at: now, name, copied }));
  return { name, size: statSync(file).size, createdAt: now, copied };
}

function prune(dir: string, keep: number) {
  const files = list(dir);
  for (const f of files.slice(0, Math.max(0, files.length - keep))) unlinkSync(join(dir, f));
}

export function lastBackup(db: DB): { at: number; name: string; copied: boolean } | null {
  const r = one(db, "SELECT value FROM settings WHERE key = 'backup.last'");
  return r ? JSON.parse(r.value) : null;
}

/** Runs a backup when the last one is a day old (or there is none). */
export function backupIfDue(db: DB, o: BackupOptions = {}, now = Date.now()): BackupInfo | null {
  const last = lastBackup(db);
  if (last && now - last.at < DAY) return null;
  return backupNow(db, o, now);
}

export function backupStatus(db: DB, o: BackupOptions = {}) {
  const { dir, copyDir, keep } = opts(o);
  const copies = new Set(copyDir ? list(copyDir) : []);
  const files = list(dir).reverse().map((name) => {
    const st = statSync(join(dir, name));
    return { name, size: st.size, createdAt: st.mtimeMs, copied: copies.has(name) };
  });
  return { dir, copyDir: copyDir || null, keep, last: lastBackup(db), files, isMemory: basename(config.dbFile) === ':memory:' };
}
