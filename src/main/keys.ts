import crypto from 'node:crypto';

// Production Ed25519 public key (SubjectPublicKeyInfo / PEM).
// Replace with the real signing key at build time.
// RFC 8032 §6.1 Test Vector 1 — placeholder; will NOT validate production manifests.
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
