// Discord login through the Worker (PKCE lives there; the client secret never reaches this app).
//
//   1. listen on 127.0.0.1 on the first free CALLBACK_PORTS entry
//   2. GET  /auth/discord/start?redirect_uri=…   → authUrl, state
//   3. open authUrl in the user's browser; Discord redirects back to the loopback server
//   4. POST /auth/discord/callback {code, state, hwid} → session token
//
// Discord only accepts redirect URIs registered for the app, port included, so the ports are
// fixed. Every entry must be listed in the Developer Portal under OAuth2 → Redirects.
// No Electron import: main.ts injects shell.openExternal and the API client.
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Result } from '../types';
import type { ApiClient } from './api';
import { toServiceError } from './api';
import { callbackHeaders, callbackOutcome, newNonce, renderCallbackPage } from './callback-page';

export const CALLBACK_PORTS: readonly number[] = [38741, 38742, 38743];
export const LOGIN_TIMEOUT_MS = 120_000;

export interface LoginSession {
  token: string;
  user: string;
  /** Discord user id and avatar hash, for the profile picture. avatar null = Discord default. */
  userId: string;
  avatar: string | null;
  member: boolean;
  inviteUrl: string;
}

export interface AuthDeps {
  api: ApiClient;
  openExternal(url: string): Promise<void>;
  hwid(): Promise<string | null>;
  /** Called the moment the browser comes back, so the user lands in the launcher, not the tab. */
  focusApp?(): void;
  ports?: readonly number[];
  timeoutMs?: number;
}

interface StartResponse { authUrl: string; state: string }
interface CallbackResponse {
  sessionToken: string;
  user: { id: string; username: string; avatar?: string | null };
  member: boolean;
  inviteUrl: string;
}

const fail = (code: string, message?: string): Result<never> =>
  ({ ok: false, error: message ? { code, message } : toServiceError(code) });

/** The browser may only be sent to Discord's own authorize page, carrying our redirect and state. */
export function isExpectedAuthUrl(raw: string, redirectUri: string, state: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:'
      && u.hostname === 'discord.com'
      && u.port === ''
      && /^\/(api\/v\d+\/)?oauth2\/authorize$/.test(u.pathname)
      && u.searchParams.get('redirect_uri') === redirectUri
      && u.searchParams.get('state') === state;
  } catch {
    return false;
  }
}

function listenOnFirstFree(server: http.Server, ports: readonly number[]): Promise<number | null> {
  return new Promise(resolve => {
    const tryAt = (i: number): void => {
      if (i >= ports.length) { resolve(null); return; }
      const onError = (): void => tryAt(i + 1);
      server.once('error', onError);
      server.listen(ports[i], '127.0.0.1', () => {
        server.off('error', onError);
        resolve((server.address() as AddressInfo).port);
      });
    };
    tryAt(0);
  });
}

export async function login(deps: AuthDeps, onStatus: (text: string) => void): Promise<Result<LoginSession>> {
  const ports = deps.ports ?? CALLBACK_PORTS;
  const sockets = new Set<Socket>();
  let onCallback: (url: URL) => void = () => {};
  // Set once /auth/discord/start answered; until then no callback is accepted.
  let expectedState: string | null = null;
  let boundPort = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    // Discord redirects to exactly http://127.0.0.1:<port>/callback. Another Host means a web
    // page reached us through DNS rebinding; it gets nothing and the login keeps waiting.
    if (req.headers.host !== `127.0.0.1:${boundPort}`) {
      res.writeHead(403).end();
      return;
    }
    // A request with another state (a stale tab, or anything trying to slip in its own code)
    // is answered but ignored: the login keeps waiting for the real redirect.
    const matches = expectedState !== null && url.searchParams.get('state') === expectedState;
    const nonce = newNonce();
    res.writeHead(200, callbackHeaders(nonce));
    res.end(renderCallbackPage(matches ? callbackOutcome(url.searchParams) : 'invalid', nonce));
    if (!matches) return;
    deps.focusApp?.();
    onCallback(url);
  });
  server.on('connection', s => { sockets.add(s); s.once('close', () => sockets.delete(s)); });

  try {
    const port = await listenOnFirstFree(server, ports);
    if (port === null) {
      return fail('E_AUTH_CODE', `Anmelde-Port belegt (${ports.join(', ')}). Schließe andere Launcher-Fenster.`);
    }
    boundPort = port;
    const redirectUri = `http://127.0.0.1:${port}/callback`;

    onStatus('Anmeldung wird vorbereitet…');
    const start = await deps.api.get<StartResponse>(`/auth/discord/start?redirect_uri=${encodeURIComponent(redirectUri)}`);
    if (!start.ok) return start;
    const { authUrl, state } = start.value;
    if (!isExpectedAuthUrl(authUrl, redirectUri, state)) return fail('E_AUTH_CODE');
    expectedState = state;

    const callback = new Promise<URL | null>(resolve => {
      const timer = setTimeout(() => resolve(null), deps.timeoutMs ?? LOGIN_TIMEOUT_MS);
      onCallback = url => { clearTimeout(timer); resolve(url); };
    });

    onStatus('Browser wird geöffnet…');
    await deps.openExternal(authUrl);
    onStatus('Warte auf deine Bestätigung in Discord…');

    const cb = await callback;
    if (!cb) return fail('E_AUTH_TIMEOUT');
    if (cb.searchParams.get('state') !== state) return fail('E_AUTH_STATE');
    if (cb.searchParams.get('error') === 'access_denied') return fail('E_AUTH_CODE', 'Anmeldung in Discord abgebrochen.');
    const code = cb.searchParams.get('code');
    if (!code) return fail('E_AUTH_CODE');

    onStatus('Anmeldung wird abgeschlossen…');
    const r = await deps.api.post<CallbackResponse>('/auth/discord/callback', {
      body: { code, state, hwid: await deps.hwid() },
    });
    if (!r.ok) return r;
    const { sessionToken, user, member, inviteUrl } = r.value;
    return {
      ok: true,
      value: { token: sessionToken, user: user.username, userId: user.id, avatar: user.avatar ?? null, member, inviteUrl },
    };
  } finally {
    server.close();
    for (const s of sockets) s.destroy();
  }
}
