import type { Env } from '../types.js';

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

// Returns true when the request is within rate limits.
// Per-token: 20 req/min. Per-IP: 100 req/min.
export async function checkRateLimit(
  env: Env,
  tokenHash: string,
  ip: string | null,
): Promise<boolean> {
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
