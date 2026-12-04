-- Google sign-in: link a user to their stable Google account id (OIDC `sub`).
-- Google-only users get an unusable password_hash ('!'), so password login never matches.
ALTER TABLE users ADD COLUMN google_sub TEXT;

-- SQLite allows many NULLs in a UNIQUE index, so password-only users are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users (google_sub);
