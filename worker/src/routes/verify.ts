// Verification: the verify:start button in #rules hands out a personal one-time link; GET /verify
// shows a Turnstile check; POST /verify checks it server-side and gives the member MEMBER_ROLE_ID.
// The link token lives only in KV (verify:<token>, 10 min) and is never logged; neither is the
// Turnstile secret. The page never shows the Discord user id.
import { bot } from '../lib/discord-bot.js';
import { errorText } from '../lib/errors-en.js';
import { ephemeral, type Interaction } from '../lib/interactions.js';
import { hitRateLimit } from '../lib/kv.js';
import { appendAudit } from '../lib/session.js';
import { expiredPage, formPage, messagePage, notMemberPage, successPage } from '../pages/verify.js';
import type { Env } from '../types.js';

export const VERIFY_START_ID = 'verify:start';

const TOKEN_TTL_S = 600;
const START_MAX = 5;                 // verify:start per user ...
const START_WINDOW_S = 600;          // ... per 10 minutes
const POST_MAX = 10;                 // POST /verify per IP ...
const POST_WINDOW_S = 600;           // ... per 10 minutes
const BODY_MAX = 8192;               // a Turnstile response is at most 2048 characters
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 10_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;   // 32 bytes, base64url without padding
const SNOWFLAKE = /^\d{1,20}$/;
const AUDIT_REASON = 'Nexus verification';

interface VerifyEntry { userId: string; guildId: string; createdAt: number }

function verifyConfigured(env: Env): boolean {
  return !!env.MEMBER_ROLE_ID && !!env.TURNSTILE_SITE_KEY && !!env.PUBLIC_BASE_URL && !!env.TURNSTILE_SECRET;
}

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

const errorName = (err: unknown) => (err instanceof Error ? err.name : 'unknown error');

// ---- verify:start (button, interaction type 3) -----------------------------------------------

export async function handleVerifyStart(interaction: Interaction, env: Env): Promise<Response> {
  const user = interaction.member?.user;
  if (!user?.id || (interaction.guild_id && interaction.guild_id !== env.GUILD_ID)) {
    return ephemeral('This button only works on the Nexus server.');
  }
  if (!verifyConfigured(env)) return ephemeral('Verification is not set up yet. Please ping the team.');

  const roles = interaction.member?.roles;
  if (Array.isArray(roles) && roles.includes(env.MEMBER_ROLE_ID)) return ephemeral("You're already verified.");

  if (!await hitRateLimit(env, `rl:verify:u:${user.id}`, START_MAX, START_WINDOW_S)) {
    return ephemeral(`${errorText('E_RATE_LIMIT')} Please wait a few minutes before asking for a new link.`);
  }

  const token = randomToken(32);
  const entry: VerifyEntry = { userId: user.id, guildId: env.GUILD_ID, createdAt: Math.floor(Date.now() / 1000) };
  await env.KV.put(`verify:${token}`, JSON.stringify(entry), { expirationTtl: TOKEN_TTL_S });

  const url = `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/verify?t=${token}`;
  return ephemeral(
    "Almost there! Open the link below and complete a quick check to unlock the server.\n" +
    'The link is just for you, works once and expires in 10 minutes.',
    [{ type: 1, components: [{ type: 2, style: 5, label: 'Verify now', url }] }],
  );
}

// ---- /verify ---------------------------------------------------------------------------------

// Content-Security-Policy for one response: only this origin, the nonce for the inline style and
// script, and Turnstile for scripts and its iframe.
export function verifyHeaders(nonce: string): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': [
      "default-src 'none'",
      `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
      `style-src 'nonce-${nonce}'`,
      'frame-src https://challenges.cloudflare.com',
      "connect-src 'self' https://challenges.cloudflare.com",
      "img-src 'self' data:",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

type Page = (nonce: string) => string;

function page(status: number, render: Page, extra: Record<string, string> = {}): Response {
  const nonce = randomToken(16);
  return new Response(render(nonce), { status, headers: { ...verifyHeaders(nonce), ...extra } });
}

const discordUrl = (env: Env) => `https://discord.com/channels/${env.GUILD_ID}`;

const expired = (env: Env) => page(410, nonce => expiredPage({ nonce, discordUrl: discordUrl(env) }));

const notSetUp = (env: Env) => page(503, nonce => messagePage({
  nonce, title: 'Verification is not set up yet',
  text: 'Please ping the team on Discord. Sorry for the wait!', discordUrl: discordUrl(env),
}));

const form = (env: Env, token: string, status = 200, error?: string) =>
  page(status, nonce => formPage({ nonce, token, siteKey: env.TURNSTILE_SITE_KEY, error }));

const TRY_LATER = 'Something went wrong, please try again in a minute.';

