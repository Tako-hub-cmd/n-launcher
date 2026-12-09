import crypto from 'node:crypto';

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
// Replace it at build time by injecting the real key via an environment variable
// or a secrets manager, e.g.:
//   const PAYLOAD_SIGNING_KEY_PEM = process.env.NEXUS_SIGNING_PUBLIC_KEY ?? PLACEHOLDER_PEM;
const PAYLOAD_SIGNING_KEY_PEM =
  '-----BEGIN PUBLIC KEY-----\n' +
  'MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n' +
  '-----END PUBLIC KEY-----\n';

let _cached: crypto.KeyObject | undefined;

export function getPayloadSigningKey(): crypto.KeyObject {
  if (!_cached) {
    _cached = crypto.createPublicKey({ key: PAYLOAD_SIGNING_KEY_PEM, format: 'pem', type: 'spki' });
  }
  return _cached;
}
