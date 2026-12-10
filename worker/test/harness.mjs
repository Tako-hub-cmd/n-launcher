// Node-side test harness for the Worker: module loader, D1 and KV stand-ins, Discord stub.
import { DatabaseSync } from 'node:sqlite';
import { createPrivateKey, createPublicKey, sign as edSign } from 'node:crypto';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const WORKER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_SQL = readFileSync(join(WORKER_DIR, 'schema.sql'), 'utf8');

// ---- module loader -------------------------------------------------------------------------

const moduleCache = new Map();
let bundleDir;
let bundleSeq = 0;

/** Bundles worker/<relPath> with esbuild, imports the result, caches per path. */
export function loadModule(relPath) {
  if (!moduleCache.has(relPath)) {
    moduleCache.set(relPath, (async () => {
      bundleDir ??= mkdtempSync(join(tmpdir(), 'nl-worker-'));
      const outfile = join(bundleDir, `m${bundleSeq++}.mjs`);
      await build({
        entryPoints: [join(WORKER_DIR, relPath)],
        bundle: true, platform: 'neutral', format: 'esm', outfile, logLevel: 'error',
        mainFields: ['module', 'main'], loader: { '.json': 'json' },
      });
      return import(pathToFileURL(outfile).href);
    })());
  }
  return moduleCache.get(relPath);
}

// ---- D1 stand-in on node:sqlite ------------------------------------------------------------

function norm(args) {
  return args.map(a => {
    if (a === undefined) throw new Error('D1: undefined bind value');
    if (typeof a === 'boolean') return a ? 1 : 0;
    return a;
  });
}

class Statement {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...a) { return new Statement(this.db, this.sql, norm(a)); }
  async first(col) {
    const row = this.db.prepare(this.sql).get(...this.args);
    if (row === undefined) return null;
    return col === undefined ? { ...row } : row[col];
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.args).map(r => ({ ...r })), success: true };
  }
  async run() { return this.execSync(); }
  /** Synchronous core, D1-shaped result: `results` holds rows for row-returning statements, else []. */
  execSync() {
    const st = this.db.prepare(this.sql);
    if (st.columns().length > 0) {
      const results = st.all(...this.args).map(r => ({ ...r }));
      return { success: true, results, meta: { changes: 0, last_row_id: 0 } };
    }
    const r = st.run(...this.args);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

function createD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  return {
    prepare: sql => new Statement(db, sql),
    exec: async sql => { db.exec(sql); return { count: 1 }; },
    async batch(stmts) {
      // No await between BEGIN and COMMIT: overlapping batches serialize like real D1.
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(s.execSync());
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return out;
    },
  };
}

// ---- KV stand-in with its own clock --------------------------------------------------------

function createKV() {
  const store = new Map();
  let now = 0;
  return {
    async get(key, type) {
      const e = store.get(key);
      if (!e || (e.exp !== null && e.exp <= now)) { store.delete(key); return null; }
      return type === 'json' || type?.type === 'json' ? JSON.parse(e.value) : e.value;
    },
    async put(key, value, opts = {}) {
      const ttl = opts.expirationTtl;
      store.set(key, { value: String(value), exp: ttl ? now + ttl : null });
    },
    async delete(key) { store.delete(key); },
    __advance(seconds) { now += seconds; },
  };
}

// ---- Ed25519 test key ----------------------------------------------------------------------

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const TEST_SEED = Buffer.alloc(32, 7);
const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, TEST_SEED]), format: 'der', type: 'pkcs8' });
const PUBLIC_HEX = Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url').toString('hex');

/** Test Ed25519 key. `sign` signs timestamp + body as Discord does. */
export async function testKeyPair() {
  return {
    publicHex: PUBLIC_HEX,
    async sign(timestamp, body) {
      return edSign(null, Buffer.from(timestamp + body), privateKey).toString('hex');
    },
  };
}

// ---- env, ctx, Discord stub ----------------------------------------------------------------

export function createEnv(overrides = {}) {
  return {
    DB: createD1(),
    KV: createKV(),
    GUILD_ID: '1560633581502599311',
    ADMIN_ROLE_ID: 'admin-role',
    TEAM_ROLE_ID: 'team-role',
    TICKET_CHANNEL_ID: 'tickets-chan',
    DISCORD_CLIENT_ID: 'app-id',
    DISCORD_INVITE: 'u9a7gHQYnH',
    DISCORD_BOT_TOKEN: 'bot-test',
    DISCORD_CLIENT_SECRET: 'client-secret-test',
    KEY_PEPPER: 'test-pepper-0123456789abcdef0123456789',
    DISCORD_PUBLIC_KEY: PUBLIC_HEX,
    ...overrides,
  };
}

export function createCtx() {
  const pending = [];
  return {
    waitUntil(p) { pending.push(Promise.resolve(p)); },
    passThroughOnException() {},
    async flush() { await Promise.all(pending.splice(0)); },
  };
}

const DISCORD_PREFIX = 'https://discord.com/api/v10';

/** Replaces globalThis.fetch for Discord API URLs; any other URL throws. */
export function stubDiscord(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(DISCORD_PREFIX + '/')) throw new Error(`unexpected fetch: ${url}`);
    const method = (init.method ?? (typeof input === 'object' ? input.method : undefined) ?? 'GET').toUpperCase();
    const path = url.slice(DISCORD_PREFIX.length);
    let body = null;
    if (typeof init.body === 'string' && init.body) {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    calls.push({ method, path, body });
    const { status, json } = await handler(method, path, body);
    return new Response(json === undefined ? null : JSON.stringify(json), {
      status, headers: { 'Content-Type': 'application/json' },
    });
  };
  return { calls, restore() { globalThis.fetch = original; } };
}
