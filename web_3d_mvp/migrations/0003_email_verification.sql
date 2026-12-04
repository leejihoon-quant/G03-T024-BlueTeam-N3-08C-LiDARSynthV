-- Email verification for sign-up.
-- A registration waits here until the emailed link is confirmed; only then is a row
-- created in `users`. Each request gets its own row and token, so a second sign-up
-- for the same address (by someone else) cannot overwrite the first one.
CREATE TABLE IF NOT EXISTS pending_registrations (
  id            TEXT PRIMARY KEY NOT NULL,
  email         TEXT NOT NULL COLLATE NOCASE,
  full_name     TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE, -- SHA-256 of the emailed token
  expires_at    DATETIME NOT NULL,
  last_sent_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_pending_email  ON pending_registrations (email, created_at);
CREATE INDEX IF NOT EXISTS idx_pending_expiry ON pending_registrations (expires_at);