// Entry point for every method on /verify. Errors never escape as JSON: the visitor gets a page.
export async function handleVerifyPage(request: Request, env: Env): Promise<Response> {
  try {
    if (request.method === 'GET') return await verifyGet(request, env);
    if (request.method === 'POST') return await verifyPost(request, env);
    return page(405, nonce => messagePage({
      nonce, title: 'Method not allowed', text: 'Open the link from Discord to verify.',
    }), { Allow: 'GET, POST' });
  } catch (err) {
    console.error(`verify: unhandled error (${errorName(err)})`);
    return page(500, nonce => messagePage({ nonce, title: 'Something went wrong', text: TRY_LATER, discordUrl: discordUrl(env) }));
  }
}

// The stored entry for a well-formed token, or null when unknown, expired or malformed.
async function lookup(env: Env, token: string | null): Promise<VerifyEntry | null> {
  if (!token || !TOKEN_RE.test(token)) return null;
  const raw = await env.KV.get(`verify:${token}`);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<VerifyEntry>;
    return typeof v.userId === 'string' && SNOWFLAKE.test(v.userId)
      ? { userId: v.userId, guildId: String(v.guildId ?? ''), createdAt: Number(v.createdAt ?? 0) }
      : null;
  } catch {
    return null;
  }
}

async function verifyGet(request: Request, env: Env): Promise<Response> {
  if (!verifyConfigured(env)) return notSetUp(env);
  const token = new URL(request.url).searchParams.get('t');
  if (!await lookup(env, token)) return expired(env);
  return form(env, token as string);
}

async function verifyPost(request: Request, env: Env): Promise<Response> {
  if (!verifyConfigured(env)) return notSetUp(env);

  const ip = request.headers.get('cf-connecting-ip');
  if (!await hitRateLimit(env, `rl:verify:ip:${ip ?? 'unknown'}`, POST_MAX, POST_WINDOW_S)) {
    return page(429, nonce => messagePage({
      nonce, title: 'Slow down a little',
      text: 'Too many attempts from your network. Please wait a few minutes and try again.',
      discordUrl: discordUrl(env),
    }), { 'Retry-After': String(POST_WINDOW_S) });
  }

  const raw = await request.text();
  const params = new URLSearchParams(raw.length <= BODY_MAX ? raw : '');
  const token = params.get('t');
  const entry = await lookup(env, token);
  if (!entry || !token) return expired(env);

  // Turnstile, server-side. A missing response is a failed check; it needs no call.
  const captcha = params.get('cf-turnstile-response') ?? '';
  let passed = false;
  if (captcha) {
    try {
      passed = await siteverify(env, captcha, ip);
    } catch (err) {
      console.error(`verify: siteverify failed (${errorName(err)})`);
      return form(env, token, 502, TRY_LATER);
    }
  }
  if (!passed) return form(env, token, 400, "Verification failed, please try again.");

  // Role first, token after: a failed role call keeps the link usable for another try.
  let res: { status: number; json: unknown };
  try {
    res = await bot(env, 'PUT', `/guilds/${env.GUILD_ID}/members/${entry.userId}/roles/${env.MEMBER_ROLE_ID}`,
      undefined, AUDIT_REASON);
  } catch (err) {
    console.error(`verify: role add failed (${errorName(err)})`);
    return form(env, token, 502, TRY_LATER);
  }
  if (res.status === 404 && isUnknownMember(res.json)) {
    const joinUrl = env.DISCORD_INVITE ? `https://discord.gg/${env.DISCORD_INVITE}` : discordUrl(env);
    return page(404, nonce => notMemberPage({ nonce, joinUrl }));
  }
  if (res.status < 200 || res.status >= 300) {
    console.error(`verify: role add failed (${res.status})`);
    return form(env, token, 502, TRY_LATER);
  }

  await env.KV.delete(`verify:${token}`);
  try {
    await appendAudit(env, entry.userId, 'verify_ok', request, { role_id: env.MEMBER_ROLE_ID });
  } catch (err) {
    console.error(`verify: audit failed (${errorName(err)})`);
  }
  return page(200, nonce => successPage({ nonce, discordUrl: discordUrl(env) }));
}

// Discord: 10007 Unknown Member, 10013 Unknown User. Other 404s (unknown role or guild) are setup
// errors, not the member's fault.
function isUnknownMember(json: unknown): boolean {
  const code = (json as { code?: unknown } | null)?.code;
  return code === 10007 || code === 10013;
}

async function siteverify(env: Env, response: string, ip: string | null): Promise<boolean> {
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response });
  if (ip) body.set('remoteip', ip);
  const res = await fetch(SITEVERIFY, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`siteverify status ${res.status}`);
  const json = await res.json() as { success?: unknown; hostname?: unknown };
  if (json.success !== true) return false;
  // A token solved on another site that uses the same (public) site key does not count here.
  const expected = expectedHostname(env);
  return expected === null || json.hostname === expected;
}

/** Hostname of PUBLIC_BASE_URL, or null when unset (then only success is checked). */
function expectedHostname(env: Env): string | null {
  try { return env.PUBLIC_BASE_URL ? new URL(env.PUBLIC_BASE_URL).hostname : null; } catch { return null; }
}
