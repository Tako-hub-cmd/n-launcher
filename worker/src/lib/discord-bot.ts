// Discord REST calls as the bot. The token comes only from env.DISCORD_BOT_TOKEN and is never logged.
import type { Env } from '../types.js';

const API = 'https://discord.com/api/v10';
const TIMEOUT_MS = 10_000;

// Calls Discord and returns status and parsed JSON (null when the body is empty or not JSON).
// Throws only on network errors and timeouts; every HTTP status is returned to the caller.
// `auditReason` becomes X-Audit-Log-Reason (shown in the server's audit log).
export async function bot(
  env: Env,
  method: string,
  path: string,
  body?: unknown,
  auditReason?: string,
): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auditReason) headers['X-Audit-Log-Reason'] = encodeURIComponent(auditReason);
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = null; }
  }
  return { status: res.status, json };
}
