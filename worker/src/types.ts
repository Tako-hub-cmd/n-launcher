export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  // Public vars (wrangler.toml [vars])
  DISCORD_CLIENT_ID:  string;
  GUILD_ID:           string;
  ADMIN_ROLE_ID:      string;
  RELEASE_CHANNEL_ID: string;
  DISCORD_INVITE:     string;
  TEAM_ROLE_ID:       string;
  TICKET_CHANNEL_ID:  string;
  DISCORD_PUBLIC_KEY: string;   // Ed25519 public key (hex) for POST /interactions
  MEMBER_ROLE_ID:     string;   // role "Member", granted by the verification flow
  TURNSTILE_SITE_KEY: string;   // public Turnstile site key for the /verify page
  PUBLIC_BASE_URL:    string;   // origin of this worker as members see it, e.g. https://nexus-ware.com
  // Secrets (wrangler secret put)
  DISCORD_CLIENT_SECRET: string;
  DISCORD_BOT_TOKEN:     string;
  TURNSTILE_SECRET:      string;
  // Secret for licence key hashes (HMAC-SHA-256). Set once, never rotate: keys created with one
  // pepper cannot be found with another. Without it, /key create refuses to make keys.
  KEY_PEPPER?:           string;
  // Workers Rate Limiting bindings (wrangler.toml [[unsafe.bindings]] type "ratelimit").
  // Missing in local tests: kv.ts then counts in KV instead.
  RL_TOKEN?: RateLimiter;   // 20 / 60 s per session
  RL_IP?:    RateLimiter;   // 100 / 60 s per IP
  RL_AUTH?:  RateLimiter;   // 10 / 60 s per IP for /auth/discord/start
}

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface SessionRow {
  token_hash:               string;   // SHA-256(raw_token), hex — raw token never stored
  discord_id:               string;
  discord_access_token:     string;   // sealed (crypto.seal), "v1.…"; plain only in rows older than sealing
  discord_refresh_token:    string;   // no longer stored: always '' in new rows
  discord_token_expires_at: number;   // Unix s
  expires_at:               number;   // Unix s — session expiry (15 min sliding via /auth/refresh)
  hwid:                     string | null;
  ip:                       string | null;
  created_at:               number;
}

export interface UserRow {
  discord_id: string;
  username:   string;
  avatar:     string | null;
  created_at: number;
  updated_at: number;
}

// The plaintext key is never stored; only its hash and last 4 characters.
export interface LicenceKeyRow {
  key_hash:    string;          // HMAC-SHA-256 (KEY_PEPPER) or, for older keys, SHA-256 hex of the normalised key
  key_hint:    string;          // last 4 characters
  tier:        string;          // 1d | 3d | 1w | 1m | lifetime
  created_by:  string;
  created_at:  number;
  redeemed_by: string | null;
  redeemed_at: number | null;
  revoked_at:  number | null;
  revoked_by:  string | null;
  note:        string | null;
}

export interface LicenceRow {
  discord_id:   string;
  tier:         string;
  expires_at:   number | null;  // Unix s; NULL = lifetime
  hwid:         string | null;  // SHA-256 hex of the bound device
  hwid_changes: number;
  revoked_at:   number | null;
}

// Subset returned by Discord /users/@me
export interface DiscordUser {
  id:            string;
  username:      string;
  discriminator: string;
  global_name:   string | null;
  avatar:        string | null;
}

// Subset returned by Discord /users/@me/guilds/{id}/member
export interface DiscordMember {
  user:      DiscordUser;
  roles:     string[];
  nick:      string | null;
  joined_at: string;
}

// Discord /oauth2/token response
export interface DiscordTokenResponse {
  access_token:  string;
  refresh_token: string;
  expires_in:    number;    // seconds
  token_type:    string;
  scope:         string;
}
