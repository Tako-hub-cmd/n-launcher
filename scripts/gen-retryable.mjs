#!/usr/bin/env node
/**
 * Generates src/types/retryable.generated.ts from loader/api/contract.json.
 * Run after editing the contract to keep the TypeScript constants in sync.
 *
 * Usage: node scripts/gen-retryable.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const contractPath = join(root, 'loader', 'api', 'contract.json');
const outPath = join(root, 'src', 'types', 'retryable.generated.ts');

const contract = JSON.parse(readFileSync(contractPath, 'utf8'));

const retryable = contract.retryable_errors;
const inline = contract.inline_license_errors;

if (!Array.isArray(retryable) || !Array.isArray(inline)) {
  console.error('[gen-retryable] contract.json missing retryable_errors or inline_license_errors');
  process.exit(1);
}

const ts = `\
// Generated from loader/api/contract.json — do not edit by hand.
// Re-run scripts/gen-retryable.mjs after changing the contract.

export const RETRYABLE_ERRORS: readonly string[] = ${JSON.stringify(retryable)} as const;
export const INLINE_LICENSE_ERRORS: readonly string[] = ${JSON.stringify(inline)} as const;
`;

writeFileSync(outPath, ts, 'utf8');
console.log(`[gen-retryable] RETRYABLE_ERRORS=${JSON.stringify(retryable)}`);
console.log(`[gen-retryable] INLINE_LICENSE_ERRORS=${JSON.stringify(inline)}`);
console.log(`[gen-retryable] wrote → src/types/retryable.generated.ts`);
