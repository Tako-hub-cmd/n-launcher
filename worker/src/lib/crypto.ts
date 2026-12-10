function base64urlEncode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

// RFC 7636: 32 random bytes → 43-char base64url (256 bits entropy).
export function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64urlEncode(bytes);
}

// code_challenge = BASE64URL(SHA-256(ASCII(code_verifier)))
export async function computeCodeChallenge(verifier: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64urlEncode(new Uint8Array(hash));
}

const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');

export async function sha256hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

// ---- Sealed values (AES-256-GCM) -------------------------------------------------------------
// Discord access tokens are stored sealed, so a database dump or backup alone does not hand out
// working tokens. The key is derived (HKDF) from a Worker secret and never stored anywhere.

const enc = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const SEAL_PREFIX = 'v1.';

async function sealKey(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error('seal: secret missing');
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('n-launcher'), info: enc.encode('session-discord-token-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

/** "v1.<iv>.<ciphertext>", both base64. */
export async function seal(secret: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(secret), enc.encode(plain));
  return `${SEAL_PREFIX}${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

/**
 * Opens a value from seal(). Rows written before sealing existed hold the plain token and are
 * returned as they are (they expire within a day). null when the value was tampered with or the
 * secret changed: the caller treats the session as gone.
 */
export async function unseal(secret: string, stored: string): Promise<string | null> {
  if (!stored.startsWith(SEAL_PREFIX)) return stored;
  const [ivB64, ctB64] = stored.slice(SEAL_PREFIX.length).split('.');
  if (!ivB64 || !ctB64) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, await sealKey(secret), unb64(ctB64));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/** Constant-time string comparison for secrets of equal, public length. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// HMAC-SHA-256 hex. With a secret that lives only in the Worker, a database dump alone is not
// enough to test guesses offline.
export async function hmacSha256hex(secret: string, value: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(value)));
}
