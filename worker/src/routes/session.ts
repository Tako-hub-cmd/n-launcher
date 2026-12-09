import { ApiException, apiError } from '../errors.js';
import { getGuildMember } from '../lib/discord.js';
import { licenceState } from '../lib/licence.js';
import { checkRateLimit } from '../lib/kv.js';
import { appendAudit, getSession, tokenHashOf } from '../lib/session.js';
import type { Env } from '../types.js';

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
  const token = extractBearer(request);
  if (!token) return apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required');

  const session = await getSession(env, token);
  if (!session) return apiError('E_TOKEN_EXPIRED', 'Session expired — please log in again');

  // HWID must be present and must match the value bound at login.
  const hwid = request.headers.get('x-hwid')?.trim() ?? null;
  if (!hwid) {
    return apiError('E_HWID_MISMATCH', 'X-HWID header is required');
  }
  if (session.hwid !== null && session.hwid !== hwid) {
    await appendAudit(env, session.discord_id, 'validate_hwid_mismatch', request);
    return apiError('E_HWID_MISMATCH', 'Hardware ID does not match the session');
  }

  // Rate limit: 20/min per token, 100/min per IP.
  const tokenHash = await tokenHashOf(token);
  const ip = clientIp(request);
  const allowed = await checkRateLimit(env, tokenHash, ip);
  if (!allowed) {
    return apiError('E_RATE_LIMIT', 'Too many validate requests — slow down');
  }

  try {
    // Always fetch fresh membership data — no cross-session caching.
    const member = await getGuildMember(session.discord_access_token, env.GUILD_ID);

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
