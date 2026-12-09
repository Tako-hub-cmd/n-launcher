import { sha256hex } from './crypto.js';
import type { Env, SessionRow, UserRow } from '../types.js';

const SESSION_DURATION_S = 15 * 60;  // 15 minutes; extended explicitly by /auth/refresh

// Generate a cryptographically random 32-byte opaque session token (hex).
export function generateRawToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export async function upsertUser(
  env: Env,
  discordId: string,
  username: string,
  avatar: string | null,
): Promise<void> {
  await env.DB.prepare(`
    INSERT INTO users (discord_id, username, avatar, created_at, updated_at)
    VALUES (?, ?, ?, unixepoch(), unixepoch())
    ON CONFLICT(discord_id) DO UPDATE SET
      username   = excluded.username,
      avatar     = excluded.avatar,
      updated_at = unixepoch()
  `).bind(discordId, username, avatar ?? null).run();
}

// Creates a session and returns the raw (unhashed) token — the only time it is visible.
// The SHA-256 hash is what gets stored in the DB.
export async function createSession(
  env: Env,
  discordId: string,
  accessToken: string,
  discordRefreshToken: string,
  discordExpiresIn: number,
  hwid: string | null,
  ip: string | null,
): Promise<string> {
  const rawToken = generateRawToken();
  const tokenHash = await sha256hex(rawToken);
  const now = Math.floor(Date.now() / 1000);

  await env.DB.prepare(`
    INSERT INTO sessions
      (token_hash, discord_id,
       discord_access_token, discord_refresh_token, discord_token_expires_at,
       expires_at, hwid, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
  `).bind(
    tokenHash, discordId,
    accessToken, discordRefreshToken, now + discordExpiresIn,
    now + SESSION_DURATION_S,
    hwid ?? null,
    ip ?? null,
  ).run();

  return rawToken;
}

// Key under which a session is stored and rate-limited. The raw token never leaves this module.
export function tokenHashOf(rawToken: string): Promise<string> {
  return sha256hex(rawToken);
}

// Look up a session by the raw token.
// Returns null when the token is unknown OR when the session has expired.
export async function getSession(env: Env, rawToken: string): Promise<SessionRow | null> {
  const tokenHash = await sha256hex(rawToken);
  const session = await env.DB.prepare(
    'SELECT * FROM sessions WHERE token_hash = ?'
  ).bind(tokenHash).first<SessionRow>();

  if (!session) return null;

  if (session.expires_at < Math.floor(Date.now() / 1000)) return null;

  return session;
}

// Extend the session window and update Discord tokens after a /auth/refresh call.
export async function updateSessionTokens(
  env: Env,
  rawToken: string,
  accessToken: string,
  discordRefreshToken: string,
  discordExpiresIn: number,
): Promise<void> {
  const tokenHash = await sha256hex(rawToken);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`
    UPDATE sessions SET
      discord_access_token     = ?,
      discord_refresh_token    = ?,
      discord_token_expires_at = ?,
      expires_at               = ?
    WHERE token_hash = ?
  `).bind(accessToken, discordRefreshToken, now + discordExpiresIn, now + SESSION_DURATION_S, tokenHash).run();
}

export async function deleteSession(env: Env, rawToken: string): Promise<void> {
  const tokenHash = await sha256hex(rawToken);
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export async function getUser(env: Env, discordId: string): Promise<UserRow | null> {
  return env.DB.prepare('SELECT * FROM users WHERE discord_id = ?').bind(discordId).first<UserRow>();
}

export async function appendAudit(
  env: Env,
  discordId: string | null,
  action: string,
  request: Request,
  meta?: Record<string, unknown>,
): Promise<void> {
  const ip = request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for');
  const ua = request.headers.get('user-agent');
  await insertAudit(env, discordId, action, ip, ua, meta);
}

// Audit entry without a request (bot commands, licence core): no IP or user agent.
export async function appendAuditRaw(
  env: Env,
  discordId: string | null,
  action: string,
  meta?: Record<string, unknown>,
): Promise<void> {
  await insertAudit(env, discordId, action, null, null, meta);
}

async function insertAudit(
  env: Env,
  discordId: string | null,
  action: string,
  ip: string | null,
  ua: string | null,
  meta?: Record<string, unknown>,
): Promise<void> {
  await env.DB.prepare(`
    INSERT INTO audit_log (discord_id, action, ip, user_agent, meta, created_at)
    VALUES (?, ?, ?, ?, ?, unixepoch())
  `).bind(
    discordId,
    action,
    ip,
    ua,
    meta ? JSON.stringify(meta) : null,
  ).run();
}
