// Payload: signature verification, download, cleanup. Run: node --test test/payload.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// payload.ts imports crypto (node:crypto), fs, http, etc. — no Electron needed.
// But the keys.ts file tries to load: stub it so we don't bring in production keys.
const ELECTRON_STUB = `export const app = {}; export const ipcMain = { handle() {}, removeHandler() {} };`;
const stubElectron = {
  name: 'stub-electron',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: ELECTRON_STUB, loader: 'js' }));
  },
};

let mod, dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nl-payload-'));
  const out = join(dir, 'bundle.mjs');
  await build({
    stdin: {
      contents: "export * from './src/main/payload'; export * from './src/main/api';",
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: out,
    logLevel: 'error',
    plugins: [stubElectron],
  });
  mod = await import(pathToFileURL(out).href);
});

after(() => rm(dir, { recursive: true, force: true }));

// ── Test keypair ─────────────────────────────────────────────────────────────

const { publicKey: sigPub, privateKey: sigPriv } = crypto.generateKeyPairSync('ed25519');

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeManifestFields(overrides = {}) {
  return { version: '1.0.0', file: 'payload.bin', sha256: 'abc', size: 42, keyEnvelope: 'env', ...overrides };
}

function signManifest(fields) {
  // Must match payload.ts canonicalize: sort entries alphabetically, then JSON.stringify.
  const { signature: _sig, ...rest } = fields;
  const sorted = Object.fromEntries(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(sorted), 'utf8'), sigPriv).toString('base64');
  return { ...fields, signature };
}

function fakeServer(routes = {}) {
  return new Promise(resolve => {
    const calls = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const url = new URL(req.url, 'http://x');
        calls.push({ method: req.method, path: url.pathname });
        const send = (status, json) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(json));
        };
        const route = routes[url.pathname];
        if (route) return route(url, send, body);
        send(404, { ok: false, error: { code: 'E_NOT_FOUND', message: 'nope' } });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        calls,
        base,
        close: () => new Promise(cr => {
          try { server.closeAllConnections(); } catch {}
          server.close(cr);
        }),
      });
    });
  });
}

function makeDeps(apiBase, fetchFn, extra = {}) {
  return {
    api: mod.createApi(apiBase, fetch),
    fetchFn: fetchFn ?? fetch,
    sessionToken: 'T1',
    hwid: 'H'.repeat(64),
    sessionId: 'sess-' + Math.random().toString(36).slice(2),
    nonce: 'N1',
    endpoint: 'http://127.0.0.1:1',
    logPath: join(dir, 'launcher.log'),
    signingKey: sigPub,
    ...extra,
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test('valid signature: fetchManifest succeeds', async () => {
  const fields = makeManifestFields();
  const manifest = signManifest(fields);
  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
  });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch));
  const r = await manager.fetchManifest();
  await w.close();
  assert.equal(r.ok, true);
  assert.equal(r.value.version, '1.0.0');
  assert.equal(r.value.size, 42);
});

test('fetchManifest: version below minVersion → E_PAYLOAD_VERSION', async () => {
  const fields = makeManifestFields({ version: '0.9.0' });
  const manifest = signManifest(fields);
  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
  });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch, { minVersion: '1.0.0' }));
  const r = await manager.fetchManifest();
  await w.close();
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'E_PAYLOAD_VERSION');
});

test('fetchManifest: version below stored floor (ratchet) → E_PAYLOAD_VERSION', async () => {
  let stored = '1.5.0';
  // Try to load v1.4.0 after the ratchet is at 1.5.0 — should be rejected.
  const fields = makeManifestFields({ version: '1.4.0' });
  const manifest = signManifest(fields);
  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
  });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch, {
    getStoredMinVersion: () => stored,
    setStoredMinVersion: v => { stored = v; },
  }));
  const r = await manager.fetchManifest();
  await w.close();
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'E_PAYLOAD_VERSION');
});

test('materialize: ratchet advances to accepted version (not in fetchManifest)', async () => {
  let stored = '0.0.0';
  const fields = makeManifestFields({ version: '1.0.0' });
  const manifest = signManifest(fields);
  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
  });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch, {
    getStoredMinVersion: () => stored,
    setStoredMinVersion: v => { stored = v; },
  }));
  const r = await manager.fetchManifest();
  await w.close();
  assert.equal(r.ok, true);
  assert.equal(stored, '0.0.0', 'ratchet must not advance in fetchManifest — a failed download cannot lock out the previous version');

  const matResult = await manager.materialize(Buffer.alloc(4));
  assert.equal(matResult.ok, true);
  assert.equal(stored, '1.0.0', 'ratchet should advance after materialize');
  await manager.cleanup();
});

