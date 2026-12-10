// Generic preflight: system check facts → result. Run: node --test test/system-check.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

let mod, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nl-syscheck-'));
  const out = join(dir, 'bundle.mjs');
  await build({
    stdin: { contents: "export * from './src/main/system-check';", resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error',
  });
  mod = await import(pathToFileURL(out).href);
});
after(() => rm(dir, { recursive: true, force: true }));

const GB = 1024 ** 3;
const facts = (o = {}) => ({
  platform: 'win32', arch: 'x64', release: '10.0.19045', freeBytes: 50 * GB, writeError: null, clockSkewS: 2, ...o,
});

test('supported Windows with space: one detail line', () => {
  const r = mod.evaluate(facts());
  assert.equal(r.ok, true);
  assert.equal(r.value, 'Windows 10 x64, Build 19045 · 50,0 GB frei');
  assert.match(mod.evaluate(facts({ release: '10.0.26100' })).value, /^Windows 11 x64, Build 26100/);
});

test('unsupported system: E_PLATFORM with a plain reason', () => {
  assert.equal(mod.evaluate(facts({ platform: 'linux' })).error.code, 'E_PLATFORM');
  assert.match(mod.evaluate(facts({ arch: 'ia32' })).error.message, /64-Bit/);
  assert.match(mod.evaluate(facts({ release: '6.3.9600' })).error.message, /Windows 10/);
});

test('disk: too little space or a full disk -> E_DISK_SPACE; no write access -> E_INTERNAL with a hint', () => {
  const low = mod.evaluate(facts({ freeBytes: 100 * 1024 * 1024 }));
  assert.equal(low.error.code, 'E_DISK_SPACE');
  assert.match(low.error.message, /100 MB frei/);
  assert.equal(mod.evaluate(facts({ writeError: 'ENOSPC' })).error.code, 'E_DISK_SPACE');
  const denied = mod.evaluate(facts({ writeError: 'EACCES' }));
  assert.equal(denied.error.code, 'E_INTERNAL');
  assert.match(denied.error.message, /Schreibzugriff/);
});

test('clock: a large skew is a hint in the detail, never a failure; unknown space is left out', () => {
  const r = mod.evaluate(facts({ clockSkewS: -900, freeBytes: null }));
  assert.equal(r.ok, true);
  assert.equal(r.value, 'Windows 10 x64, Build 19045 · Systemuhr weicht 15 Min. ab');
});

test('gatherFacts: real temp folder is writable, server time drives the skew, offline is fine', async () => {
  const f = await mod.gatherFacts({ dataDir: join(dir, 'Nexus'), serverTimeMs: async () => 1_000_000, now: () => 1_060_000 });
  assert.equal(f.writeError, null);
  assert.equal(f.clockSkewS, 60);
  assert.ok(f.freeBytes === null || f.freeBytes > 0);
  const off = await mod.gatherFacts({ dataDir: join(dir, 'Nexus'), serverTimeMs: async () => { throw new Error('offline'); } });
  assert.equal(off.clockSkewS, null);
});
