CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  excluded_until INTEGER,
  daily_deposit_limit INTEGER,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id INTEGER PRIMARY KEY,
  phone TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS otp_phone ON otp_codes(phone, purpose, id);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Append-only ledger: a user's balance is SUM(amount).
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT,
  description TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  direction TEXT NOT NULL CHECK (direction IN ('deposit', 'withdrawal')),
  amount INTEGER NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
  provider_ref TEXT NOT NULL UNIQUE,
  receipt TEXT,
  failure_reason TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS payments_user ON payments(user_id, id);

CREATE TABLE IF NOT EXISTS sports (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  sport_id INTEGER NOT NULL REFERENCES sports(id),
  name TEXT NOT NULL,
  UNIQUE (sport_id, name)
);

CREATE TABLE IF NOT EXISTS competitions (
  id INTEGER PRIMARY KEY,
  sport_id INTEGER NOT NULL REFERENCES sports(id),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  featured INTEGER NOT NULL DEFAULT 0,
  teams TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY,
  sport_id INTEGER NOT NULL REFERENCES sports(id),
  competition_id INTEGER NOT NULL REFERENCES competitions(id),
  home TEXT NOT NULL,
  away TEXT NOT NULL,
  start_time INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'live', 'finished')),
  clock REAL NOT NULL DEFAULT 0,
  home_score INTEGER NOT NULL DEFAULT 0,
  away_score INTEGER NOT NULL DEFAULT 0,
  strength REAL NOT NULL DEFAULT 0,
  suspended_until INTEGER NOT NULL DEFAULT 0,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS matches_status ON matches(status, start_time);
CREATE INDEX IF NOT EXISTS matches_comp ON matches(competition_id, status);

CREATE TABLE IF NOT EXISTS markets (
  id INTEGER PRIMARY KEY,
  match_id INTEGER NOT NULL REFERENCES matches(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  line REAL,
  sort INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS markets_match ON markets(match_id);

CREATE TABLE IF NOT EXISTS outcomes (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  match_id INTEGER NOT NULL REFERENCES matches(id),
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  odds REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'won', 'lost', 'void'))
);
CREATE INDEX IF NOT EXISTS outcomes_match ON outcomes(match_id);

CREATE TABLE IF NOT EXISTS bets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('sports', 'jackpot')),
  stake INTEGER NOT NULL,
  excise INTEGER NOT NULL,
  total_odds REAL NOT NULL,
  potential_win INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost', 'void', 'cashed_out')),
  payout INTEGER NOT NULL DEFAULT 0,
  wht INTEGER NOT NULL DEFAULT 0,
  jackpot_id INTEGER,
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS bets_user ON bets(user_id, id);

CREATE TABLE IF NOT EXISTS bet_selections (
  id INTEGER PRIMARY KEY,
  bet_id INTEGER NOT NULL REFERENCES bets(id),
  match_id INTEGER NOT NULL REFERENCES matches(id),
  outcome_id INTEGER NOT NULL REFERENCES outcomes(id),
  odds REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost', 'void'))
);
CREATE INDEX IF NOT EXISTS selections_match ON bet_selections(match_id, status);
CREATE INDEX IF NOT EXISTS selections_bet ON bet_selections(bet_id);

CREATE TABLE IF NOT EXISTS jackpots (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  stake INTEGER NOT NULL,
  prize INTEGER NOT NULL,
  closes_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'settled')),
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);

CREATE TABLE IF NOT EXISTS jackpot_matches (
  jackpot_id INTEGER NOT NULL REFERENCES jackpots(id),
  match_id INTEGER NOT NULL REFERENCES matches(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (jackpot_id, match_id)
);

CREATE TABLE IF NOT EXISTS jackpot_picks (
  bet_id INTEGER NOT NULL REFERENCES bets(id),
  match_id INTEGER NOT NULL REFERENCES matches(id),
  pick TEXT NOT NULL CHECK (pick IN ('1', 'X', '2')),
  correct INTEGER,
  PRIMARY KEY (bet_id, match_id)
);

CREATE TABLE IF NOT EXISTS promotions (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  body TEXT NOT NULL,
  cta_label TEXT NOT NULL,
  cta_link TEXT NOT NULL,
  hue INTEGER NOT NULL,
  sort INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS share_codes (
  code TEXT PRIMARY KEY,
  outcome_ids TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS crash_rounds (
  id INTEGER PRIMARY KEY,
  server_seed TEXT NOT NULL,
  seed_hash TEXT NOT NULL,
  crash_point REAL NOT NULL,
  betting_ends_at INTEGER NOT NULL,
  started_at INTEGER,
  crashed_at INTEGER
);

CREATE TABLE IF NOT EXISTS crash_bets (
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

CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY,
  sport_id INTEGER NOT NULL REFERENCES sports(id),
  competition_id INTEGER NOT NULL REFERENCES competitions(id),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  rating REAL NOT NULL DEFAULT 0,
  UNIQUE (sport_id, name)
);

CREATE TABLE IF NOT EXISTS players (
  id INTEGER PRIMARY KEY,
  team_id INTEGER NOT NULL REFERENCES teams(id),
  name TEXT NOT NULL,
  position TEXT NOT NULL CHECK (position IN ('GK','DF','MF','FW')),
  number INTEGER NOT NULL,
  squad_index INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS players_team ON players(team_id);

CREATE TABLE IF NOT EXISTS match_events (
  id INTEGER PRIMARY KEY,
  match_id INTEGER NOT NULL REFERENCES matches(id),
  minute INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('goal','yellow','red','period')),
  side TEXT CHECK (side IN ('home','away')),
  player_id INTEGER REFERENCES players(id),
  assist_id INTEGER REFERENCES players(id),
  detail TEXT
);
CREATE INDEX IF NOT EXISTS events_match ON match_events(match_id, minute);
CREATE INDEX IF NOT EXISTS events_player ON match_events(player_id);
CREATE INDEX IF NOT EXISTS events_assist ON match_events(assist_id);
CREATE INDEX IF NOT EXISTS matches_home ON matches(sport_id, home);
CREATE INDEX IF NOT EXISTS matches_away ON matches(sport_id, away);

CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('team','competition')),
  ref_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, ref_id)
);
CREATE INDEX IF NOT EXISTS favorites_ref ON favorites(kind, ref_id);

CREATE TABLE IF NOT EXISTS broadcasts (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT,
  audience TEXT NOT NULL,
  sent_count INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT,
  broadcast_id INTEGER REFERENCES broadcasts(id),
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  created_at INTEGER NOT NULL
);
