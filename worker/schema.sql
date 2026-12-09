-- Run once per environment (staging is the top-level config, prod is [env.prod]):
--   wrangler d1 execute n-launcher-staging --remote --file schema.sql
--   wrangler d1 execute n-launcher-prod    --remote --file schema.sql --env prod
-- Applied to both databases on 2026-12-09 (users, sessions, invites, audit_log). The licence and ticket
-- tables at the end are new: apply this file to BOTH databases (npm run db:migrate:staging and
-- db:migrate:prod) BEFORE merging them to master. Every push to master deploys both Workers, and
-- /session/validate reads `licences`; without it every login fails with 500. Every statement is
-- IF NOT EXISTS and only adds tables and indexes, so it is harmless for older code and re-running is safe.
--
-- D1: PRAGMA foreign_keys applies to the migration connection only.
-- Runtime Workers must set it explicitly per connection when doing cascading deletes.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  discord_id TEXT    PRIMARY KEY,
  username   TEXT    NOT NULL,
  avatar     TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Raw session token is NEVER stored. Only the SHA-256 hex hash is kept.
-- A full DB dump therefore cannot replay any active session.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash                TEXT    PRIMARY KEY,              -- SHA-256(raw_token), hex
  discord_id                TEXT    NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
  discord_access_token      TEXT    NOT NULL,
  discord_refresh_token     TEXT    NOT NULL,
  discord_token_expires_at  INTEGER NOT NULL,                 -- Unix s, Discord OAuth token lifetime
  expires_at                INTEGER NOT NULL,                 -- Unix s, session expiry (15 min; extended by /auth/refresh)
  hwid                      TEXT,                             -- SHA-256 hex of hardware ID, bound at login
  ip                        TEXT,                             -- IP from initial login, audit only
  created_at                INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS invites (
  code        TEXT    PRIMARY KEY,
  created_by  TEXT,                                           -- discord_id or NULL for seeded codes
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  redeemed_by TEXT,
  redeemed_at INTEGER
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT,
  action     TEXT    NOT NULL,                                -- login | logout | refresh | validate_error | ...
  ip         TEXT,
  user_agent TEXT,
  meta       TEXT,                                            -- JSON blob, optional
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_sessions_discord_id ON sessions(discord_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at  ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_discord_id ON audit_log(discord_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at);

-- Licences and tickets (design 2026-12-09).
CREATE TABLE IF NOT EXISTS licence_keys (
  key_hash    TEXT    PRIMARY KEY,                            -- SHA-256 hex of the normalised key
  key_hint    TEXT    NOT NULL,                               -- last 4 characters
  tier        TEXT    NOT NULL,                               -- 1d | 3d | 1w | 1m | lifetime
  created_by  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  redeemed_by TEXT,
  redeemed_at INTEGER,
  revoked_at  INTEGER,
  revoked_by  TEXT,
  note        TEXT
);

CREATE TABLE IF NOT EXISTS licences (
  discord_id   TEXT    PRIMARY KEY,
  tier         TEXT    NOT NULL,
  expires_at   INTEGER,                                       -- Unix s; NULL = lifetime
  hwid         TEXT,                                          -- SHA-256 hex, bound at first redeem
  hwid_changes INTEGER NOT NULL DEFAULT 0,
  revoked_at   INTEGER
);

CREATE TABLE IF NOT EXISTS tickets (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  TEXT    UNIQUE,                                  -- NULL while the thread is being created
  discord_id TEXT    NOT NULL,
  kind       TEXT    NOT NULL,                                -- lizenz | support
  source     TEXT    NOT NULL,                                -- launcher | discord
  created_at INTEGER NOT NULL,
  closed_at  INTEGER
);

CREATE TABLE IF NOT EXISTS hwid_resets (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT    NOT NULL,
  reset_by   TEXT    NOT NULL,
  forced     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- At most one open ticket per user and kind.
CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_open ON tickets(discord_id, kind) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_hwid_resets_user ON hwid_resets(discord_id, created_at);
