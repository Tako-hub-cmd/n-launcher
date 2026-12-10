// POST /interactions: signature check, PING, admin check and the /key and /license commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEnv, createCtx, loadModule, testKeyPair } from './harness.mjs';

const ADMIN = '111111111111111111';
const BUYER = '222222222222222222';
const OTHER = '333333333333333333';
const HW = 'b'.repeat(64);
const KEY_RE = /\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/g;
const FORBIDDEN = /You don't have permission to do that\. `\/key` and `\/license` are for admins only\./;

const STRING = 3, INTEGER = 4, BOOLEAN = 5, USER = 6;
const opt = (name, type, value) => ({ name, type, value });

function command(name, sub, options = [], { roles = ['admin-role'], userId = ADMIN, member = true } = {}) {
  const who = member
    ? { member: { user: { id: userId, username: 'someone' }, roles } }
    : { user: { id: userId, username: 'someone' } };
  return {
    type: 2, id: 'int-1', token: 'int-token', application_id: 'app-id', guild_id: '1560633581502599311',
    data: { id: 'cmd-1', name, type: 1, options: [{ type: 1, name: sub, options }] },
    ...who,
  };
}

async function setup(envOverrides = {}) {
  const env = createEnv(envOverrides);
  const ctx = createCtx();
  const worker = (await loadModule('src/index.ts')).default;
  const lic = await loadModule('src/lib/licence.ts');
  const kp = await testKeyPair();
  const nowS = Math.floor(Date.now() / 1000);

  // Sends `payload` signed with the harness key. `bodyOverride` replaces the body after signing.
  const send = async (payload, { timestamp = String(nowS), signature, bodyOverride } = {}) => {
    const body = JSON.stringify(payload);
    const sig = signature ?? await kp.sign(timestamp, body);
    return worker.fetch(new Request('https://w.test/interactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signature-ed25519': sig, 'x-signature-timestamp': timestamp },
      body: bodyOverride ?? body,
    }), env, ctx);
  };
  // Runs a command and returns the parsed interaction response.
  const run = async (...args) => {
    const r = await send(command(...args));
    assert.equal(r.status, 200);
    return r.json();
  };
  const count = async (table) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n;
  const newKey = async (tier) => (await lic.createKeys(env, { tier, count: 1, createdBy: ADMIN, now: nowS }))[0];
  const redeem = async (discordId, tier) => {
    const key = await newKey(tier);
    const r = await lic.redeemKey(env, { discordId, rawKey: key, hwid: HW, now: nowS });
    assert.equal(r.ok, true);
    return key;
  };
  return { env, ctx, send, run, count, newKey, redeem, nowS, lic };
}

function assertEphemeral(j) {
  assert.equal(j.type, 4);
  assert.equal(j.data.flags, 64);
  assert.deepEqual(j.data.allowed_mentions, { parse: [] });
}

// ---- signature ----------------------------------------------------------------------------

test('rejects bad signature -> 401', async () => {
  const t = await setup();
  const r = await t.send({ type: 1 }, { signature: 'ab'.repeat(64) });
  assert.equal(r.status, 401);
  const r2 = await t.send({ type: 1 }, { signature: 'not-hex' });
  assert.equal(r2.status, 401);
});

test('rejects request without signature headers -> 401', async () => {
  const env = createEnv();
  const worker = (await loadModule('src/index.ts')).default;
  const r = await worker.fetch(new Request('https://w.test/interactions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":1}',
  }), env, createCtx());
  assert.equal(r.status, 401);
});

test('rejects body changed after signing -> 401', async () => {
  const t = await setup();
  const r = await t.send({ type: 1 }, { bodyOverride: JSON.stringify({ type: 1 }) + ' ' });
  assert.equal(r.status, 401);
  const r2 = await t.send(command('key', 'create', [opt('tier', STRING, '1d')], { roles: [] }), {
    bodyOverride: JSON.stringify(command('key', 'create', [opt('tier', STRING, '1d')])),
  });
  assert.equal(r2.status, 401);
  assert.equal(await t.count('licence_keys'), 0);
});

