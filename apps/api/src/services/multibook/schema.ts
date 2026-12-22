// Tables for the multi-bookmaker bot (Bet Bot). Called from openDb(); safe to run on every start.
import type { DB } from '../../db.ts';

export function ensureMultibookSchema(db: DB): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS mb_books (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, tier INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'betting',
  url TEXT NOT NULL DEFAULT '', license_status TEXT NOT NULL DEFAULT 'unknown',
  sources TEXT NOT NULL DEFAULT '[]', available INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS mb_user_books (
  user_id INTEGER NOT NULL REFERENCES users(id), book_id TEXT NOT NULL REFERENCES mb_books(id),
  enabled INTEGER NOT NULL DEFAULT 0, stake_override INTEGER, PRIMARY KEY (user_id, book_id));
CREATE TABLE IF NOT EXISTS mb_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id), settings TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mb_agents (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, capabilities TEXT NOT NULL DEFAULT '{}', last_seen INTEGER, created_at INTEGER NOT NULL,
  revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS mb_agent_odds (
  user_id INTEGER NOT NULL REFERENCES users(id), book_id TEXT NOT NULL,
  fixtures TEXT NOT NULL, received_at INTEGER NOT NULL, PRIMARY KEY (user_id, book_id));
CREATE TABLE IF NOT EXISTS mb_scans (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), mode TEXT NOT NULL,
  result TEXT NOT NULL, created_at INTEGER NOT NULL, executed_at INTEGER);
CREATE TABLE IF NOT EXISTS mb_batches (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), scan_id INTEGER,
  dry_run INTEGER NOT NULL, status TEXT NOT NULL, requested INTEGER NOT NULL,
  max_errors INTEGER NOT NULL, consecutive_errors INTEGER NOT NULL DEFAULT 0, halted TEXT,
  summary_sent INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, finished_at INTEGER);
CREATE TABLE IF NOT EXISTS mb_bets (
  id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES mb_batches(id), user_id INTEGER NOT NULL,
  seq INTEGER NOT NULL, group_id TEXT, book_id TEXT NOT NULL, payload TEXT NOT NULL, stake INTEGER NOT NULL,
  status TEXT NOT NULL, detail TEXT, claimed_at INTEGER, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS mb_bets_batch ON mb_bets(batch_id, seq);
CREATE TABLE IF NOT EXISTS mb_telegram (
  user_id INTEGER PRIMARY KEY REFERENCES users(id), chat_id TEXT NOT NULL UNIQUE, linked_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mb_sure_auto (
  user_id INTEGER NOT NULL REFERENCES users(id), sure_key TEXT NOT NULL, stake INTEGER NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (user_id, sure_key));
CREATE TABLE IF NOT EXISTS mb_logins (
  user_id INTEGER NOT NULL REFERENCES users(id), book_id TEXT NOT NULL, status TEXT NOT NULL, checked_at INTEGER NOT NULL,
  alerted INTEGER NOT NULL DEFAULT 0, login_requested_at INTEGER, PRIMARY KEY (user_id, book_id));
CREATE TABLE IF NOT EXISTS mb_balances (
  user_id INTEGER NOT NULL REFERENCES users(id), book_id TEXT NOT NULL, balance REAL NOT NULL, read_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, book_id));
CREATE TABLE IF NOT EXISTS mb_learn (
  user_id INTEGER PRIMARY KEY REFERENCES users(id), profile TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mb_journal (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), source TEXT NOT NULL, bet_id INTEGER UNIQUE,
  book_id TEXT NOT NULL, match TEXT NOT NULL, league TEXT, kickoff INTEGER, market TEXT, pick TEXT NOT NULL,
  odds REAL NOT NULL, stake REAL NOT NULL, placed_at INTEGER NOT NULL, result TEXT, returned REAL, settled_at INTEGER);
CREATE INDEX IF NOT EXISTS mb_journal_user ON mb_journal(user_id, placed_at);
CREATE TABLE IF NOT EXISTS bt_fixtures (
  fixture_id TEXT PRIMARY KEY, tournament_id INTEGER, league TEXT NOT NULL, home TEXT NOT NULL, away TEXT NOT NULL,
  start_time INTEGER NOT NULL, odds_at INTEGER, settled_at INTEGER);
CREATE INDEX IF NOT EXISTS bt_fixtures_start ON bt_fixtures(start_time);
CREATE TABLE IF NOT EXISTS bt_odds (
  fixture_id TEXT NOT NULL, book TEXT NOT NULL, market TEXT NOT NULL, outcome TEXT NOT NULL, history TEXT NOT NULL,
  PRIMARY KEY (fixture_id, book, market, outcome));
CREATE TABLE IF NOT EXISTS bt_results (
  fixture_id TEXT NOT NULL, market TEXT NOT NULL, outcome TEXT NOT NULL, result TEXT NOT NULL,
  PRIMARY KEY (fixture_id, market, outcome));
CREATE TABLE IF NOT EXISTS mb_tokens (
  user_id INTEGER PRIMARY KEY REFERENCES users(id), balance INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mb_token_log (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), delta INTEGER NOT NULL, kind TEXT NOT NULL,
  ref TEXT, note TEXT, admin_id INTEGER, bets INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS mb_token_log_user ON mb_token_log(user_id, id);
CREATE INDEX IF NOT EXISTS mb_token_log_ref ON mb_token_log(ref);
CREATE TABLE IF NOT EXISTS mb_platform_prints (
  book_id TEXT PRIMARY KEY, url TEXT NOT NULL, status TEXT NOT NULL, features TEXT NOT NULL DEFAULT '[]', info TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL, read_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mb_link_codes (
  code TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
`);
  // Columns added after mb_journal first shipped.
  const cols = (db.prepare('PRAGMA table_info(mb_journal)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('settled_by')) db.exec('ALTER TABLE mb_journal ADD COLUMN settled_by TEXT');
  if (!cols.includes('score')) db.exec('ALTER TABLE mb_journal ADD COLUMN score TEXT');
  if (!cols.includes('final_score')) db.exec('ALTER TABLE mb_journal ADD COLUMN final_score TEXT');
  if (!cols.includes('sport')) db.exec("ALTER TABLE mb_journal ADD COLUMN sport TEXT NOT NULL DEFAULT 'football'");
  // The betting platform a bookmaker runs on, once an admin has confirmed it (see platforms.ts).
  const bookCols = (db.prepare('PRAGMA table_info(mb_books)').all() as { name: string }[]).map((c) => c.name);
  if (!bookCols.includes('platform')) db.exec('ALTER TABLE mb_books ADD COLUMN platform TEXT');
}
