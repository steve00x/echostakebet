import { ensureMultibookSchema } from './services/multibook/schema.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = DatabaseSync;
export type Param = string | number | bigint | null | Uint8Array;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function openDb(file: string): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  ensureMultibookSchema(db);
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

  // ---- Promotion artwork (optional banner image) ----
  addColumn('promotions', 'image', 'TEXT');
  db.prepare("UPDATE promotions SET image = '/crash-hero.jpg' WHERE slug = 'crash-rocket' AND image IS NULL").run();

  // ---- Remember me ----
  addColumn('refresh_tokens', 'remember', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('refresh_tokens', 'replaced_at', 'INTEGER'); // set when rotated (not on logout)

  // ---- Admin roles: CEO, Director, Finance, Support, Trader ----
  addColumn('users', 'admin_role', 'TEXT');
  // Admins from before roles existed keep full access.
  db.exec("UPDATE users SET admin_role = 'ceo' WHERE role = 'admin' AND admin_role IS NULL");

  // ---- Withdrawal review (held withdrawals wait for an admin) ----
  addColumn('payments', 'review_status', 'TEXT'); // null | 'held' | 'approved' | 'rejected'
  addColumn('payments', 'review_reasons', 'TEXT'); // JSON string[]
  addColumn('payments', 'reviewed_by', 'INTEGER');
  addColumn('payments', 'reviewed_at', 'INTEGER');
  db.exec("CREATE INDEX IF NOT EXISTS payments_review ON payments(review_status) WHERE review_status IS NOT NULL");

  // ---- Two-step login (authenticator app codes) ----
  addColumn('users', 'totp_secret', 'TEXT'); // encrypted
  addColumn('users', 'totp_pending', 'TEXT'); // encrypted, during setup
  addColumn('users', 'totp_enabled_at', 'INTEGER');
  addColumn('users', 'totp_last_step', 'INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS mfa_challenges (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    token_hash TEXT NOT NULL UNIQUE,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`);
  addColumn('mfa_challenges', 'remember', 'INTEGER NOT NULL DEFAULT 1');

  // ---- Virtual football ----
  db.exec(`CREATE TABLE IF NOT EXISTS virtual_rounds (
    id INTEGER PRIMARY KEY,
    server_seed TEXT NOT NULL,
    seed_hash TEXT NOT NULL,
    kickoff_at INTEGER NOT NULL UNIQUE,
    ends_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'playing', 'done')),
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS virtual_matches (
    id INTEGER PRIMARY KEY,
    round_id INTEGER NOT NULL REFERENCES virtual_rounds(id),
    idx INTEGER NOT NULL,
    home TEXT NOT NULL,
    away TEXT NOT NULL,
    odds TEXT NOT NULL,
    goals TEXT NOT NULL,
    home_score INTEGER NOT NULL,
    away_score INTEGER NOT NULL,
    UNIQUE (round_id, idx)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS virtual_bets (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    round_id INTEGER NOT NULL REFERENCES virtual_rounds(id),
    selections TEXT NOT NULL,
    stake INTEGER NOT NULL,
    excise INTEGER NOT NULL,
    total_odds REAL NOT NULL,
    potential_win INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')),
    payout INTEGER NOT NULL DEFAULT 0,
    wht INTEGER NOT NULL DEFAULT 0,
    idempotency_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    settled_at INTEGER,
    UNIQUE (user_id, idempotency_key)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS virtual_bets_round ON virtual_bets(round_id, status)');
  db.exec('CREATE INDEX IF NOT EXISTS virtual_bets_user ON virtual_bets(user_id, id)');

  // ---- Casino (dice, mines): provably fair with server seed + client seed + nonce ----
  db.exec(`CREATE TABLE IF NOT EXISTS casino_seeds (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    server_seed TEXT NOT NULL,
    server_hash TEXT NOT NULL,
    client_seed TEXT NOT NULL,
    nonce INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    revealed_at INTEGER
  )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS casino_seeds_active ON casino_seeds(user_id) WHERE active = 1');
  db.exec(`CREATE TABLE IF NOT EXISTS casino_rounds (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    game TEXT NOT NULL CHECK (game IN ('dice', 'mines')),
    seed_id INTEGER NOT NULL REFERENCES casino_seeds(id),
    nonce INTEGER NOT NULL,
    stake INTEGER NOT NULL,
    params TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT '{}',
    multiplier REAL NOT NULL DEFAULT 0,
    payout INTEGER NOT NULL DEFAULT 0,
    wht INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('active', 'won', 'lost')),
    created_at INTEGER NOT NULL,
    settled_at INTEGER
  )`);
  // New games widen the game check (SQLite can't alter a CHECK, so rebuild once).
  const casinoSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'casino_rounds'").get() as Row | undefined)?.sql ?? '';
  if (casinoSql && !casinoSql.includes("'wheel'")) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`BEGIN IMMEDIATE;
      DROP INDEX IF EXISTS casino_one_active_mines;
      CREATE TABLE casino_rounds_v2 (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        game TEXT NOT NULL CHECK (game IN ('dice', 'mines', 'twodice', 'wheel')),
        seed_id INTEGER NOT NULL REFERENCES casino_seeds(id),
        nonce INTEGER NOT NULL,
        stake INTEGER NOT NULL,
        params TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT '{}',
        multiplier REAL NOT NULL DEFAULT 0,
        payout INTEGER NOT NULL DEFAULT 0,
        wht INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('active', 'won', 'lost')),
        created_at INTEGER NOT NULL,
        settled_at INTEGER
      );
      INSERT INTO casino_rounds_v2 SELECT id, user_id, game, seed_id, nonce, stake, params, state, multiplier, payout, wht, status, created_at, settled_at FROM casino_rounds;
      DROP TABLE casino_rounds;
      ALTER TABLE casino_rounds_v2 RENAME TO casino_rounds;
      COMMIT;`);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS casino_one_active_mines ON casino_rounds(user_id) WHERE game = 'mines' AND status = 'active'");
  }
  db.exec('CREATE INDEX IF NOT EXISTS casino_rounds_user ON casino_rounds(user_id, id)');

  // ---- Paybill (C2B) payments that could not be matched to an account ----
  db.exec(`CREATE TABLE IF NOT EXISTS paybill_unmatched (
    id INTEGER PRIMARY KEY,
    trans_id TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL,
    bill_ref TEXT,
    msisdn TEXT,
    payer_name TEXT,
    created_at INTEGER NOT NULL,
    resolved_user_id INTEGER,
    resolved_by INTEGER,
    resolved_at INTEGER
  )`);

  // ---- Admin payouts: real M-Pesa (B2C) sent by an admin to any number ----
  db.exec(`CREATE TABLE IF NOT EXISTS admin_payouts (
    id INTEGER PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES users(id),
    phone TEXT NOT NULL,
    amount INTEGER NOT NULL,
    reason TEXT NOT NULL,
    originator_id TEXT NOT NULL UNIQUE,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
    receipt TEXT,
    failure_reason TEXT,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  )`);

  // ---- Ludo against the computer ----
  db.exec(`CREATE TABLE IF NOT EXISTS ludo_games (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    mode TEXT NOT NULL CHECK (mode IN ('quick', 'classic')),
    stake INTEGER NOT NULL,
    multiplier REAL NOT NULL,
    server_seed TEXT NOT NULL,
    server_hash TEXT NOT NULL,
    client_seed TEXT NOT NULL,
    state TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'won', 'lost')),
    payout INTEGER NOT NULL DEFAULT 0,
    wht INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    settled_at INTEGER
  )`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ludo_one_active ON ludo_games(user_id) WHERE status = 'active'");
  db.exec('CREATE INDEX IF NOT EXISTS ludo_user ON ludo_games(user_id, id)');
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS casino_one_active_mines ON casino_rounds(user_id) WHERE game = 'mines' AND status = 'active'");

  // ---- Two-person approval for big amounts ----
  addColumn('admin_payouts', 'approval', 'TEXT'); // null (not needed) | 'waiting' | 'approved' | 'rejected'
  addColumn('admin_payouts', 'approved_by', 'INTEGER');
  addColumn('admin_payouts', 'approved_at', 'INTEGER');
  addColumn('payments', 'first_approved_by', 'INTEGER');
  addColumn('payments', 'first_approved_at', 'INTEGER');

  // ---- Questions we ask Safaricom: business balance, status of a stuck withdrawal ----
  db.exec(`CREATE TABLE IF NOT EXISTS mpesa_checks (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('balance', 'status')),
    payment_id INTEGER,
    requested_by INTEGER,
    status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
    result TEXT,
    message TEXT,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS mpesa_checks_payment ON mpesa_checks(payment_id) WHERE payment_id IS NOT NULL');

  // ---- Player profile: notes and tags ----
  addColumn('users', 'tags', 'TEXT'); // JSON string[]
  addColumn('users', 'username', 'TEXT'); // shown to other players instead of the masked number
  addColumn('users', 'username_changed_at', 'INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username COLLATE NOCASE) WHERE username IS NOT NULL');
  addColumn('users', 'avatar', 'TEXT'); // a built-in avatar key; null = the default for the account
  // ---- Player chat: private (dm) and group conversations ----
  // Players are told CEO and Directors can read every chat; each staff read is audited.
  db.exec(`CREATE TABLE IF NOT EXISTS chat_conversations (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('dm', 'group')),
    name TEXT,
    dm_key TEXT UNIQUE,
    invite_code TEXT UNIQUE,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    last_message_at INTEGER
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_members (
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    joined_at INTEGER NOT NULL,
    last_read_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, user_id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members(user_id)');
  db.exec(`CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    deleted_by INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS chat_messages_conv ON chat_messages(conversation_id, id)');
  db.exec('CREATE INDEX IF NOT EXISTS chat_messages_user ON chat_messages(user_id, created_at)');
  db.exec(`CREATE TABLE IF NOT EXISTS chat_blocks (
    user_id INTEGER NOT NULL REFERENCES users(id),
    blocked_id INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, blocked_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_reports (
    id INTEGER PRIMARY KEY,
    message_id INTEGER NOT NULL REFERENCES chat_messages(id),
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    reporter_id INTEGER NOT NULL REFERENCES users(id),
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    outcome TEXT,
    created_at INTEGER NOT NULL,
    resolved_by INTEGER,
    resolved_at INTEGER,
    UNIQUE (message_id, reporter_id)
  )`);
  // Photos and voice notes sent in chat (served only to members of that chat, and to moderators).
  db.exec(`CREATE TABLE IF NOT EXISTS chat_media (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    uploader_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'audio')),
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    size INTEGER NOT NULL,
    duration_ms INTEGER,
    width INTEGER,
    height INTEGER,
    created_at INTEGER NOT NULL
  )`);
  addColumn('chat_messages', 'media_id', 'INTEGER');
  // Group profile and settings (who may edit info, send, add members; approve new members).
  addColumn('chat_conversations', 'description', 'TEXT');
  addColumn('chat_conversations', 'photo_media_id', 'INTEGER');
  addColumn('chat_conversations', 'photo_at', 'INTEGER');
  addColumn('chat_conversations', 'set_edit_info', "TEXT NOT NULL DEFAULT 'admins'");
  addColumn('chat_conversations', 'set_send', "TEXT NOT NULL DEFAULT 'all'");
  addColumn('chat_conversations', 'set_add', "TEXT NOT NULL DEFAULT 'admins'");
  addColumn('chat_conversations', 'set_approve', 'INTEGER NOT NULL DEFAULT 0');
  // Replies, group notices ("Bea added Dee"), edits (moderators keep every version),
  // reactions (one per person per message) and messages flagged automatically.
  addColumn('chat_messages', 'reply_to', 'INTEGER');
  addColumn('chat_messages', 'event', 'TEXT'); // JSON for group notices; null for normal messages
  addColumn('chat_messages', 'edited_at', 'INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS chat_message_edits (
    id INTEGER PRIMARY KEY,
    message_id INTEGER NOT NULL REFERENCES chat_messages(id),
    body TEXT NOT NULL,
    edited_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_reactions (
    message_id INTEGER NOT NULL REFERENCES chat_messages(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_flags (
    message_id INTEGER PRIMARY KEY REFERENCES chat_messages(id),
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    reasons TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    outcome TEXT,
    created_at INTEGER NOT NULL,
    resolved_by INTEGER,
    resolved_at INTEGER
  )`);
  addColumn('users', 'chat_read_receipts', 'INTEGER NOT NULL DEFAULT 1');
  // Online status: shown to people you know unless you turn it off; when you were last active.
  addColumn('users', 'chat_show_online', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('users', 'last_seen_at', 'INTEGER');
  // Per-member chat choices: muted until (ms; far future = always), pinned (when), archived.
  addColumn('chat_members', 'muted_until', 'INTEGER');
  addColumn('chat_members', 'pinned_at', 'INTEGER');
  addColumn('chat_members', 'archived', 'INTEGER NOT NULL DEFAULT 0');
  // Badges: VIP (gold crown) until this time; blue tick given by the CEO (staff always have it).
  addColumn('users', 'vip_until', 'INTEGER');
  addColumn('users', 'blue_tick', 'INTEGER NOT NULL DEFAULT 0');
  // Voice calls between players who already chat privately (WebRTC; the server only passes the setup messages).
  db.exec(`CREATE TABLE IF NOT EXISTS chat_calls (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    caller_id INTEGER NOT NULL REFERENCES users(id),
    callee_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL CHECK (status IN ('ringing', 'active', 'ended', 'missed', 'declined')),
    started_at INTEGER NOT NULL,
    answered_at INTEGER,
    ended_at INTEGER,
    reported_by INTEGER,
    report_reason TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS chat_calls_caller ON chat_calls(caller_id, started_at)');
  db.exec('CREATE INDEX IF NOT EXISTS chat_calls_status ON chat_calls(status)');
  addColumn('chat_calls', 'video', 'INTEGER NOT NULL DEFAULT 0');
  // One-time secret so "Decline" on the phone's call alert can end the call without opening the app.
  addColumn('chat_calls', 'push_token', 'TEXT');
  addColumn('users', 'chat_wallpaper', 'TEXT');
  // Admin-run real leagues (no data feed covers them): team ratings that price the
  // matches, fixtures waiting for a kick-off time, and results entered by one admin
  // and confirmed by another before bets settle.
  db.exec(`CREATE TABLE IF NOT EXISTS local_team_ratings (
    competition_id INTEGER NOT NULL REFERENCES competitions(id),
    team TEXT NOT NULL,
    rating REAL NOT NULL,
    PRIMARY KEY (competition_id, team)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS local_fixtures (
    id INTEGER PRIMARY KEY,
    competition_id INTEGER NOT NULL REFERENCES competitions(id),
    home TEXT NOT NULL,
    away TEXT NOT NULL,
    match_date TEXT NOT NULL,
    match_id INTEGER REFERENCES matches(id),
    created_by INTEGER,
    created_at INTEGER NOT NULL
  )`);
  // A trader's own 1X2 price for one admin-run match (instead of the ratings).
  db.exec(`CREATE TABLE IF NOT EXISTS local_price_overrides (
    match_id INTEGER PRIMARY KEY REFERENCES matches(id),
    p_home REAL NOT NULL,
    p_draw REAL NOT NULL,
    p_away REAL NOT NULL,
    set_by INTEGER NOT NULL,
    set_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS local_results (
    match_id INTEGER PRIMARY KEY REFERENCES matches(id),
    home_score INTEGER NOT NULL,
    away_score INTEGER NOT NULL,
    entered_by INTEGER NOT NULL,
    entered_at INTEGER NOT NULL,
    confirmed_by INTEGER,
    confirmed_at INTEGER
  )`);
  // A league table as it officially stood on a date (typed in by an admin); results
  // EchoStake records after that date are added on top.
  db.exec(`CREATE TABLE IF NOT EXISTS league_table_base (
    competition_id INTEGER NOT NULL REFERENCES competitions(id),
    team TEXT NOT NULL,
    won INTEGER NOT NULL,
    drawn INTEGER NOT NULL,
    lost INTEGER NOT NULL,
    gf INTEGER NOT NULL,
    ga INTEGER NOT NULL,
    PRIMARY KEY (competition_id, team)
  )`);
  // The data feed (apifootball.com): which of its matches is which of ours, and each league's last sync.
  db.exec(`CREATE TABLE IF NOT EXISTS local_feed_links (
    feed_id TEXT PRIMARY KEY,
    competition_id INTEGER NOT NULL REFERENCES competitions(id),
    match_id INTEGER REFERENCES matches(id),
    postponed_at INTEGER
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS local_feed_state (
    competition_id INTEGER PRIMARY KEY REFERENCES competitions(id),
    last_at INTEGER NOT NULL,
    last_ok_at INTEGER,
    report TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS league_table_base_meta (
    competition_id INTEGER PRIMARY KEY REFERENCES competitions(id),
    as_of INTEGER NOT NULL,
    set_by INTEGER NOT NULL,
    set_at INTEGER NOT NULL
  )`);
  // Group voice calls (up to 8 people talking; each phone connects directly to the others).
  db.exec(`CREATE TABLE IF NOT EXISTS chat_group_calls (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    started_by INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL CHECK (status IN ('active', 'ended')),
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS chat_group_calls_conv ON chat_group_calls(conversation_id, status)');
  db.exec(`CREATE TABLE IF NOT EXISTS chat_group_call_members (
    call_id INTEGER NOT NULL REFERENCES chat_group_calls(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    state TEXT NOT NULL CHECK (state IN ('ringing', 'joined', 'left', 'declined', 'missed')),
    rung_at INTEGER,
    joined_at INTEGER,
    left_at INTEGER,
    seen_at INTEGER,
    PRIMARY KEY (call_id, user_id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS chat_group_call_members_user ON chat_group_call_members(user_id, state)');
  // New accounts (under settings.callsMinAccountHours old) ask before they can call someone.
  db.exec(`CREATE TABLE IF NOT EXISTS chat_call_permits (
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    requester_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL CHECK (status IN ('pending', 'allowed', 'declined')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    PRIMARY KEY (conversation_id, requester_id)
  )`);
  addColumn('chat_media', 'expires_at', 'INTEGER');
  // Status: 24-hour photo or text posts for your private-chat contacts.
  db.exec(`CREATE TABLE IF NOT EXISTS chat_statuses (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('text', 'image')),
    body TEXT,
    bg TEXT NOT NULL DEFAULT 'emerald',
    mime TEXT,
    data BLOB,
    width INTEGER,
    height INTEGER,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    deleted_at INTEGER,
    removed_at INTEGER,
    removed_by INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS chat_statuses_user ON chat_statuses(user_id, expires_at)');
  // Who sees a status: 'contacts' (private-chat contacts, the default) or 'everyone' on EchoStake chat.
  addColumn('chat_statuses', 'audience', "TEXT NOT NULL DEFAULT 'contacts'");
  db.exec(`CREATE TABLE IF NOT EXISTS chat_status_views (
    status_id INTEGER NOT NULL REFERENCES chat_statuses(id),
    viewer_id INTEGER NOT NULL REFERENCES users(id),
    viewed_at INTEGER NOT NULL,
    PRIMARY KEY (status_id, viewer_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_status_reports (
    id INTEGER PRIMARY KEY,
    status_id INTEGER NOT NULL REFERENCES chat_statuses(id),
    reporter_id INTEGER,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at INTEGER NOT NULL
  )`);
  // Video clips: widen the "kind" checks on the media and status tables. SQLite can't
  // change a CHECK in place, so the table is rebuilt once (rows and indexes kept).
  const widenCheck = (table: string, from: string, to: string) => {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as Row | undefined;
    if (!row || !String(row.sql).includes(from)) return;
    const indexes = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table) as Row[]).map((r) => String(r.sql));
    const createNew = String(row.sql).replace(from, to).replace(new RegExp(`^CREATE TABLE (IF NOT EXISTS )?"?${table}"?`), `CREATE TABLE ${table}__new`);
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec('BEGIN');
      db.exec(createNew);
      db.exec(`INSERT INTO ${table}__new SELECT * FROM ${table}`);
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${table}__new RENAME TO ${table}`);
      for (const ix of indexes) db.exec(ix);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  };
  widenCheck('chat_media', "kind IN ('image', 'audio')", "kind IN ('image', 'audio', 'video')");
  widenCheck('chat_statuses', "kind IN ('text', 'image')", "kind IN ('text', 'image', 'video')");
  db.exec(`CREATE TABLE IF NOT EXISTS chat_join_requests (
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    added_by INTEGER REFERENCES users(id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, user_id)
  )`);
  addColumn('users', 'chat_banned_until', 'INTEGER');
  addColumn('users', 'chat_ban_reason', 'TEXT');
  addColumn('users', 'chat_accepted_at', 'INTEGER');
  addColumn('users', 'chat_findable_by_phone', 'INTEGER NOT NULL DEFAULT 1'); // can others find you by your full number // when they read and accepted how chat works
  // ---- EchoStake Pool (free: XP, coins for looks, rankings) ----
  db.exec(`CREATE TABLE IF NOT EXISTS pool_profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    xp INTEGER NOT NULL DEFAULT 0,
    coins INTEGER NOT NULL DEFAULT 0,
    rating INTEGER NOT NULL DEFAULT 1200,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    best_streak INTEGER NOT NULL DEFAULT 0,
    pots INTEGER NOT NULL DEFAULT 0,
    shots INTEGER NOT NULL DEFAULT 0,
    practice_shots INTEGER NOT NULL DEFAULT 0,
    practice_pots INTEGER NOT NULL DEFAULT 0,
    owned TEXT NOT NULL DEFAULT '[]',
    equipped TEXT NOT NULL DEFAULT '{}',
    achievements TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS pool_matches (
    id INTEGER PRIMARY KEY,
    mode TEXT NOT NULL CHECK (mode IN ('quick', 'friends', 'tournament')),
    status TEXT NOT NULL CHECK (status IN ('waiting', 'playing', 'finished', 'cancelled')),
    code TEXT UNIQUE,
    p1 INTEGER REFERENCES users(id),
    p2 INTEGER REFERENCES users(id),
    bot1 TEXT,
    bot2 TEXT,
    bot_level INTEGER,
    state TEXT NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0,
    turn_started_at INTEGER,
    winner INTEGER,
    end_reason TEXT,
    tournament_id INTEGER,
    round INTEGER,
    slot INTEGER,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS pool_matches_status ON pool_matches(status, mode)');
  db.exec('CREATE INDEX IF NOT EXISTS pool_matches_p1 ON pool_matches(p1, id)');
  db.exec('CREATE INDEX IF NOT EXISTS pool_matches_p2 ON pool_matches(p2, id)');
  db.exec(`CREATE TABLE IF NOT EXISTS pool_shots (
    id INTEGER PRIMARY KEY,
    match_id INTEGER NOT NULL REFERENCES pool_matches(id),
    seq INTEGER NOT NULL,
    player INTEGER NOT NULL,
    shot TEXT NOT NULL,
    outcome TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS pool_tournaments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    prize INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'running', 'finished')),
    round INTEGER NOT NULL DEFAULT 0,
    winner_user INTEGER,
    winner_name TEXT,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS pool_tournament_players (
    tournament_id INTEGER NOT NULL REFERENCES pool_tournaments(id),
    seat INTEGER NOT NULL,
    user_id INTEGER REFERENCES users(id),
    bot TEXT,
    out_round INTEGER,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, seat)
  )`);
  // A photo the player uploaded: private, shown only to that player.
  db.exec(`CREATE TABLE IF NOT EXISTS user_photos (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS player_notes (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    admin_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS player_notes_user ON player_notes(user_id, id)');

  // ---- Support inbox ----
  db.exec(`CREATE TABLE IF NOT EXISTS support_tickets (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    subject TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT 'other',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
    assigned_to INTEGER,
    player_unread INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS support_tickets_user ON support_tickets(user_id, id)');
  db.exec('CREATE INDEX IF NOT EXISTS support_tickets_status ON support_tickets(status, updated_at)');
  db.exec(`CREATE TABLE IF NOT EXISTS support_messages (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
    author_id INTEGER NOT NULL REFERENCES users(id),
    staff INTEGER NOT NULL DEFAULT 0,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS support_messages_ticket ON support_messages(ticket_id, id)');

  // ---- Bonus campaigns: promo codes and free bets to groups of players ----
  db.exec(`CREATE TABLE IF NOT EXISTS promo_codes (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL,
    min_odds REAL NOT NULL,
    days_valid INTEGER NOT NULL,
    max_uses INTEGER NOT NULL,
    uses INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS promo_redemptions (
    code_id INTEGER NOT NULL REFERENCES promo_codes(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (code_id, user_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    segment TEXT NOT NULL,
    amount INTEGER NOT NULL,
    min_odds REAL NOT NULL,
    days_valid INTEGER NOT NULL,
    message TEXT,
    recipients INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`);

  // ---- Deposits read from the business phone's M-PESA SMS ----
  addColumn('paybill_unmatched', 'source', "TEXT NOT NULL DEFAULT 'paybill'");
  addColumn('paybill_unmatched', 'fee', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('paybill_unmatched', 'note', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS sms_inbox (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    sender TEXT,
    code TEXT,
    amount INTEGER,
    payer_phone TEXT,
    payer_name TEXT,
    status TEXT NOT NULL CHECK (status IN ('credited', 'unmatched', 'held', 'duplicate', 'unreadable')),
    user_id INTEGER,
    raw TEXT,
    note TEXT,
    sms_at INTEGER,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS sms_inbox_code ON sms_inbox(code)');

  // ---- Withdrawals paid by hand from the business phone (Daraja off) ----
  addColumn('payments', 'manual_state', 'TEXT'); // null | 'queued' | 'sending'
  addColumn('payments', 'manual_by', 'INTEGER');
  addColumn('payments', 'manual_at', 'INTEGER');
  // "Sent to" M-PESA SMS from the business phone: each one closes a withdrawal, or waits to be linked.
  db.exec(`CREATE TABLE IF NOT EXISTS mpesa_sent (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL,
    phone TEXT,
    name TEXT,
    cost INTEGER,
    payment_id INTEGER,
    linked_by INTEGER,
    note TEXT,
    sms_at INTEGER,
    created_at INTEGER NOT NULL
  )`);

  // ---- "I've paid": a player gives the M-PESA code of a deposit ----
  db.exec(`CREATE TABLE IF NOT EXISTS deposit_claims (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    code TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'credited', 'review', 'rejected')),
    payment_id INTEGER,
    note TEXT,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by INTEGER,
    UNIQUE (user_id, code)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS deposit_claims_code ON deposit_claims(code)');
  // ---- Business lines: which phone/line an M-PESA SMS came from ----
  addColumn('sms_inbox', 'line', 'TEXT');
  // When the player whose number fits a hidden-number deposit was asked for the M-PESA code.
  addColumn('sms_inbox', 'reminded_at', 'INTEGER');
  addColumn('mpesa_sent', 'line', 'TEXT');
  addColumn('paybill_unmatched', 'claimed_by', 'INTEGER');
  // ---- Admin alerts (throttled per kind) ----
  db.exec('CREATE TABLE IF NOT EXISTS admin_alerts (kind TEXT PRIMARY KEY, last_at INTEGER NOT NULL)');

  // ---- Share codes for placed bets (the selections, never the stake) ----
  addColumn('bets', 'share_code', 'TEXT');

  // ---- Crash: the house edge each round is played with ----
  addColumn('crash_rounds', 'edge', 'REAL');
  addColumn('crash_rounds', 'capped_at', 'REAL'); // multiplier where the round payout limit cashed everyone out

  // ---- Risk: big-bet alerts the traders have seen ----
  addColumn('bets', 'risk_seen_by', 'INTEGER');

  // ---- Jarvis (the owner's EV bot) in chat: each admin's own thread with the bot ----
  db.exec(`CREATE TABLE IF NOT EXISTS evbot_jarvis (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    from_me INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS evbot_jarvis_user ON evbot_jarvis(user_id, id)');

  // ---- Auto Bet: a player's own rule that places single bets for them (services/autobet.ts) ----
  db.exec(`CREATE TABLE IF NOT EXISTS auto_bet_rules (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    rule TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    stopped_reason TEXT,
    summary_day INTEGER
  )`);
  addColumn('bets', 'auto_bet', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('auto_bet_rules', 'renew_reminded', 'INTEGER'); // the expiry a "renew?" reminder was sent for

  // ---- Price check (services/pricecheck.ts): the sharp book's fair prices at the last odds fetch ----
  addColumn('matches', 'sharp', 'TEXT');
  addColumn('matches', 'priced_at', 'INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS bets_auto ON bets(user_id, auto_bet, created_at)');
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
