CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_ledger_user ON ledger(user_id, id DESC);
CREATE TABLE game_tables (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,
  host_id TEXT NOT NULL,
  host_name TEXT NOT NULL,
  config TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  players INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE hands (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  mode TEXT NOT NULL,
  hand_no INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE hand_players (
  hand_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  seat INTEGER NOT NULL,
  net INTEGER NOT NULL,
  hole TEXT NOT NULL,
  ended_at INTEGER NOT NULL,
  PRIMARY KEY (hand_id, user_id)
);
CREATE INDEX idx_hp_user ON hand_players(user_id, ended_at DESC);
CREATE TABLE tournament_results (
  table_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  place INTEGER NOT NULL,
  prize INTEGER NOT NULL,
  entrants INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_tr_user ON tournament_results(user_id, created_at DESC);
