import { ApiException, apiError } from '../errors.js';
import { getGuildMember } from '../lib/discord.js';
import { appendAudit, getSession } from '../lib/session.js';
import type { Env } from '../types.js';

function extractBearer(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

// GET /session/validate
// Authorization: Bearer <sessionToken>
//
// Always fresh: re-reads roles from Discord on every call.
// Guarantees that a role revocation is reflected at the next validate.
export async function handleValidate(request: Request, env: Env): Promise<Response> {
  const token = extractBearer(request);
  if (!token) return apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required');

  const session = await getSession(env, token);
  if (!session) return apiError('E_AUTH_CODE', 'Invalid or expired session');

  try {
    // Always fetch fresh membership data — no cross-session caching.
    const member = await getGuildMember(session.discord_access_token, env.GUILD_ID);

    if (!member) {
      await appendAudit(env, session.discord_id, 'validate_guild_missing', request);
      return apiError('E_GUILD_MISSING', 'No longer a member of the required Discord server');
    }

    const admin = member.roles.includes(env.ADMIN_ROLE_ID);
    await appendAudit(env, session.discord_id, 'validate', request, { admin });

    return Response.json({
      ok: true,
      // tier is placeholder until /licence/* is implemented.
      tier: 'none',
      expiresAt: session.discord_token_expires_at,
      admin,
    });
  } catch (err) {
    if (err instanceof ApiException) {
      await appendAudit(env, session.discord_id, 'validate_error', request, { code: err.code });
      return apiError(err.code, err.message);
    }
    throw err;
  }
}
