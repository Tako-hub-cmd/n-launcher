import { ApiException, apiError } from './errors.js';
import { handleCallback, handleLogout, handleRefresh, handleStart } from './routes/auth.js';
import { handleInteraction } from './routes/interactions.js';
import { handleRedeem } from './routes/licence.js';
import { handleHealth } from './routes/health.js';
import { handleValidate } from './routes/session.js';
import { handleTicketRequest } from './routes/tickets.js';
import { handleVerifyPage } from './routes/verify.js';
import { purgeExpired } from './lib/session.js';
import type { Env } from './types.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    // Verification pages: HTML for browsers, with their own security headers and no CORS.
    // GET and POST only; every other method (HEAD and OPTIONS included) gets 405.
    if (pathname === '/verify') return handleVerifyPage(request, env);

    // CORS preflight
    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    let response: Response;

    try {
      if (pathname === '/health' && method === 'GET') {
        response = await handleHealth(request, env);
      } else if (pathname === '/auth/discord/start' && method === 'GET') {
        response = await handleStart(request, env);
      } else if (pathname === '/auth/discord/callback' && method === 'POST') {
        response = await handleCallback(request, env);
      } else if (pathname === '/auth/refresh' && method === 'POST') {
        response = await handleRefresh(request, env);
      } else if (pathname === '/auth/logout' && method === 'POST') {
        response = await handleLogout(request, env);
      } else if (pathname === '/session/validate' && method === 'GET') {
        response = await handleValidate(request, env);
      } else if (pathname === '/licence/redeem' && method === 'POST') {
        response = await handleRedeem(request, env);
      } else if (pathname === '/tickets' && method === 'POST') {
        response = await handleTicketRequest(request, env);
      } else if (pathname === '/interactions' && method === 'POST') {
        response = await handleInteraction(request, env, ctx);
      } else {
        response = Response.json({ ok: false, error: { code: 'E_NOT_FOUND', message: 'Not found' } }, { status: 404 });
      }
    } catch (err) {
      if (err instanceof ApiException) {
        response = apiError(err.code, err.message);
      } else {
        // Name only: error messages can carry request data.
        console.error(`Unhandled error (${err instanceof Error ? err.name : 'unknown'})`);
        response = apiError('E_INTERNAL', 'Internal server error');
      }
    }

    // Attach CORS headers to every response.
    const newHeaders = new Headers(response.headers);
    for (const [k, v] of Object.entries(CORS_HEADERS)) newHeaders.set(k, v);
    return new Response(response.body, {
      status: response.status,
      headers: newHeaders,
    });
  },

  // Daily cron (wrangler.toml [triggers]): removes ended sessions and old IP addresses.
  async scheduled(_event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const r = await purgeExpired(env, Math.floor(Date.now() / 1000));
    console.log(`purge: ${r.sessions} sessions, ${r.audit} audit rows anonymised`);
  },
} satisfies ExportedHandler<Env>;
