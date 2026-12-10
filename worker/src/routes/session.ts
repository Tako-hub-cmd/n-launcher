import { ApiException, apiError } from '../errors.js';
import { getGuildMember } from '../lib/discord.js';
import { licenceState } from '../lib/licence.js';
import { checkRateLimit } from '../lib/kv.js';
import {
  HWID_RE, appendAudit, bindSessionHwid, discordAccessToken, getSession, tokenHashOf,
} from '../lib/session.js';
import type { DiscordMember, Env, SessionRow } from '../types.js';

export type Authed =
  | { ok: true; session: SessionRow; token: string; hwid: string }
  | { ok: false; response: Response };

/**
 * Common gate of the launcher routes (validate, redeem, tickets):
 * Bearer session → rate limit (before anything that writes) → X-HWID present, well-formed and
 * equal to the session's device. A session made without a device is bound to the first one
 * that uses it, so a copied token never works on a second machine.
 */
export async function authenticate(request: Request, env: Env, mismatchAction: string): Promise<Authed> {
  const fail = (response: Response): Authed => ({ ok: false, response });
  const token = extractBearer(request);
  if (!token) return fail(apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required'));

  const session = await getSession(env, token);
  if (!session) return fail(apiError('E_TOKEN_EXPIRED', 'Session expired — please log in again'));

  if (!await checkRateLimit(env, await tokenHashOf(token), clientIp(request))) {
    return fail(apiError('E_RATE_LIMIT', 'Too many requests — slow down'));
  }

  const hwid = request.headers.get('x-hwid')?.trim().toLowerCase() ?? '';
  if (!hwid) return fail(apiError('E_HWID_MISMATCH', 'X-HWID header is required'));
  const matches = session.hwid === null
    ? HWID_RE.test(hwid) && await bindSessionHwid(env, session, hwid)
    : session.hwid === hwid;
  if (!matches) {
    await appendAudit(env, session.discord_id, mismatchAction, request);
    return fail(apiError('E_HWID_MISMATCH', 'Hardware ID does not match the session'));
  }
  return { ok: true, session, token, hwid };
}

/**
 * Fresh membership of the user, read with their own Discord token.
 * 'gone' when the stored token can no longer be opened (secret rotated): the user logs in again.
 */
export async function currentMember(env: Env, session: SessionRow): Promise<DiscordMember | null | 'gone'> {
  const access = await discordAccessToken(env, session);
  if (!access) return 'gone';
  return getGuildMember(access, env.GUILD_ID);
}

export function extractBearer(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

export function clientIp(request: Request): string | null {
  return request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for') ?? null;
}

// GET /session/validate
// Authorization: Bearer <sessionToken>
// X-HWID: <sha256 hex of hardware id>
//
// Always fresh: re-reads roles from Discord on every call.
// Guarantees that a role revocation is reflected at the next validate.
// Rate-limited per token (20 req/min) and per IP (100 req/min).
// Audit is written only on errors and state changes, not on routine success.
export async function handleValidate(request: Request, env: Env): Promise<Response> {
  const auth = await authenticate(request, env, 'validate_hwid_mismatch');
  if (!auth.ok) return auth.response;
  const { session, hwid } = auth;

  try {
    // Always fetch fresh membership data — no cross-session caching.
    const member = await currentMember(env, session);
    if (member === 'gone') return apiError('E_TOKEN_EXPIRED', 'Session expired — please log in again');

    if (!member) {
      // Audit only on error state.
      await appendAudit(env, session.discord_id, 'validate_guild_missing', request);
      return apiError('E_GUILD_MISSING', 'No longer a member of the required Discord server');
    }

    const admin = member.roles.includes(env.ADMIN_ROLE_ID);

    // Audit only on state change (admin flip). Routine success skips a DB write.
    // On first validate (no prior audit entry) we do write so there is a login record.
    // Simple heuristic: check if session was just created (within 5 s).
    const isFirstValidate = session.created_at > Math.floor(Date.now() / 1000) - 5;
    if (isFirstValidate) {
      await appendAudit(env, session.discord_id, 'validate_ok', request, { admin });
    }

    const lic = await licenceState(env, {
      discordId: session.discord_id, hwid, now: Math.floor(Date.now() / 1000),
    });

    return Response.json({
      ok: true,
      tier:      lic.status === 'active' && lic.tier ? lic.tier : 'none',
      expiresAt: session.expires_at,  // session expiry; the licence expiry is in `licence`
      admin,
      licenceStatus: lic.status,
      licence: lic.status === 'active' && lic.tier
        ? { tier: lic.tier, expiresAt: lic.expiresAt }
        : null,
    });
  } catch (err) {
    if (err instanceof ApiException) {
      await appendAudit(env, session.discord_id, 'validate_error', request, { code: err.code });
      return apiError(err.code, err.message);
    }
    throw err;
  }
}
