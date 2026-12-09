-- Run once per environment:
--   wrangler d1 execute n-launcher-staging --file schema.sql --env staging
--   wrangler d1 execute n-launcher-prod    --file schema.sql --env prod

CREATE TABLE IF NOT EXISTS users (
  discord_id TEXT    PRIMARY KEY,
  username   TEXT    NOT NULL,
  avatar     TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Discord tokens stored as-is (D1 is server-side only).
-- TODO: encrypt at rest with AES-GCM once key management is in place.
CREATE TABLE IF NOT EXISTS sessions (
  token                     TEXT    PRIMARY KEY,  -- 32-byte hex, opaque to client
  discord_id                TEXT    NOT NULL REFERENCES users(discord_id),
  discord_access_token      TEXT    NOT NULL,
  discord_refresh_token     TEXT    NOT NULL,
  discord_token_expires_at  INTEGER NOT NULL,     -- Unix s
  created_at                INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS invites (
  code        TEXT    PRIMARY KEY,
  created_by  TEXT,                               -- discord_id or NULL for seeded codes
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  redeemed_by TEXT,
  redeemed_at INTEGER
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT,
  action     TEXT    NOT NULL,                    -- login | logout | refresh | validate | forbidden
  ip         TEXT,
  user_agent TEXT,
  meta       TEXT,                                -- JSON blob, optional
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_sessions_discord_id ON sessions(discord_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_discord_id ON audit_log(discord_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at);
