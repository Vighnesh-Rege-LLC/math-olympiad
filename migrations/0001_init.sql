CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
-- One row per Paddle transaction. Access = a paid row (in the current Paddle environment) whose email matches the signed-in account.
CREATE TABLE purchases (
  txn_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  env TEXT NOT NULL,
  customer_id TEXT,
  status TEXT NOT NULL DEFAULT 'paid',
  amount TEXT,
  currency TEXT,
  created_at INTEGER NOT NULL,
  refunded_at INTEGER
);
CREATE INDEX purchases_email ON purchases(email);
-- Sign-in codes, stored hashed, valid 10 minutes. Only emails with a paid purchase get one.
CREATE TABLE login_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  ip TEXT,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX login_codes_email ON login_codes(email, created_at);
CREATE INDEX login_codes_created ON login_codes(created_at);
