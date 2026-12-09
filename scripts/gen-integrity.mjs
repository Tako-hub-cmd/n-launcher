#!/usr/bin/env node
/**
 * Post-build script: scans dist/ and generates integrity.json with SHA-256
 * hashes for every output file. Run as part of the build pipeline, not by hand.
 *
 * Usage: node scripts/gen-integrity.mjs
 * Output: dist/integrity.json
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const outFile = join(distDir, 'integrity.json');

/** Recursively enumerate all files under dir. */
function walk(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...walk(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

const files = walk(distDir).filter(f => !f.endsWith('integrity.json'));

const hashes = {};
for (const file of files) {
  const rel = relative(distDir, file).replace(/\\/g, '/');
  const buf = readFileSync(file);
  const hash = createHash('sha256').update(buf).digest('hex');
  hashes[rel] = hash;
}

const manifest = {
  generated: new Date().toISOString(),
  algorithm: 'sha256',
  files: hashes,
};

writeFileSync(outFile, JSON.stringify(manifest, null, 2), 'utf8');
console.log(`[gen-integrity] wrote ${Object.keys(hashes).length} entries → dist/integrity.json`);
