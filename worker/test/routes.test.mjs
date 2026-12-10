// Launcher endpoints: POST /licence/redeem and licence status in GET /session/validate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createEnv, createCtx, loadModule, stubDiscord } from './harness.mjs';

const HW = 'a'.repeat(64);
const TOKEN = 'tok-' + 'x'.repeat(60);

async function setup({ member = true } = {}) {
  const env = createEnv();
  const { createKeys } = await loadModule('src/lib/licence.ts');
  const worker = (await loadModule('src/index.ts')).default;
  const nowS = Math.floor(Date.now() / 1000);
  await env.DB.prepare('INSERT INTO users (discord_id, username, avatar) VALUES (?, ?, NULL)').bind('u1', 'user').run();
  await env.DB.prepare(`
    INSERT INTO sessions (token_hash, discord_id, discord_access_token, discord_refresh_token,
                          discord_token_expires_at, expires_at, hwid, created_at)
    VALUES (?, 'u1', 'acc', 'ref', ?, ?, NULL, ?)
  `).bind(createHash('sha256').update(TOKEN).digest('hex'), nowS + 3600, nowS + 900, nowS - 100).run();
  const discord = stubDiscord(async () => member
    ? { status: 200, json: { roles: [], user: { id: 'u1' } } }
    : { status: 404, json: { message: 'Unknown Member' } });
  const ctx = createCtx();
  const call = (method, path, { token = TOKEN, hwid = HW, body } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (hwid) headers['x-hwid'] = hwid;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return worker.fetch(new Request(`https://w.test${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }), env, ctx);
  };
  const redeem = (key, opts = {}) => call('POST', '/licence/redeem', { body: { key }, ...opts });
  const newKey = async tier => (await createKeys(env, { tier, count: 1, createdBy: 'admin', now: nowS }))[0];
  return { env, discord, call, redeem, newKey, nowS };
}

const BAD = ['AAAA-AAAA-AAAA', 'BBBB-BBBB-BBBB', 'CCCC-CCCC-CCCC', 'DDDD-DDDD-DDDD', 'EEEE-EEEE-EEEE'];

test('redeem without session -> 401 E_TOKEN_EXPIRED; without X-HWID -> E_HWID_MISMATCH', async () => {
  const t = await setup();
  try {
    const r1 = await t.redeem('AAAA-AAAA-AAAA', { token: 'nope' });
    assert.equal(r1.status, 401);
    assert.equal((await r1.json()).error.code, 'E_TOKEN_EXPIRED');
    const r2 = await t.redeem('AAAA-AAAA-AAAA', { hwid: null });
    assert.equal((await r2.json()).error.code, 'E_HWID_MISMATCH');
  } finally { t.discord.restore(); }
});

test('redeem ok -> 200 { ok, tier, expiresAt }', async () => {
  const t = await setup();
  try {
    const key = await t.newKey('1w');
    const r = await t.redeem(key.toLowerCase());
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.tier, '1w');
    assert.ok(Math.abs(j.expiresAt - (t.nowS + 604800)) < 10);
  } finally { t.discord.restore(); }
});

test('redeem rate limit: 5 failures then E_RATE_LIMIT, also for a valid key; recovers after 601 s; successes do not count', async () => {
  const t = await setup();
  try {
    // Successful attempts do not count.
    for (let i = 0; i < 6; i++) {
      const r = await t.redeem(await t.newKey('1d'));
      assert.equal(r.status, 200, `success ${i}`);
    }
    for (const k of BAD) {
      const r = await t.redeem(k);
      assert.equal((await r.json()).error.code, 'E_LICENCE_INVALID');
    }
    const valid = await t.newKey('1d');
    const blocked = await t.redeem(valid);
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error.code, 'E_RATE_LIMIT');
    t.env.KV.__advance(601);
    const again = await t.redeem(valid);
    assert.equal(again.status, 200);
  } finally { t.discord.restore(); }
});

test('redeem retry with the same key and device -> 200 again, never counted as a failure', async () => {
  const t = await setup();
  try {
    const key = await t.newKey('1w');
    const first = await (await t.redeem(key)).json();
    assert.equal(first.ok, true);
    for (let i = 0; i < 6; i++) {
      const r = await t.redeem(key);
      assert.equal(r.status, 200, `retry ${i}`);
      assert.deepEqual(await r.json(), first);
    }
    for (let i = 0; i < 5; i++) assert.equal(await t.env.KV.get(`rl:redeem:u1:${i}`), null);
    const { n } = await t.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'licence_redeem_failed'").first();
    assert.equal(n, 0);

    // The session is bound to the first device: another one is refused before the key is looked
    // at (a copied session token is useless elsewhere), and audited.
    const other = await t.redeem(key, { hwid: 'b'.repeat(64) });
    assert.equal((await other.json()).error.code, 'E_HWID_MISMATCH');
    const { m } = await t.env.DB.prepare(
      "SELECT COUNT(*) AS m FROM audit_log WHERE action = 'redeem_hwid_mismatch'").first();
    assert.equal(m, 1);
  } finally { t.discord.restore(); }
});

test('audit never contains the key; failed attempt is audited with key_hint', async () => {
  const t = await setup();
  try {
    const key = await t.newKey('1d');
    await t.redeem(key);
    await t.redeem('ZZZZ-YYYY-XXXX');
    await t.redeem('garbage input 9876');
    const { results } = await t.env.DB.prepare('SELECT action, meta FROM audit_log').all();
    const text = JSON.stringify(results);
    assert.ok(!text.includes(key));
    assert.ok(!text.includes(key.replaceAll('-', '')));
    assert.ok(!text.includes('ZZZZ-YYYY-XXXX'));
    assert.ok(!text.includes('garbage input 9876'));
    const failed = results.filter(r => r.action === 'licence_redeem_failed').map(r => JSON.parse(r.meta));
    assert.equal(failed.length, 2);
    assert.deepEqual(failed[0], { code: 'E_LICENCE_INVALID', key_hint: 'XXXX' });
    assert.equal(failed[1].key_hint, '9876');
    assert.ok(results.some(r => r.action === 'licence_redeem'));
  } finally { t.discord.restore(); }
});

test('validate reports licence; non-member stays E_GUILD_MISSING', async () => {
  const t = await setup();
  try {
    const v1 = await (await t.call('GET', '/session/validate')).json();
    assert.equal(v1.ok, true);
    assert.equal(v1.licenceStatus, 'none');
    assert.equal(v1.licence, null);
    assert.equal(v1.tier, 'none');
    await t.redeem(await t.newKey('1m'));
    const v2 = await (await t.call('GET', '/session/validate')).json();
    assert.equal(v2.licenceStatus, 'active');
    assert.equal(v2.tier, '1m');
    assert.equal(v2.licence.tier, '1m');
    assert.ok(Math.abs(v2.licence.expiresAt - (t.nowS + 2592000)) < 10);
  } finally { t.discord.restore(); }

  const n = await setup({ member: false });
  try {
    const r = await n.call('GET', '/session/validate');
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error.code, 'E_GUILD_MISSING');
  } finally { n.discord.restore(); }
});

test('redeem rate limit is a true 600 s window: slowly spaced failures never lock out', async () => {
  const t = await setup();
  try {
    let at = 0;
    for (const target of [0, 300, 599, 601, 900, 1200]) {
      t.env.KV.__advance(target - at); at = target;
      const j = await (await t.redeem('AAAA-AAAA-AAAA')).json();
      assert.equal(j.error.code, 'E_LICENCE_INVALID', `t=${target}`);
    }
  } finally { t.discord.restore(); }
});

test('blocked account hammered: exactly one E_RATE_LIMIT audit row per window', async () => {
  const t = await setup();
  try {
    for (const k of BAD) await t.redeem(k);
    for (let i = 0; i < 12; i++) {
      assert.equal((await (await t.redeem('FFFF-FFFF-FFFF')).json()).error.code, 'E_RATE_LIMIT');
    }
    const count = async () => (await t.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'licence_redeem_failed' AND meta LIKE '%E_RATE_LIMIT%'").first()).n;
    assert.equal(await count(), 1);
    t.env.KV.__advance(601);
    for (const k of BAD) await t.redeem(k);
    await t.redeem('FFFF-FFFF-FFFF');
    await t.redeem('FFFF-FFFF-FFFF');
    assert.equal(await count(), 2);
  } finally { t.discord.restore(); }
});
