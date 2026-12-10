import { seal, sha256hex, unseal } from './crypto.js';
import type { Env, SessionRow, UserRow } from '../types.js';

export const SESSION_DURATION_S = 15 * 60;       // 15 minutes; extended explicitly by /auth/refresh
export const SESSION_MAX_LIFETIME_S = 24 * 3600; // refresh never extends a session past this
const AUDIT_PII_RETENTION_S = 90 * 86400;        // IP and user agent in audit_log are dropped after this

/** A launcher HWID: SHA-256 hex, as hardware.ts sends it. */
export const HWID_RE = /^[0-9a-f]{64}$/;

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
// The SHA-256 hash is what gets stored in the DB. The Discord access token is stored sealed;
// the Discord refresh token is not kept at all (a session ends long before the access token).
// One active session per account: older sessions of the same account end here.
export async function createSession(
  env: Env,
  discordId: string,
  accessToken: string,
  discordExpiresIn: number,
  hwid: string | null,
  ip: string | null,
): Promise<string> {
  const rawToken = generateRawToken();
  const tokenHash = await sha256hex(rawToken);
  const now = Math.floor(Date.now() / 1000);
  const sealed = await seal(env.DISCORD_CLIENT_SECRET, accessToken);

  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE discord_id = ?').bind(discordId),
    env.DB.prepare(`
      INSERT INTO sessions
        (token_hash, discord_id,
         discord_access_token, discord_refresh_token, discord_token_expires_at,
         expires_at, hwid, ip, created_at)
      VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)
    `).bind(
      tokenHash, discordId,
      sealed, now + discordExpiresIn,
      now + SESSION_DURATION_S,
      hwid ?? null,
      ip ?? null,
      now,
    ),
  ]);

  return rawToken;
}

/** The session's Discord access token, or null when it cannot be opened (treat as logged out). */
export function discordAccessToken(env: Env, session: SessionRow): Promise<string | null> {
  return unseal(env.DISCORD_CLIENT_SECRET, session.discord_access_token);
}

/**
 * Binds a session that was created without a device to the first device that uses it.
 * Returns false when another device won the race (the caller answers E_HWID_MISMATCH).
 */
export async function bindSessionHwid(env: Env, session: SessionRow, hwid: string): Promise<boolean> {
  const r = await env.DB.prepare('UPDATE sessions SET hwid = ? WHERE token_hash = ? AND hwid IS NULL')
    .bind(hwid, session.token_hash).run();
  if ((r.meta?.changes ?? 0) > 0) { session.hwid = hwid; return true; }
  const row = await env.DB.prepare('SELECT hwid FROM sessions WHERE token_hash = ?')
    .bind(session.token_hash).first<{ hwid: string | null }>();
  return row?.hwid === hwid;
}

/**
 * Extends the session window by SESSION_DURATION_S, but never past created_at +
 * SESSION_MAX_LIFETIME_S or the Discord token's own expiry. null when nothing is left to extend.
 */
export async function extendSession(env: Env, session: SessionRow, now: number): Promise<number | null> {
  const expiresAt = Math.min(
    now + SESSION_DURATION_S,
    session.created_at + SESSION_MAX_LIFETIME_S,
    session.discord_token_expires_at,
  );
  if (expiresAt <= now) return null;
  await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
    .bind(expiresAt, session.token_hash).run();
  return expiresAt;
}

/**
 * Daily housekeeping (cron): ended sessions are deleted (with their sealed Discord tokens), and
 * IP address and user agent in the audit log are dropped after 90 days.
 */
export async function purgeExpired(env: Env, now: number): Promise<{ sessions: number; audit: number }> {
  const [s, a] = await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now - 3600),
    env.DB.prepare(`UPDATE audit_log SET ip = NULL, user_agent = NULL
                    WHERE created_at < ? AND (ip IS NOT NULL OR user_agent IS NOT NULL)`)
      .bind(now - AUDIT_PII_RETENTION_S),
  ]);
  return { sessions: s?.meta?.changes ?? 0, audit: a?.meta?.changes ?? 0 };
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
