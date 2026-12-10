import { ApiException, apiError } from '../errors.js';
import {
  buildAuthUrl,
  exchangeCode,
  getGuildMember,
  getUser,
  refreshToken as discordRefresh,
} from '../lib/discord.js';
import { computeCodeChallenge, generateCodeVerifier } from '../lib/crypto.js';
import { consumeOAuthState, storeOAuthState } from '../lib/kv.js';
import {
  appendAudit,
  createSession,
  deleteSession,
  getSession,
  updateSessionTokens,
  upsertUser,
} from '../lib/session.js';
import type { Env } from '../types.js';

const SESSION_TTL_S = 15 * 60;  // must match session.ts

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

function clientIp(request: Request): string | null {
  return request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for') ?? null;
}

// GET /auth/discord/start?redirect_uri=http://127.0.0.1:{port}
//
// Generates a PKCE pair server-side. The code_verifier stays in KV (never sent
// to the client). Only the code_challenge is embedded in the authUrl returned
// to the Electron app. A local process that intercepts the OAuth code from the
// loopback port still cannot exchange it without the verifier.
export async function handleStart(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const redirectUri = url.searchParams.get('redirect_uri') ?? '';

  if (!isLoopbackUri(redirectUri)) {
    return apiError('E_AUTH_CODE', 'redirect_uri must be a loopback address');
  }

  const state        = crypto.randomUUID();
  const codeVerifier = generateCodeVerifier();
  const challenge    = await computeCodeChallenge(codeVerifier);

  // Store verifier + redirect_uri server-side. 10-minute TTL.
  await storeOAuthState(env, state, { code_verifier: codeVerifier, redirect_uri: redirectUri });

  const authUrl = buildAuthUrl(env.DISCORD_CLIENT_ID, redirectUri, state, challenge);

  return Response.json({ ok: true, authUrl, state });
}

// POST /auth/discord/callback
// Body: { code, state, hwid? }
//
// Looks up state from KV (single-use, deleted immediately).
// Sends the stored code_verifier to Discord — wrong verifier → E_AUTH_CODE.
// Unknown or expired state → E_AUTH_STATE.
export async function handleCallback(request: Request, env: Env): Promise<Response> {
  let body: { code?: unknown; state?: unknown; hwid?: unknown };
  try {
    body = await request.json() as typeof body;
  } catch {
    return apiError('E_AUTH_CODE', 'Request body must be JSON');
  }

  const code  = typeof body.code  === 'string' ? body.code.trim()  : '';
  const state = typeof body.state === 'string' ? body.state.trim() : '';
  const hwid  = typeof body.hwid  === 'string' ? body.hwid.trim()  : null;

  if (!code)  return apiError('E_AUTH_CODE',  'code is required');
  if (!state) return apiError('E_AUTH_STATE', 'state is required');

  // Retrieve and consume the PKCE entry. consumeOAuthState deletes it immediately
  // so it cannot be replayed even on error.
  const oauthState = await consumeOAuthState(env, state);
  if (!oauthState) {
    return apiError('E_AUTH_STATE', 'Unknown or expired OAuth state — restart login');
  }

  const { code_verifier: codeVerifier, redirect_uri: redirectUri } = oauthState;

  try {
    const tokens = await exchangeCode(
      code, redirectUri, codeVerifier,
      env.DISCORD_CLIENT_ID, env.DISCORD_CLIENT_SECRET,
    );

    const discordUser = await getUser(tokens.access_token);

    // Non-members get a session too: the launcher polls /session/validate while they join.
    // That session grants nothing — validate answers E_GUILD_MISSING until membership is real.
    const member = (await getGuildMember(tokens.access_token, env.GUILD_ID)) !== null;

    const username = discordUser.global_name ?? discordUser.username;
    await upsertUser(env, discordUser.id, username, discordUser.avatar);

    const sessionToken = await createSession(
      env,
      discordUser.id,
      tokens.access_token,
      tokens.refresh_token,
      tokens.expires_in,
      hwid  ?? null,
      clientIp(request),
    );

    await appendAudit(env, discordUser.id, 'login', request, { member });

    const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_S;
    return Response.json({
      ok: true,
      sessionToken,
      expiresAt,
      // avatar: Discord's avatar hash (or null); the launcher loads the picture from Discord's CDN.
      user: { id: discordUser.id, username, avatar: discordUser.avatar ?? null },
      member,
      inviteUrl: `https://discord.gg/${env.DISCORD_INVITE}`,
    });
  } catch (err) {
    if (err instanceof ApiException) return apiError(err.code, err.message);
    throw err;
  }
}

// POST /auth/refresh
// Authorization: Bearer <sessionToken>
// Refreshes Discord tokens and extends the session window by SESSION_TTL_S.
export async function handleRefresh(request: Request, env: Env): Promise<Response> {
  const token = extractBearer(request);
  if (!token) return apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required');

  const session = await getSession(env, token);
  if (!session) return apiError('E_TOKEN_EXPIRED', 'Session expired — please log in again');

  try {
    const tokens = await discordRefresh(
      session.discord_refresh_token,
      env.DISCORD_CLIENT_ID,
      env.DISCORD_CLIENT_SECRET,
    );

    await updateSessionTokens(env, token, tokens.access_token, tokens.refresh_token, tokens.expires_in);
    await appendAudit(env, session.discord_id, 'refresh', request);

    const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_S;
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