test('PING -> { type: 1 }', async () => {
  const t = await setup();
  const r = await t.send({ type: 1 });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { type: 1 });
});

test('missing or empty DISCORD_PUBLIC_KEY -> every request 401', async () => {
  for (const overrides of [{ DISCORD_PUBLIC_KEY: '' }, { DISCORD_PUBLIC_KEY: undefined }]) {
    const t = await setup(overrides);
    const r = await t.send({ type: 1 });
    assert.equal(r.status, 401, JSON.stringify(overrides));
  }
});

test('stale or future timestamp (more than 5 minutes off) -> 401; within 5 minutes ok', async () => {
  const t = await setup();
  // ±400 s, not ±301: nowS is taken before the request, and a second boundary in between would
  // shift the difference by one and make a 301 s case flaky.
  assert.equal((await t.send({ type: 1 }, { timestamp: String(t.nowS - 400) })).status, 401);
  assert.equal((await t.send({ type: 1 }, { timestamp: String(t.nowS + 400) })).status, 401);
  assert.equal((await t.send({ type: 1 }, { timestamp: 'abc' })).status, 401);
  assert.equal((await t.send({ type: 1 }, { timestamp: String(t.nowS - 290) })).status, 200);
});

test('verifyInteraction: valid signature true, anything malformed false without throwing', async () => {
  const { verifyInteraction } = await loadModule('src/lib/interactions.ts');
  const kp = await testKeyPair();
  const sig = await kp.sign('123', 'body');
  assert.equal(await verifyInteraction(kp.publicHex, sig, '123', 'body'), true);
  assert.equal(await verifyInteraction(kp.publicHex, sig, '124', 'body'), false);
  assert.equal(await verifyInteraction(kp.publicHex, sig, '123', 'body!'), false);
  assert.equal(await verifyInteraction('zz', sig, '123', 'body'), false);
  assert.equal(await verifyInteraction(kp.publicHex, sig.slice(2), '123', 'body'), false);
  assert.equal(await verifyInteraction('', '', '', ''), false);
});

// ---- admin check --------------------------------------------------------------------------

test('non-admin gets refusal', async () => {
  const t = await setup();
  const j = await t.run('key', 'create', [opt('tier', STRING, '1m'), opt('count', INTEGER, 3)], { roles: ['team-role'] });
  assertEphemeral(j);
  assert.match(j.data.content, FORBIDDEN);
  assert.equal(await t.count('licence_keys'), 0);
  // Every command, not only create.
  const j2 = await t.run('license', 'unrevoke', [opt('user', USER, BUYER)], { roles: ['team-role'] });
  assert.match(j2.data.content, FORBIDDEN);
  // The old German command names get the same refusal from a non-admin.
  const j3 = await t.run('lizenz', 'entsperren', [opt('nutzer', USER, BUYER)], { roles: ['team-role'] });
  assert.match(j3.data.content, FORBIDDEN);
});

test('command without member (user instead of member) -> 200, ephemeral refusal, no error', async () => {
  const t = await setup();
  const j = await t.run('key', 'create', [opt('tier', STRING, '1d')], { member: false });
  assertEphemeral(j);
  assert.match(j.data.content, FORBIDDEN);
  assert.equal(await t.count('licence_keys'), 0);
  // member without roles field
  const r = await t.send({ ...command('key', 'info', [opt('key', STRING, 'AAAA-AAAA-AAAA')]), member: { user: { id: ADMIN } } });
  assert.equal(r.status, 200);
  assert.match((await r.json()).data.content, FORBIDDEN);
});

// ---- /key create --------------------------------------------------------------------------

