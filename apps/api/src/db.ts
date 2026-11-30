import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = DatabaseSync;
type Param = string | number | bigint | null | Uint8Array;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function openDb(file: string): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Additive column migrations for databases created by earlier versions. */
function migrate(db: DB): void {
  const addColumn = (table: string, column: string, ddl: string) => {
    const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  addColumn('users', 'role', "TEXT NOT NULL DEFAULT 'user'");
  addColumn('users', 'suspended_at', 'INTEGER');
  addColumn('users', 'suspended_reason', 'TEXT');
  addColumn('matches', 'voided', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('matches', 'stats', 'TEXT');
  addColumn('sports', 'active', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('competitions', 'active', 'INTEGER NOT NULL DEFAULT 1');
  // Real-data feed: where a fixture came from and its id at the provider.
  addColumn('matches', 'source', "TEXT NOT NULL DEFAULT 'sim'");
  addColumn('matches', 'external_id', 'TEXT');
  addColumn('competitions', 'external_key', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS matches_external ON matches(external_id) WHERE external_id IS NOT NULL');
  // Fitted scoring model + per-match feed extras, used to price derived markets.
  addColumn('matches', 'model', 'TEXT');
  addColumn('matches', 'extras', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS matches_source ON matches(source, status)');
}

export const one = (db: DB, sql: string, ...p: Param[]): Row | undefined =>
  db.prepare(sql).get(...p) as Row | undefined;

export const all = (db: DB, sql: string, ...p: Param[]): Row[] => db.prepare(sql).all(...p) as Row[];

export const run = (db: DB, sql: string, ...p: Param[]) => {
  const r = db.prepare(sql).run(...p);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
};

const depth = new WeakMap<DB, number>();

/** Runs fn atomically; nested calls become savepoints. fn must be synchronous. */
export function tx<T>(db: DB, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  const sp = `sp${d}`;
  db.exec(d === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth.set(db, d + 1);
  try {
    const result = fn();
    db.exec(d === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (e) {
    db.exec(d === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  } finally {
    depth.set(db, d);
  }
}

/** Builds "?,?,?" for IN clauses. */
export const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');