test('tampered manifest: E_MANIFEST_SIGNATURE before any download request', async () => {
  const fields = makeManifestFields();
  const manifest = signManifest(fields);
  const tampered = { ...manifest, size: 999 }; // tamper AFTER signing

  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...tampered }),
    '/payload/download-url': (_u, send) => send(200, { ok: true, url: 'http://never' }),
  });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch));
  const r = await manager.fetchManifest();
  await w.close();

  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'E_MANIFEST_SIGNATURE');
  // download-url must NOT have been requested
  assert.equal(w.calls.filter(c => c.path === '/payload/download-url').length, 0);
});

test('download with correct sha256 returns Buffer', async () => {
  const payload = Buffer.from('hello-payload');
  const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
  const fields = makeManifestFields({ size: payload.length, sha256 });
  const manifest = signManifest(fields);

  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
    '/payload/download-url': (_u, send) => send(200, { ok: true, url: 'http://fake/file', expiresAt: 0 }),
  });

  // fakeFetch ignores the URL and returns the payload bytes
  const fakeFetch = async (_url, _init) => new Response(payload);

  const manager = new mod.PayloadManager(makeDeps(w.base, fakeFetch));
  await manager.fetchManifest();
  const r = await manager.download(new AbortController().signal);
  await w.close();

  assert.equal(r.ok, true);
  assert.equal(r.value.length, payload.length);
  assert.deepEqual([...r.value], [...payload]);
});

test('download: sha256 mismatch → E_CHECKSUM', async () => {
  const payload = Buffer.from('hello-payload');
  // Manifest signed with wrong sha256 — the signed hash does not match the actual bytes.
  const fields = makeManifestFields({ size: payload.length, sha256: 'deadbeef' });
  const manifest = signManifest(fields);

  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
    '/payload/download-url': (_u, send) => send(200, { ok: true, url: 'http://fake/file', expiresAt: 0 }),
  });

  const fakeFetch = async (_url, _init) => new Response(payload);
  const manager = new mod.PayloadManager(makeDeps(w.base, fakeFetch));
  await manager.fetchManifest();
  const r = await manager.download(new AbortController().signal);
  await w.close();

  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'E_CHECKSUM');
});

test('download: size mismatch → E_PAYLOAD_SIZE', async () => {
  const payload = Buffer.from('hello-payload');
  // Manifest claims a different size — size check fires before sha256 check.
  const fields = makeManifestFields({ size: 999 });
  const manifest = signManifest(fields);

  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
    '/payload/download-url': (_u, send) => send(200, { ok: true, url: 'http://fake/file', expiresAt: 0 }),
  });

  const fakeFetch = async (_url, _init) => new Response(payload);
  const manager = new mod.PayloadManager(makeDeps(w.base, fakeFetch));
  await manager.fetchManifest();
  const r = await manager.download(new AbortController().signal);
  await w.close();

  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'E_PAYLOAD_SIZE');
});

test('waitForTarget timeout: E_TARGET_TIMEOUT and materialize file is gone', async () => {
  const w = await fakeServer({
    '/session/revoke': (_u, send) => send(200, { ok: true }),
  });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch, {
    isRunning: async () => false,
  }));

  // Materialize a file first
  const matResult = await manager.materialize(Buffer.from('some-data'));
  assert.equal(matResult.ok, true, 'materialize should succeed');
  const matPath = matResult.value;
  assert.ok(fs.existsSync(matPath), 'file should exist before timeout');

  // Short timeout to avoid a slow test
  const r = await manager.waitForTarget(50);
  await w.close();

  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'E_TARGET_TIMEOUT');
  assert.ok(!fs.existsSync(matPath), 'materialized file should be deleted by cleanup');
});

test('cleanup after materialize removes the file; idempotent', async () => {
  const w = await fakeServer({
    '/session/revoke': (_u, send) => send(200, { ok: true }),
  });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch));

  const r = await manager.materialize(Buffer.from('some-data'));
  assert.equal(r.ok, true);
  const filePath = r.value;
  assert.ok(fs.existsSync(filePath), 'file should exist before cleanup');

  await manager.cleanup();
  assert.ok(!fs.existsSync(filePath), 'file should be gone after cleanup');

  // Calling cleanup a second time must not throw
  await manager.cleanup();
  await w.close();
});

// ── Heartbeat: the running payload asks the launcher, the launcher asks the Worker ──

async function beatOnce(validate) {
  const w = await fakeServer({ '/session/validate': validate });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch));
  const ended = manager.heartbeat(60_000);
  await manager.heartbeatReady;
  const local = `http://127.0.0.1:${manager.heartbeatPort}`;
  const post = (path, body) => fetch(local + path, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
  const hello = await post('/hello', { nonce: 'N1' });
  const beat = await post('/beat', { token: hello.token });
  return { w, manager, ended, beat };
}

test('heartbeat: GET /session/validate with token and HWID; active licence keeps the payload running', async () => {
  let seen;
  const { w, manager, ended, beat } = await beatOnce((u, send) => {
    seen = u;
    send(200, { ok: true, tier: '1m', expiresAt: 0, admin: false, licenceStatus: 'active', licence: { tier: '1m', expiresAt: null } });
  });
  assert.deepEqual(beat, { ok: true });
  assert.deepEqual(w.calls.filter(c => c.path === '/session/validate').map(c => c.method), ['GET']);
  assert.ok(seen);
  await manager.cleanup();
  assert.deepEqual(await ended, { ok: true, value: undefined });
  await w.close();
});

