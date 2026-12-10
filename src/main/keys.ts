import crypto from 'node:crypto';
import { app } from 'electron';

// ── Payload signing key ───────────────────────────────────────────────────────
//
// Generation (run once, keep private key offline / in an air-gapped vault or HSM):
//   openssl genpkey -algorithm ed25519 -out signing_private.pem
//   openssl pkey -in signing_private.pem -pubout -out signing_public.pem
//
// Replace PAYLOAD_SIGNING_KEY_PEM with the contents of signing_public.pem.
// The private key must NEVER enter this repository or any build server.
//
// Rotation: generate a new pair, update this constant, and re-sign all manifests
// before the next release window. The old key signs nothing once replaced here.
//
// PLACEHOLDER: RFC 8032 §6.1 Test Vector 1 public key.
// This key is public knowledge and will NOT validate production manifests.
// Replace at build time — see generation instructions above.
const PLACEHOLDER_PEM =
  '-----BEGIN PUBLIC KEY-----\n' +
  'MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n' +
  '-----END PUBLIC KEY-----\n';

// Marker of the RFC 8032 test key above: its private key is published, so anyone could sign a
// manifest for it. A packaged build refuses it (every manifest then fails E_MANIFEST_SIGNATURE).
const TEST_KEY_MARKER = '11qYAYKxCrfVS';

// NEXUS_SIGNING_PUBLIC_KEY: development override, honoured ONLY in an unpackaged dev build.
// In a packaged build an environment variable must never be able to swap the trust anchor:
// that would let anyone who can set a variable on the PC have any file accepted as genuine.
// Env vars on Windows cannot contain literal newlines; encode them as \n (backslash-n).
function signingKeyPem(): string {
  const runtimeKeyPem = app?.isPackaged ? undefined : process.env['NEXUS_SIGNING_PUBLIC_KEY'];
  return runtimeKeyPem ? runtimeKeyPem.replace(/\\n/g, '\n') : PLACEHOLDER_PEM;
}

let _cached: crypto.KeyObject | undefined;

export function getPayloadSigningKey(): crypto.KeyObject {
  if (!_cached) {
    const pem = signingKeyPem();
    if (app?.isPackaged && pem.includes(TEST_KEY_MARKER)) {
      throw new Error('payload signing key is the public RFC 8032 test key; set the real key before release');
    }
    _cached = crypto.createPublicKey({ key: pem, format: 'pem', type: 'spki' });
  }
  return _cached;
}
