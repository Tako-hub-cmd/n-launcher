import type { Env, SessionRow, UserRow } from '../types.js';

// Generate a cryptographically random 32-byte session token.
export function generateToken(): string {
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

export async function createSession(
  env: Env,
  discordId: string,
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
): Promise<string> {
  const token = generateToken();
  const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
  await env.DB.prepare(`
    INSERT INTO sessions
      (token, discord_id, discord_access_token, discord_refresh_token, discord_token_expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, unixepoch())
  `).bind(token, discordId, accessToken, refreshToken, expiresAt).run();
  return token;
}

export async function getSession(env: Env, token: string): Promise<SessionRow | null> {
  return env.DB.prepare(
    'SELECT * FROM sessions WHERE token = ?'
  ).bind(token).first<SessionRow>();
}

export async function updateSessionTokens(
  env: Env,
  token: string,
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
): Promise<void> {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
  await env.DB.prepare(`
    UPDATE sessions SET
      discord_access_token     = ?,
      discord_refresh_token    = ?,
      discord_token_expires_at = ?
    WHERE token = ?
  `).bind(accessToken, refreshToken, expiresAt, token).run();
}

export async function deleteSession(env: Env, token: string): Promise<void> {
  await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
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
