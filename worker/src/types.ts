export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  // Public vars (wrangler.toml [vars])
  DISCORD_CLIENT_ID:  string;
  GUILD_ID:           string;
  ADMIN_ROLE_ID:      string;
  RELEASE_CHANNEL_ID: string;
  DISCORD_INVITE:     string;
  // Secrets (wrangler secret put)
  DISCORD_CLIENT_SECRET: string;
  DISCORD_BOT_TOKEN:     string;
}

export interface SessionRow {
  token_hash:               string;   // SHA-256(raw_token), hex — raw token never stored
  discord_id:               string;
  discord_access_token:     string;
  discord_refresh_token:    string;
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
