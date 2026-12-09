import { apiError, type ApiErrorCode } from '../errors.js';
import { normalizeKey, redeemKey } from '../lib/licence.js';
import { checkRateLimit } from '../lib/kv.js';
import { appendAudit, getSession, tokenHashOf } from '../lib/session.js';
import type { Env } from '../types.js';

const REDEEM_MAX_FAILURES = 5;
const REDEEM_WINDOW_S = 600;

function extractBearer(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

function clientIp(request: Request): string | null {
  return request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for') ?? null;
}

// Last 4 characters of the normalised key, or of the trimmed input when it does not normalise.
// Never more: the full key must not reach the audit log.
function keyHintOf(raw: string): string | null {
  const s = normalizeKey(raw) ?? raw.trim();
  return s ? s.slice(-4) : null;
}

// POST /licence/redeem
// Authorization: Bearer <sessionToken>, X-HWID: <sha256 hex>, body { key }
//
// At most 5 failed attempts per account in 600 s -> E_RATE_LIMIT (checked before redeemKey, so even
// a valid key is refused). Only failures count; each one renews the 600 s TTL, refused attempts do not.
// Every failed attempt is audited with key_hint only; redeemKey audits the successes.
export async function handleRedeem(request: Request, env: Env): Promise<Response> {
  const token = extractBearer(request);
  if (!token) return apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required');

  const session = await getSession(env, token);
  if (!session) return apiError('E_TOKEN_EXPIRED', 'Session expired — please log in again');

  const hwid = request.headers.get('x-hwid')?.trim() ?? null;
  if (!hwid) return apiError('E_HWID_MISMATCH', 'X-HWID header is required');
  if (session.hwid !== null && session.hwid !== hwid) {
    await appendAudit(env, session.discord_id, 'redeem_hwid_mismatch', request);
    return apiError('E_HWID_MISMATCH', 'Hardware ID does not match the session');
  }

  // Generic request limiter (per token and IP), same as /session/validate.
  const allowed = await checkRateLimit(env, await tokenHashOf(token), clientIp(request));
  if (!allowed) return apiError('E_RATE_LIMIT', 'Too many requests — slow down');

  let rawKey = '';
  try {
    const body = await request.json() as { key?: unknown };
    if (typeof body?.key === 'string') rawKey = body.key.slice(0, 64);
  } catch { /* handled as an invalid key below */ }

  const discordId = session.discord_id;
  const rlKey = `rl:redeem:${discordId}`;
  const failures = parseInt(await env.KV.get(rlKey) ?? '0', 10);

  const fail = async (code: ApiErrorCode, count: boolean): Promise<Response> => {
    if (count) await env.KV.put(rlKey, String(failures + 1), { expirationTtl: REDEEM_WINDOW_S });
    await appendAudit(env, discordId, 'licence_redeem_failed', request, { code, key_hint: keyHintOf(rawKey) });
    return apiError(code);
  };

  if (failures >= REDEEM_MAX_FAILURES) return fail('E_RATE_LIMIT', false);

  const result = await redeemKey(env, { discordId, rawKey, hwid, now: Math.floor(Date.now() / 1000) });
  if (!result.ok) return fail(result.code as ApiErrorCode, true);

  return Response.json({ ok: true, tier: result.tier, expiresAt: result.expiresAt });
}
