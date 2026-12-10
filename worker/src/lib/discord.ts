import { ApiException } from '../errors.js';
import type { DiscordMember, DiscordTokenResponse, DiscordUser } from '../types.js';

const API = 'https://discord.com/api/v10';

// Only what the launcher needs: who the user is, and their membership of our one server.
// (No 'guilds': that would let a stolen token read the user's whole server list.)
const REQUIRED_SCOPES = ['identify', 'guilds.members.read'];

export function buildAuthUrl(
  clientId: string,
  redirectUri: string,
  state: string,
  codeChallenge: string,
): string {
  const u = new URL(`${API}/oauth2/authorize`);
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', REQUIRED_SCOPES.join(' '));
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

export async function exchangeCode(
  code: string,
  redirectUri: string,
  codeVerifier: string,
  clientId: string,
  clientSecret: string,
): Promise<DiscordTokenResponse> {
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id:     clientId,
      client_secret: clientSecret,
      grant_type:    'authorization_code',
      code,
      redirect_uri:  redirectUri,
      code_verifier: codeVerifier,
    }),
  });
  if (!res.ok) {
    throw new ApiException('E_AUTH_CODE', `Discord token exchange failed: ${res.status}`);
  }
  const data = await res.json() as DiscordTokenResponse;

  // Verify the token actually carries the scopes we need.
  const granted = data.scope.split(' ');
  const missing = REQUIRED_SCOPES.filter(s => !granted.includes(s));
  if (missing.length > 0) {
    throw new ApiException('E_SCOPE_MISSING', `Missing scopes: ${missing.join(', ')}`);
  }
  return data;
}

// Ends the user's grant at Discord (logout). Best effort: a failure here must not block logout.
export async function revokeToken(token: string, clientId: string, clientSecret: string): Promise<void> {
  try {
    await fetch(`${API}/oauth2/token/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, token, token_type_hint: 'access_token',
      }).toString(),
    });
  } catch { /* network: the token still expires on its own */ }
}

export async function getUser(accessToken: string): Promise<DiscordUser> {
  const res = await fetch(`${API}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new ApiException('E_AUTH_CODE', `Discord /users/@me failed: ${res.status}`);
  }
  return res.json() as Promise<DiscordUser>;
}

// Returns null if user is not in the guild.
// Throws E_SCOPE_MISSING if the token lacks guilds.members.read.
// Throws E_GUILD_MISSING on unexpected non-404 errors.
export async function getGuildMember(
  accessToken: string,
  guildId: string,
): Promise<DiscordMember | null> {
  const res = await fetch(`${API}/users/@me/guilds/${guildId}/member`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (res.status === 200) return res.json() as Promise<DiscordMember>;
  if (res.status === 404) return null;  // Not a guild member.

  // 401 from this endpoint means the token does not carry guilds.members.read.
  // Discord returns 401 (not 403) for missing scope on this endpoint.
  if (res.status === 401) {
    throw new ApiException(
      'E_SCOPE_MISSING',
      'Token missing guilds.members.read scope — user must re-authenticate',
    );
  }

  throw new ApiException('E_GUILD_MISSING', `Guild member check failed: ${res.status}`);
}
