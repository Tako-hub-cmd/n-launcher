#!/usr/bin/env node
// Release gate (runs before `npm run dist`): stops an installer from being built with settings
// that are only meant for development.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const problems = [];

// The payload signing key must not be the public RFC 8032 test key (its private key is published).
const keys = readFileSync(join(root, 'src', 'main', 'keys.ts'), 'utf8');
const pem = keys.match(/PLACEHOLDER_PEM\s*=([\s\S]*?);/)?.[1] ?? '';
if (pem.includes('11qYAYKxCrfVS')) {
  problems.push('src/main/keys.ts: PLACEHOLDER_PEM is still the RFC 8032 test key. Put the real payload signing public key there.');
}

if (problems.length) {
  console.error('[check-release] not ready for a release build:');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('[check-release] ok');
