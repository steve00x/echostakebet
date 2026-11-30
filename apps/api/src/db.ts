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
  // Crash: up to two bets per player per round (slot 0/1). The old table had
  // UNIQUE(round_id, user_id), which SQLite can't alter, so rebuild it once.
  const crashSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'crash_bets'").get() as Row | undefined)?.sql ?? '';
  if (crashSql && !crashSql.includes('slot')) {
    // SQLite's documented table-rebuild procedure: foreign keys off around it.
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE crash_bets_v2 (
        id INTEGER PRIMARY KEY,
        round_id INTEGER NOT NULL REFERENCES crash_rounds(id),
        user_id INTEGER NOT NULL REFERENCES users(id),
        stake INTEGER NOT NULL,
        auto_cashout REAL,
        cashout_at REAL,
        payout INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cashed_out', 'lost')),
        created_at INTEGER NOT NULL,
        slot INTEGER NOT NULL DEFAULT 0 CHECK (slot IN (0, 1)),
        UNIQUE (round_id, user_id, slot)
      );
      INSERT INTO crash_bets_v2 (id, round_id, user_id, stake, auto_cashout, cashout_at, payout, status, created_at, slot)
        SELECT id, round_id, user_id, stake, auto_cashout, cashout_at, payout, status, created_at, 0 FROM crash_bets;
      DROP TABLE crash_bets;
      ALTER TABLE crash_bets_v2 RENAME TO crash_bets;
      COMMIT;`);
    db.exec('PRAGMA foreign_keys = ON');
  }
  db.exec('CREATE INDEX IF NOT EXISTS crash_bets_user ON crash_bets(user_id, id)');
  // ---- Player features: bonuses, referrals, push, partial cash-out, bet builder, edit bet, streams ----
  db.exec(`CREATE TABLE IF NOT EXISTS free_bets (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL,
    min_odds REAL NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'used', 'expired', 'revoked')),
    expires_at INTEGER NOT NULL,
    source_key TEXT UNIQUE,
    used_bet_id INTEGER,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS free_bets_user ON free_bets(user_id, status)');
  db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS push_user ON push_subscriptions(user_id)');
  addColumn('users', 'referral_code', 'TEXT');
  addColumn('users', 'referred_by', 'INTEGER');
  addColumn('users', 'prefs', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_referral ON users(referral_code) WHERE referral_code IS NOT NULL');
  addColumn('bets', 'free_bet_id', 'INTEGER');
  addColumn('bets', 'builder', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('bets', 'parent_bet_id', 'INTEGER');
  addColumn('bets', 'cashed_out_part', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('matches', 'stream_url', 'TEXT');
  addColumn('matches', 'reminded', 'INTEGER NOT NULL DEFAULT 0');

  // Refresh the original crash promo copy on databases seeded before the redesign.
  db.prepare("UPDATE promotions SET title = 'Ride the Comet', summary = 'Our original crash game: two bets a round, cash out before it crashes.' WHERE slug = 'crash-rocket' AND summary LIKE '%flies away%'").run();
  db.exec("CREATE INDEX IF NOT EXISTS crash_bets_wins ON crash_bets(status, created_at)");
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
