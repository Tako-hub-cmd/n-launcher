import type { Env, RateLimiter } from '../types.js';

const OAUTH_TTL_S = 600;   // 10 min — PKCE state+verifier lifetime
const RL_WINDOW_S = 60;    // rate-limit window

export interface OAuthState {
  code_verifier: string;
  redirect_uri:  string;
}

// Store PKCE state server-side. The code_verifier never leaves the Worker.
export async function storeOAuthState(
  env: Env,
  state: string,
  value: OAuthState,
): Promise<void> {
  await env.KV.put(`oauth:${state}`, JSON.stringify(value), {
    expirationTtl: OAUTH_TTL_S,
  });
}

// Retrieve and immediately delete the state (single-use).
// Returns null if not found or already consumed.
export async function consumeOAuthState(
  env: Env,
  state: string,
): Promise<OAuthState | null> {
  const raw = await env.KV.get(`oauth:${state}`);
  if (!raw) return null;
  await env.KV.delete(`oauth:${state}`);
  return JSON.parse(raw) as OAuthState;
}

// Fixed-window counter under `key`: true (and counted) while fewer than `max` hits happened in the
// current window of `windowS` seconds, false once the limit is reached. The window starts at the
// first hit; KV drops the counter when the window ends (KV's minimum TTL is 60 s).
export async function hitRateLimit(env: Env, key: string, max: number, windowS: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  let start = now;
  let count = 0;
  const raw = await env.KV.get(key);
  if (raw) {
    try {
      const v = JSON.parse(raw) as { s?: unknown; n?: unknown };
      if (typeof v.s === 'number' && typeof v.n === 'number' && v.s + windowS > now) {
        start = v.s;
        count = v.n;
      }
    } catch { /* corrupt counter: start a new window */ }
  }
  if (count >= max) return false;
  await env.KV.put(key, JSON.stringify({ s: start, n: count + 1 }), {
    expirationTtl: Math.max(60, start + windowS - now),
  });
  return true;
}

/**
 * One check against a Workers Rate Limiting binding (in memory at Cloudflare's edge, no KV write,
 * so no KV quota is used up by the launcher's heartbeat). Fails open when the binding errors:
 * a broken limiter must not lock every user out.
 */
async function edgeLimit(rl: RateLimiter, key: string): Promise<boolean> {
  try { return (await rl.limit({ key })).success; } catch { return true; }
}

/** Unauthenticated entry points (OAuth start): per IP, 10 per minute. */
export async function checkAuthStartLimit(env: Env, ip: string | null): Promise<boolean> {
  const key = ip ?? 'unknown';
  if (env.RL_AUTH) return edgeLimit(env.RL_AUTH, key);
  return hitRateLimit(env, `rl:auth:${key}`, 10, RL_WINDOW_S);
}

// Returns true when the request is within rate limits.
// Per-token: 20 req/min. Per-IP: 100 req/min.
export async function checkRateLimit(
  env: Env,
  tokenHash: string,
  ip: string | null,
): Promise<boolean> {
  if (env.RL_TOKEN && env.RL_IP) {
    const [t, i] = await Promise.all([
      edgeLimit(env.RL_TOKEN, tokenHash),
      ip ? edgeLimit(env.RL_IP, ip) : Promise.resolve(true),
    ]);
    return t && i;
  }
  // Fallback without bindings (local tests): KV counters.
  const tKey = `rl:t:${tokenHash}`;
  const iKey = ip ? `rl:i:${ip}` : null;

  const [tRaw, iRaw] = await Promise.all([
    env.KV.get(tKey),
    iKey ? env.KV.get(iKey) : Promise.resolve(null),
  ]);

  const tCount = parseInt(tRaw ?? '0', 10);
  const iCount = parseInt(iRaw ?? '0', 10);

  if (tCount >= 20) return false;
  if (iKey && iCount >= 100) return false;

  await Promise.all([
    env.KV.put(tKey, String(tCount + 1), { expirationTtl: RL_WINDOW_S }),
    iKey ? env.KV.put(iKey, String(iCount + 1), { expirationTtl: RL_WINDOW_S }) : Promise.resolve(),
  ]);

  return true;
}