test('heartbeat: a licence locked or run out in the meantime ends the payload with its own code', async () => {
  for (const [status, code] of [
    ['revoked', 'E_LICENCE_REVOKED'],
    ['expired', 'E_LICENCE_EXPIRED'],
    ['hwid_mismatch', 'E_HWID_MISMATCH'],
  ]) {
    const { w, ended, beat } = await beatOnce((_u, send) =>
      send(200, { ok: true, tier: 'x', expiresAt: 0, admin: false, licenceStatus: status, licence: null }));
    assert.deepEqual(beat, { ok: false }, status);
    const r = await ended;
    assert.equal(r.ok, false, status);
    assert.equal(r.error.code, code, status);
    await w.close();
  }
});

test('heartbeat: leaving the Discord server ends the payload; a Worker hiccup does not', async () => {
  let { w, ended, beat } = await beatOnce((_u, send) =>
    send(403, { ok: false, error: { code: 'E_GUILD_MISSING', message: 'x' } }));
  assert.deepEqual(beat, { ok: false });
  assert.equal((await ended).error.code, 'E_GUILD_MISSING');
  await w.close();

  let manager;
  ({ w, manager, ended, beat } = await beatOnce((_u, send) =>
    send(500, { ok: false, error: { code: 'E_INTERNAL', message: 'x' } })));
  assert.deepEqual(beat, { ok: true }, 'grace on a 500');
  await manager.cleanup();
  assert.equal((await ended).ok, true);
  await w.close();
});

// ── Hardening ───────────────────────────────────────────────────────────────────

test('download: more bytes than the signed size are refused while streaming', async () => {
  const signed = Buffer.from('short');
  const sha256 = crypto.createHash('sha256').update(signed).digest('hex');
  const manifest = signManifest(makeManifestFields({ size: signed.length, sha256 }));
  const w = await fakeServer({
    '/payload/manifest': (_u, send) => send(200, { ok: true, ...manifest }),
    '/payload/download-url': (_u, send) => send(200, { ok: true, url: 'http://fake/file', expiresAt: 0 }),
  });
  // A stream without Content-Length that keeps sending.
  const big = () => new Response(new ReadableStream({
    pull(c) { c.enqueue(new Uint8Array(1024)); },
  }));
  const manager = new mod.PayloadManager(makeDeps(w.base, async () => big()));
  await manager.fetchManifest();
  const r = await manager.download(new AbortController().signal);
  await w.close();
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'E_PAYLOAD_SIZE');
});

test('payload environment: only Windows basics and NEXUS_ values, no launcher secrets', () => {
  const env = mod.payloadEnv(
    { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows\\System32', TEMP: 'C:\\T', NODE_OPTIONS: '--inspect',
      ELECTRON_RUN_AS_NODE: '1', NEXUS_SIGNING_PUBLIC_KEY: 'x', GITHUB_TOKEN: 'secret', USERPROFILE: 'C:\\U' },
    { NEXUS_SESSION: 'T1', NEXUS_NONCE: 'N1' },
  );
  assert.deepEqual(Object.keys(env).sort(), ['NEXUS_NONCE', 'NEXUS_SESSION', 'PATH', 'SystemRoot', 'TEMP', 'USERPROFILE']);
  assert.equal(env.PATH, 'C:\\Windows\\System32');
});

test('heartbeat server: foreign Host or a browser Origin is refused, big bodies are cut off', async () => {
  const w = await fakeServer({ '/session/validate': (_u, send) => send(200, { ok: true, licenceStatus: 'active' }) });
  const manager = new mod.PayloadManager(makeDeps(w.base, fetch));
  const ended = manager.heartbeat(60_000);
  await manager.heartbeatReady;
  const port = manager.getHeartbeatPort();
  const raw = (headers, body = '{"nonce":"N1"}') => new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port, path: '/hello', method: 'POST', headers }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', () => resolve('reset'));
    req.end(body);
  });
  assert.equal(await raw({ host: `evil.example:${port}` }), 403);
  assert.equal(await raw({ host: `127.0.0.1:${port}`, origin: 'https://evil.example' }), 403);
  const big = await raw({ host: `127.0.0.1:${port}` }, JSON.stringify({ nonce: 'N1', pad: 'x'.repeat(10_000) }));
  assert.ok(big === 413 || big === 'reset', `big body: ${big}`);
  // The real payload still gets its token.
  assert.equal(await raw({ host: `127.0.0.1:${port}` }), 200);
  // Wrong nonce of the same length: refused (constant-time compare).
  assert.equal(await raw({ host: `127.0.0.1:${port}` }, '{"nonce":"N2"}'), 403);
  await manager.cleanup();
  await ended;
  await w.close();
});
