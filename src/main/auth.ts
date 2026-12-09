import { shell } from 'electron';
import http from 'node:http';
import crypto from 'node:crypto';
import type { Result } from '../types';

const CLIENT_ID = process.env.NEXUS_CLIENT_ID ?? '';
const PORT_MIN = 49152;
const PORT_MAX = 65535;
const TIMEOUT_MS = 120_000;

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function sha256(s: string): string {
  return base64url(crypto.createHash('sha256').update(s).digest() as Buffer);
}

function randomPort(): number {
  return Math.floor(Math.random() * (PORT_MAX - PORT_MIN + 1)) + PORT_MIN;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  user: string;
}

export function startPkceFlow(
  onStatus: (text: string) => void,
): Promise<Result<AuthResult>> {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = sha256(verifier);
  const state = base64url(crypto.randomBytes(16));
  const port = randomPort();
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  const url = new URL('https://discord.com/api/oauth2/authorize');
  url.searchParams.set('client_id', CLIENT_ID);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'identify guilds');
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);

  return new Promise<Result<AuthResult>>(resolve => {
    let done = false;
    // Track open sockets so we can forcefully destroy them on timeout.
    const sockets = new Set<import('node:net').Socket>();

    const finish = (result: Result<AuthResult>): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      server.close();
      // Destroy any lingering keep-alive connections so the process does not hang.
      for (const s of sockets) s.destroy();
      sockets.clear();
      resolve(result);
    };

    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><p>Du kannst dieses Fenster schließen.</p></body></html>');

      if (!req.url?.startsWith('/callback')) return;
      const cb = new URL(req.url, `http://127.0.0.1:${port}`);
      const retState = cb.searchParams.get('state');
      const code = cb.searchParams.get('code');
      const error = cb.searchParams.get('error');

      if (error) { finish({ ok: false, error: { code: 'E_AUTH_CODE', message: `Discord: ${error}` } }); return; }
      if (retState !== state) { finish({ ok: false, error: { code: 'E_AUTH_STATE', message: 'CSRF-Schutz ausgelöst. Bitte erneut anmelden.' } }); return; }
      if (!code) { finish({ ok: false, error: { code: 'E_AUTH_CODE', message: 'Kein Autorisierungscode erhalten.' } }); return; }

      onStatus('Token wird ausgetauscht…');
      void (async () => {
        try {
          const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ client_id: CLIENT_ID, grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }),
          });
          if (!tokenRes.ok) { finish({ ok: false, error: { code: 'E_AUTH_CODE', message: 'Token-Austausch fehlgeschlagen.' } }); return; }
          const tokens = await tokenRes.json() as { access_token: string; refresh_token: string };

          onStatus('Nutzerdaten werden geladen…');
          const userRes = await fetch('https://discord.com/api/v10/users/@me', {
            headers: { Authorization: `Bearer ${tokens.access_token}` },
          });
          const u = await userRes.json() as { username: string; discriminator: string };
          const user = u.discriminator === '0' ? u.username : `${u.username}#${u.discriminator}`;
          finish({ ok: true, value: { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, user } });
        } catch {
          finish({ ok: false, error: { code: 'E_AUTH_CODE', message: 'Netzwerkfehler beim Token-Austausch.' } });
        }
      })();
    });

    server.on('connection', s => {
      sockets.add(s);
      s.once('close', () => sockets.delete(s));
    });

    server.listen(port, '127.0.0.1', () => {
      onStatus('Browser wird geöffnet…');
      void shell.openExternal(url.toString());
      onStatus('Warte auf Discord-Anmeldung…');
    });

    const timer = setTimeout(() => {
      finish({ ok: false, error: { code: 'E_AUTH_TIMEOUT', message: 'Anmeldung abgelaufen (120 s). Bitte erneut versuchen.' } });
    }, TIMEOUT_MS);
  });
}
