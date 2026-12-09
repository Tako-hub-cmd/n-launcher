import { ApiException, apiError } from '../errors.js';
import {
  buildAuthUrl,
  exchangeCode,
  getGuildMember,
  getUser,
  refreshToken as discordRefresh,
} from '../lib/discord.js';
import {
  appendAudit,
  createSession,
  deleteSession,
  getSession,
  updateSessionTokens,
  upsertUser,
} from '../lib/session.js';
import type { Env } from '../types.js';

// Only loopback addresses are accepted as redirect URIs.
function isLoopbackUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  } catch { return false; }
}

function extractBearer(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

// GET /auth/discord/start?redirect_uri=http://127.0.0.1:{port}
// Returns the Discord OAuth URL for the Electron app to open.
export async function handleStart(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const redirectUri = url.searchParams.get('redirect_uri') ?? '';

  if (!isLoopbackUri(redirectUri)) {
    return apiError('E_AUTH_CODE', 'redirect_uri must be a loopback address');
  }

  // State is generated here and echoed back so the Electron app can include it
  // in the authUrl and verify the callback.
  const state = crypto.randomUUID();
  const authUrl = buildAuthUrl(env.DISCORD_CLIENT_ID, redirectUri, state);

  return Response.json({ ok: true, authUrl, state });
}

// POST /auth/discord/callback
// Body: { code, redirect_uri }
// Exchanges the code, verifies guild membership, creates a session.
export async function handleCallback(request: Request, env: Env): Promise<Response> {
  let body: { code?: unknown; redirect_uri?: unknown };
  try {
    body = await request.json() as typeof body;
  } catch {
    return apiError('E_AUTH_CODE', 'Request body must be JSON');
  }

  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';

  if (!code) return apiError('E_AUTH_CODE', 'code is required');
  if (!isLoopbackUri(redirectUri)) return apiError('E_AUTH_CODE', 'redirect_uri must be a loopback address');

  try {
    // Exchange code for Discord tokens.
    const tokens = await exchangeCode(code, redirectUri, env.DISCORD_CLIENT_ID, env.DISCORD_CLIENT_SECRET);

    // Fetch the Discord user.
    const discordUser = await getUser(tokens.access_token);

    // Check guild membership — also verifies guilds.members.read scope.
    const member = await getGuildMember(tokens.access_token, env.GUILD_ID);
    if (!member) {
      return apiError('E_GUILD_MISSING', 'You are not a member of the required Discord server');
    }

    // Upsert user record.
    const username = discordUser.global_name ?? discordUser.username;
    await upsertUser(env, discordUser.id, username, discordUser.avatar);

    // Create session.
    const sessionToken = await createSession(
      env,
      discordUser.id,
      tokens.access_token,
      tokens.refresh_token,
      tokens.expires_in,
    );

    await appendAudit(env, discordUser.id, 'login', request);

    return Response.json({
      ok: true,
      sessionToken,
      user: { id: discordUser.id, username },
    });
  } catch (err) {
    if (err instanceof ApiException) return apiError(err.code, err.message);
    throw err;
  }
}

// POST /auth/refresh
// Authorization: Bearer <sessionToken>
// Refreshes the Discord access token and updates the session.
export async function handleRefresh(request: Request, env: Env): Promise<Response> {
  const token = extractBearer(request);
  if (!token) return apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required');

  const session = await getSession(env, token);
  if (!session) return apiError('E_AUTH_CODE', 'Invalid or expired session');

  try {
    const tokens = await discordRefresh(
      session.discord_refresh_token,
      env.DISCORD_CLIENT_ID,
      env.DISCORD_CLIENT_SECRET,
    );

    await updateSessionTokens(env, token, tokens.access_token, tokens.refresh_token, tokens.expires_in);
    await appendAudit(env, session.discord_id, 'refresh', request);

    const expiresAt = Math.floor(Date.now() / 1000) + tokens.expires_in;
    return Response.json({ ok: true, expiresAt });
  } catch (err) {
    if (err instanceof ApiException) return apiError(err.code, err.message);
    throw err;
  }
}

// POST /auth/logout
// Authorization: Bearer <sessionToken>
export async function handleLogout(request: Request, env: Env): Promise<Response> {
  const token = extractBearer(request);
  if (!token) return apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required');

  const session = await getSession(env, token);
  if (session) {
    await deleteSession(env, token);
    await appendAudit(env, session.discord_id, 'logout', request);
  }

  return Response.json({ ok: true });
}