test('/key create tier:1m count:3 as admin', async () => {
  const t = await setup();
  const j = await t.run('key', 'create', [opt('tier', STRING, '1m'), opt('count', INTEGER, 3), opt('note', STRING, 'Ticket 42')]);
  assertEphemeral(j);
  const content = j.data.content;
  const block = /```\n([\s\S]*?)\n```/.exec(content);
  assert.ok(block, 'keys in a code block');
  const keys = block[1].split('\n');
  assert.equal(keys.length, 3);
  for (const k of keys) assert.match(k, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.match(content, /3 keys, tier \*\*1 Month\*\*/);
  assert.match(content, /starts when the key is redeemed/);
  const { results } = await t.env.DB.prepare('SELECT * FROM licence_keys').all();
  assert.equal(results.length, 3);
  for (const row of results) {
    assert.equal(row.created_by, ADMIN);
    assert.equal(row.tier, '1m');
    assert.equal(row.note, 'Ticket 42');
  }
  // No plaintext key in D1 or KV.
  const dump = JSON.stringify([results, (await t.env.DB.prepare('SELECT * FROM audit_log').all()).results]);
  for (const k of keys) {
    assert.ok(!dump.includes(k));
    assert.ok(!dump.includes(k.replaceAll('-', '')));
  }
});

test('/key create without count creates one key', async () => {
  const t = await setup();
  const j = await t.run('key', 'create', [opt('tier', STRING, 'lifetime')]);
  assert.equal(j.data.content.match(KEY_RE).length, 1);
  assert.match(j.data.content, /1 key, tier \*\*Lifetime\*\*/);
  assert.equal(await t.count('licence_keys'), 1);
});

test('/key create: count out of 1..10, unknown tier or long note -> refusal without rows', async () => {
  const t = await setup();
  for (const options of [
    [opt('tier', STRING, '1m'), opt('count', INTEGER, 11)],
    [opt('tier', STRING, '1m'), opt('count', INTEGER, 0)],
    [opt('tier', STRING, '1m'), opt('count', INTEGER, 2.5)],
    [opt('tier', STRING, '2y')],
    [],
    [opt('tier', STRING, '1d'), opt('note', STRING, 'x'.repeat(201))],
  ]) {
    const j = await t.run('key', 'create', options);
    assertEphemeral(j);
    assert.equal(j.data.content.match(KEY_RE), null, JSON.stringify(options));
  }
  assert.equal(await t.count('licence_keys'), 0);
});

test('/key create: the old German option names are not accepted', async () => {
  const t = await setup();
  const j = await t.run('key', 'create', [opt('stufe', STRING, '1m')]);
  assert.match(j.data.content, /Unknown tier/);
  const old = await t.run('key', 'erstellen', [opt('stufe', STRING, '1m')]);
  assert.match(old.data.content, /Unknown command/);
  assert.equal(await t.count('licence_keys'), 0);
});

// ---- /key info ----------------------------------------------------------------------------

test('/key info: unredeemed, redeemed with expiry, lifetime, unknown', async () => {
  const t = await setup();
  const fresh = await t.newKey('3d');
  const j1 = await t.run('key', 'info', [opt('key', STRING, fresh.toLowerCase())]);
  assertEphemeral(j1);
  assert.match(j1.data.content, /3 Days/);
  assert.match(j1.data.content, /Redeemed: not yet/);
  assert.match(j1.data.content, new RegExp(`<@${ADMIN}>`));
  assert.ok(!j1.data.content.includes(fresh), 'reply shows only the hint');

  const week = await t.redeem(BUYER, '1w');
  const j2 = await t.run('key', 'info', [opt('key', STRING, week)]);
  assert.match(j2.data.content, /1 Week/);
  assert.match(j2.data.content, new RegExp(`<@${BUYER}>`));
  assert.match(j2.data.content, new RegExp(`<t:${t.nowS + 604800}:f>`));

  const life = await t.redeem(OTHER, 'lifetime');
  const j3 = await t.run('key', 'info', [opt('key', STRING, life)]);
  assert.match(j3.data.content, /Lifetime/);
  assert.match(j3.data.content, new RegExp(`<@${OTHER}>`));
  assert.match(j3.data.content, /Expires: never/);

  const j4 = await t.run('key', 'info', [opt('key', STRING, 'ZZZZ-ZZZZ-ZZZZ')]);
  assert.match(j4.data.content, /not found/);
});

test('/key info by the last 4 characters: one match in full, several -> pick list, none -> not found', async () => {
  const t = await setup();
  const key = await t.redeem(BUYER, '1w');
  await t.env.DB.prepare("INSERT INTO users (discord_id, username) VALUES (?, 'Buyer Name')").bind(BUYER).run();
  await t.env.DB.prepare("INSERT INTO audit_log (discord_id, action, created_at) VALUES (?, 'login', ?)").bind(BUYER, t.nowS - 60).run();

  const one = await t.run('key', 'info', [opt('key', STRING, `…${key.slice(-4).toLowerCase()}`)]);
  assertEphemeral(one);
  assert.match(one.data.content, new RegExp(`Key …${key.slice(-4)}`));
  assert.match(one.data.content, new RegExp(`Redeemed: by <@${BUYER}>`));
  assert.match(one.data.content, /Device bound: yes/);
  assert.match(one.data.content, /Discord name: Buyer Name/);
  assert.match(one.data.content, new RegExp(`Last launcher login: <t:${t.nowS - 60}:f>`));
  assert.ok(!one.data.content.includes(key), 'never the full key');

  // A second key with the same hint, written directly: the hint alone no longer decides.
  await t.env.DB.prepare(
    "INSERT INTO licence_keys (key_hash, key_hint, tier, created_by, created_at) VALUES ('x', ?, '1d', ?, ?)",
  ).bind(key.slice(-4), ADMIN, t.nowS).run();
  const two = await t.run('key', 'info', [opt('key', STRING, key.slice(-4))]);
  assert.match(two.data.content, new RegExp(`2 keys end in …${key.slice(-4)}`));
  assert.match(two.data.content, /1 Day, created .*unused/);

  const none = await t.run('key', 'info', [opt('key', STRING, '2222')]);
  assert.match(none.data.content, /No key ends in …2222/);
  const bad = await t.run('key', 'info', [opt('key', STRING, 'ab')]);
  assert.match(bad.data.content, /not a valid key/);
});

test('/key list: active by default, filters by status, user and tier, never shows a full key', async () => {
  const t = await setup();
  const unused = await t.newKey('1d');
  const active = await t.redeem(BUYER, '1m');
  const revoked = await t.redeem(OTHER, '1w');
  await t.lic.revokeKey(t.env, { rawKey: revoked, by: ADMIN, now: t.nowS });

  const def = await t.run('key', 'list', []);
  assertEphemeral(def);
  assert.match(def.data.content, /\*\*1 active key\*\*/);
  assert.match(def.data.content, new RegExp(`…${active.slice(-4)}\` · 1 Month · \\*\\*active\\*\\* · <@${BUYER}> · ends <t:${t.nowS + 2592000}:R> · device bound`));
  for (const k of [unused, active, revoked]) assert.ok(!def.data.content.includes(k));

  const all = await t.run('key', 'list', [opt('status', STRING, 'all')]);
  assert.match(all.data.content, /\*\*3 keys\*\*/);
  assert.match(all.data.content, new RegExp(`…${unused.slice(-4)}\` · 1 Day · \\*\\*unused\\*\\* · created`));
  assert.match(all.data.content, new RegExp(`…${revoked.slice(-4)}\` · 1 Week · \\*\\*revoked\\*\\*`));

  const rev = await t.run('key', 'list', [opt('status', STRING, 'revoked')]);
  assert.match(rev.data.content, /\*\*1 revoked key\*\*/);
  const mine = await t.run('key', 'list', [opt('status', STRING, 'all'), opt('user', USER, BUYER)]);
  assert.match(mine.data.content, new RegExp(`\\*\\*1 key of <@${BUYER}>\\*\\*`));
  const tier = await t.run('key', 'list', [opt('status', STRING, 'unused'), opt('tier', STRING, '1m')]);
  assert.match(tier.data.content, /No unused keys \(1 Month\)\./);
  const exp = await t.run('key', 'list', [opt('status', STRING, 'expired')]);
  assert.match(exp.data.content, /No expired keys\./);

  const badStatus = await t.run('key', 'list', [opt('status', STRING, 'gone')]);
  assert.match(badStatus.data.content, /Unknown status/);
});

test('/key list caps the reply at 15 rows and says how many there are', async () => {
  const t = await setup();
  await t.lic.createKeys(t.env, { tier: '1d', count: 10, createdBy: ADMIN, now: t.nowS });
  await t.lic.createKeys(t.env, { tier: '3d', count: 10, createdBy: ADMIN, now: t.nowS });
  const j = await t.run('key', 'list', [opt('status', STRING, 'unused')]);
  assert.match(j.data.content, /\*\*20 unused keys\*\*, newest 15 shown/);
  assert.equal(j.data.content.split('\n').filter(l => l.startsWith('`…')).length, 15);
  assert.ok(j.data.content.length < 2000);
});

test('/license revoke locks the account; validate then answers revoked; already revoked and no licence', async () => {
  const t = await setup();
  await t.redeem(BUYER, '1m');
  const j = await t.run('license', 'revoke', [opt('user', USER, BUYER), opt('reason', STRING, 'Abuse')]);
  assertEphemeral(j);
  assert.match(j.data.content, new RegExp(`License of <@${BUYER}> revoked`));
  assert.match(j.data.content, /`\/license unrevoke`/);
  const state = await t.lic.licenceState(t.env, { discordId: BUYER, hwid: HW, now: t.nowS });
  assert.equal(state.status, 'revoked');

  const again = await t.run('license', 'revoke', [opt('user', USER, BUYER)]);
  assert.match(again.data.content, /already revoked/);
  const none = await t.run('license', 'revoke', [opt('user', USER, OTHER)]);
  assert.match(none.data.content, /has no license/);

  const rows = (await t.env.DB.prepare("SELECT discord_id, meta FROM audit_log WHERE action = 'admin_licence_revoke'").all()).results;
  assert.equal(rows.length, 1, 'only the call that changed state is audited');
  assert.equal(rows[0].discord_id, ADMIN);
  assert.deepEqual(JSON.parse(rows[0].meta), { discord_id: BUYER, reason: 'Abuse' });
});

test('KEY_PEPPER: new keys are stored as HMAC, older SHA-256 keys still redeem, revoke and show', async () => {
  const t = await setup();
  const { sha256hex } = await loadModule('src/lib/crypto.ts');
  // A key created before the pepper existed: stored as plain SHA-256.
  const legacy = 'LGCY-2345-WXYZ';
  await t.env.DB.prepare(`INSERT INTO licence_keys (key_hash, key_hint, tier, created_by, created_at)
                          VALUES (?, 'WXYZ', '1w', 'admin', ?)`).bind(await sha256hex(legacy), t.nowS).run();
  t.env.KEY_PEPPER = 'p'.repeat(32);
  const peppered = await t.newKey('1d');

  const hashOf = async (k) => (await t.env.DB.prepare('SELECT key_hash FROM licence_keys WHERE key_hint = ?')
    .bind(k.slice(-4)).first()).key_hash;
  assert.equal(await hashOf(legacy), await sha256hex(legacy));
  assert.notEqual(await hashOf(peppered), await sha256hex(peppered), 'a dump cannot be checked with plain SHA-256');

  const info = await t.run('key', 'info', [opt('key', STRING, peppered)]);
  assert.match(info.data.content, /1 Day/);
  const r1 = await t.lic.redeemKey(t.env, { discordId: BUYER, rawKey: legacy, hwid: HW, now: t.nowS });
  assert.equal(r1.ok, true);
  const r2 = await t.lic.redeemKey(t.env, { discordId: BUYER, rawKey: peppered, hwid: HW, now: t.nowS });
  assert.equal(r2.ok, true);
  assert.equal(await t.count('licence_keys'), 2);
  const consumed = (await t.env.DB.prepare('SELECT COUNT(*) AS n FROM licence_keys WHERE redeemed_by = ?').bind(BUYER).first()).n;
  assert.equal(consumed, 2);

  // Another pepper finds neither: the secret is part of the key's identity.
  t.env.KEY_PEPPER = 'q'.repeat(32);
  assert.equal(await t.lic.keyInfo(t.env, peppered, t.nowS), null);
});

test('/key create without KEY_PEPPER refuses and says why; nothing is stored', async () => {
  const t = await setup();
  delete t.env.KEY_PEPPER;
  const before = await t.count('licence_keys');
  const j = await t.run('key', 'create', [opt('tier', STRING, '1d')]);
  assertEphemeral(j);
  assert.match(j.data.content, /KEY_PEPPER/);
  assert.equal(await t.count('licence_keys'), before);
});

// ---- /key revoke, /license unrevoke -------------------------------------------------------

test('/key revoke on a redeemed key revokes the licence of <@id>; /license unrevoke lifts it', async () => {
  const t = await setup();
  const key = await t.redeem(BUYER, '1m');
  const j = await t.run('key', 'revoke', [opt('key', STRING, key), opt('reason', STRING, 'Chargeback')]);
  assertEphemeral(j);
  assert.match(j.data.content, new RegExp(`license of <@${BUYER}> is now revoked`));
  assert.match(j.data.content, /`\/license unrevoke`/);
  const revoked = await t.env.DB.prepare('SELECT revoked_at FROM licences WHERE discord_id = ?').bind(BUYER).first('revoked_at');
  assert.notEqual(revoked, null);

  const info = await t.run('license', 'info', [opt('user', USER, BUYER)]);
  assert.match(info.data.content, /Status: revoked/);

  const u = await t.run('license', 'unrevoke', [opt('user', USER, BUYER)]);
  assertEphemeral(u);
  assert.match(u.data.content, /unrevoked/);
  const after = await t.env.DB.prepare('SELECT revoked_at FROM licences WHERE discord_id = ?').bind(BUYER).first('revoked_at');
  assert.equal(after, null);

  const again = await t.run('license', 'unrevoke', [opt('user', USER, BUYER)]);
  assert.match(again.data.content, /is not revoked/);
  const none = await t.run('license', 'unrevoke', [opt('user', USER, OTHER)]);
  assert.match(none.data.content, /has no license/);

  // Audit: acting admin and affected user, never the key.
  const { results } = await t.env.DB.prepare('SELECT discord_id, action, meta FROM audit_log').all();
  const text = JSON.stringify(results);
  assert.ok(!text.includes(key) && !text.includes(key.replaceAll('-', '')));
  const revokeRow = results.find(r => r.action === 'admin_key_revoke');
  assert.equal(revokeRow.discord_id, ADMIN);
  assert.equal(JSON.parse(revokeRow.meta).discord_id, BUYER);
  assert.equal(JSON.parse(revokeRow.meta).key_hint, key.slice(-4));
  assert.equal(JSON.parse(revokeRow.meta).reason, 'Chargeback');
  const unrevokeRows = results.filter(r => r.action === 'admin_licence_unrevoke');
  assert.equal(unrevokeRows.length, 1, 'only the call that changed state is audited');
  assert.equal(unrevokeRows[0].discord_id, ADMIN);
  assert.equal(JSON.parse(unrevokeRows[0].meta).discord_id, BUYER);
});

test('/key revoke on an unredeemed key makes it unusable; unknown key -> not found', async () => {
  const t = await setup();
  const key = await t.newKey('1d');
  const j = await t.run('key', 'revoke', [opt('key', STRING, key)]);
  assert.match(j.data.content, /Key …[A-Z0-9]{4} revoked\. It can no longer be redeemed\./);
  const r = await t.lic.redeemKey(t.env, { discordId: BUYER, rawKey: key, hwid: HW, now: t.nowS });
  assert.equal(r.ok, false);
  const row = (await t.env.DB.prepare("SELECT discord_id, meta FROM audit_log WHERE action = 'admin_key_revoke'").first());
  assert.equal(row.discord_id, ADMIN);
  assert.equal(JSON.parse(row.meta).discord_id, null);

  const u = await t.run('key', 'revoke', [opt('key', STRING, 'ZZZZ-ZZZZ-ZZZZ')]);
  assert.match(u.data.content, /not found/);
});

// ---- /license reset-device ----------------------------------------------------------------

test('/license reset-device: third change in 30 days -> E_HWID_QUOTA text and force:True hint', async () => {
  const t = await setup();
  await t.redeem(BUYER, '1m');
  for (let i = 0; i < 2; i++) {
    const j = await t.run('license', 'reset-device', [opt('user', USER, BUYER)]);
    assertEphemeral(j);
    assert.match(j.data.content, /Device binding removed/, `reset ${i}`);
  }
  const q = await t.run('license', 'reset-device', [opt('user', USER, BUYER)]);
  assertEphemeral(q);
  assert.match(q.data.content, /`E_HWID_QUOTA`: Device change limit reached\./);
  assert.match(q.data.content, /force:True/);
  assert.equal(await t.count('hwid_resets'), 2);

  const f = await t.run('license', 'reset-device', [opt('user', USER, BUYER), opt('force', BOOLEAN, true)]);
  assert.match(f.data.content, /Device binding removed.*\(forced\)/);
  assert.equal(await t.count('hwid_resets'), 3);
  const resetRows = (await t.env.DB.prepare("SELECT discord_id, meta FROM audit_log WHERE action = 'licence_device_reset'").all()).results;
  assert.equal(resetRows.length, 3);
  for (const r of resetRows) {
    assert.equal(r.discord_id, ADMIN);
    assert.equal(JSON.parse(r.meta).discord_id, BUYER);
  }

  const n = await t.run('license', 'reset-device', [opt('user', USER, OTHER)]);
  assert.match(n.data.content, /has no license/);
});

// ---- /license info ------------------------------------------------------------------------

test('/license info: no license -> has no license; with license: tier, expiry, device, changes', async () => {
  const t = await setup();
  const j = await t.run('license', 'info', [opt('user', USER, OTHER)]);
  assertEphemeral(j);
  assert.match(j.data.content, /has no license/);

  await t.redeem(BUYER, '1w');
  const k = await t.run('license', 'info', [opt('user', USER, BUYER)]);
  assert.match(k.data.content, /1 Week/);
  assert.match(k.data.content, new RegExp(`<t:${t.nowS + 604800}:f>`));
  assert.match(k.data.content, /Status: active/);
  assert.match(k.data.content, /Device bound: yes/);
  assert.match(k.data.content, /Device changes.*: 0/);

  assert.match(k.data.content, /Last launcher login: never/);
  assert.match(k.data.content, /Signed in right now: no/);
  assert.match(k.data.content, /Keys redeemed: `…[A-Z0-9]{4}` 1 Week/);

  await t.redeem(OTHER, 'lifetime');
  const l = await t.run('license', 'info', [opt('user', USER, OTHER)]);
  assert.match(l.data.content, /Expires: never/);
});

test('/license with a malformed user option -> refusal, no state change', async () => {
  const t = await setup();
  const j = await t.run('license', 'unrevoke', [opt('user', USER, '<@&admin-role>')]);
  assertEphemeral(j);
  assert.match(j.data.content, /valid user/);
  const j2 = await t.run('license', 'info', []);
  assert.match(j2.data.content, /valid user/);
});

test('admin state changes are audited with the admin id, key creation included', async () => {
  const t = await setup();
  const j = await t.run('key', 'create', [opt('tier', STRING, '1d'), opt('count', INTEGER, 2)]);
  const keys = j.data.content.match(KEY_RE);
  const row = await t.env.DB.prepare("SELECT discord_id, meta FROM audit_log WHERE action = 'licence_keys_create'").first();
  assert.equal(row.discord_id, ADMIN);
  assert.deepEqual(JSON.parse(row.meta).key_hints.sort(), keys.map(k => k.slice(-4)).sort());
});

// ---- other interaction types ---------------------------------------------------------------

test('button (type 3) with an unknown custom_id -> ephemeral Unknown action', async () => {
  const t = await setup();
  const r = await t.send({ type: 3, data: { custom_id: 'x' }, member: { user: { id: ADMIN }, roles: [] } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assertEphemeral(j);
  assert.match(j.data.content, /Unknown action/);
});

test('unknown command or subcommand -> ephemeral answer', async () => {
  const t = await setup();
  const j = await t.run('key', 'delete', []);
  assertEphemeral(j);
  assert.match(j.data.content, /Unknown command/);
  const j2 = await t.run('foo', 'bar', []);
  assert.match(j2.data.content, /Unknown command/);
});

test('malformed JSON with a valid signature -> 400', async () => {
  const t = await setup();
  const kp = await testKeyPair();
  const body = '{not json';
  const ts = String(t.nowS);
  const r = await t.send(null, { bodyOverride: body, signature: await kp.sign(ts, body), timestamp: ts });
  assert.equal(r.status, 400);
});

test('ephemeral(content) shape', async () => {
  const { ephemeral } = await loadModule('src/lib/interactions.ts');
  const r = ephemeral('Hello');
  assert.deepEqual(await r.json(), { type: 4, data: { content: 'Hello', flags: 64, allowed_mentions: { parse: [] } } });
});

// ---- commands.json ------------------------------------------------------------------------

test('commands.json: key and license, admin-only defaults, tier choices match TIERS', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const commands = JSON.parse(readFileSync(join(here, '..', 'commands.json'), 'utf8'));
  const { TIERS } = await loadModule('src/lib/licence.ts');
  assert.deepEqual(commands.map(c => c.name), ['key', 'license']);
  for (const c of commands) {
    assert.equal(c.default_member_permissions, '0');
    assert.deepEqual(c.contexts, [0]);
    assert.equal(c.type ?? 1, 1);
    assert.ok(c.description && c.description.length <= 100);
    for (const s of c.options) {
      assert.equal(s.type, 1);
      assert.match(s.name, /^[a-z-]{1,32}$/);
      assert.ok(s.description && s.description.length <= 100);
      for (const o of s.options ?? []) {
        assert.match(o.name, /^[a-z-]{1,32}$/);
        assert.ok(o.description && o.description.length <= 100, o.name);
      }
    }
  }
  const sub = (cmd, name) => commands.find(c => c.name === cmd).options.find(s => s.name === name);
  const shape = (cmd, name) => sub(cmd, name).options.map(o => [o.name, o.type, !!o.required]);
  assert.deepEqual(commands.find(c => c.name === 'key').options.map(s => s.name), ['create', 'list', 'info', 'revoke']);
  assert.deepEqual(commands.find(c => c.name === 'license').options.map(s => s.name), ['info', 'revoke', 'reset-device', 'unrevoke']);
  assert.deepEqual(shape('key', 'create'), [['tier', STRING, true], ['count', INTEGER, false], ['note', STRING, false]]);
  assert.deepEqual(shape('key', 'list'), [['status', STRING, false], ['user', USER, false], ['tier', STRING, false]]);
  assert.deepEqual(sub('key', 'list').options[0].choices.map(c => c.value), ['active', 'unused', 'expired', 'revoked', 'all']);
  assert.deepEqual(sub('key', 'list').options[2].choices, Object.entries(TIERS).map(([value, t]) => ({ name: t.label, value })));
  assert.deepEqual(shape('key', 'info'), [['key', STRING, true]]);
  assert.deepEqual(shape('key', 'revoke'), [['key', STRING, true], ['reason', STRING, false]]);
  assert.deepEqual(shape('license', 'info'), [['user', USER, true]]);
  assert.deepEqual(shape('license', 'revoke'), [['user', USER, true], ['reason', STRING, false]]);
  assert.deepEqual(shape('license', 'reset-device'), [['user', USER, true], ['force', BOOLEAN, false]]);
  assert.deepEqual(shape('license', 'unrevoke'), [['user', USER, true]]);
  const create = sub('key', 'create').options;
  assert.deepEqual(create[0].choices, Object.entries(TIERS).map(([value, t]) => ({ name: t.label, value })));
  assert.deepEqual(create[0].choices.map(c => c.name), ['1 Day', '3 Days', '1 Week', '1 Month', 'Lifetime']);
  assert.deepEqual(create[0].choices.map(c => c.value), ['1d', '3d', '1w', '1m', 'lifetime']);
  assert.equal(create[1].min_value, 1);
  assert.equal(create[1].max_value, 10);
  assert.equal(create[2].max_length, 200);
});
