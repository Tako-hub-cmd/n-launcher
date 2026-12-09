// POST /interactions: signature check, PING, admin check and the /key and /lizenz commands.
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
  const r2 = await t.send(command('key', 'erstellen', [opt('stufe', STRING, '1d')], { roles: [] }), {
    bodyOverride: JSON.stringify(command('key', 'erstellen', [opt('stufe', STRING, '1d')])),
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
  const j = await t.run('key', 'erstellen', [opt('stufe', STRING, '1m'), opt('anzahl', INTEGER, 3)], { roles: ['team-role'] });
  assertEphemeral(j);
  assert.match(j.data.content, /Keine Berechtigung/);
  assert.equal(await t.count('licence_keys'), 0);
  // Every command, not only erstellen.
  const j2 = await t.run('lizenz', 'entsperren', [opt('nutzer', USER, BUYER)], { roles: ['team-role'] });
  assert.match(j2.data.content, /Keine Berechtigung/);
});

test('command without member (user instead of member) -> 200, ephemeral refusal, no error', async () => {
  const t = await setup();
  const j = await t.run('key', 'erstellen', [opt('stufe', STRING, '1d')], { member: false });
  assertEphemeral(j);
  assert.match(j.data.content, /Keine Berechtigung/);
  assert.equal(await t.count('licence_keys'), 0);
  // member without roles field
  const r = await t.send({ ...command('key', 'info', [opt('schluessel', STRING, 'AAAA-AAAA-AAAA')]), member: { user: { id: ADMIN } } });
  assert.equal(r.status, 200);
  assert.match((await r.json()).data.content, /Keine Berechtigung/);
});

// ---- /key erstellen -----------------------------------------------------------------------

test('/key erstellen stufe:1m anzahl:3 as admin', async () => {
  const t = await setup();
  const j = await t.run('key', 'erstellen', [opt('stufe', STRING, '1m'), opt('anzahl', INTEGER, 3), opt('notiz', STRING, 'Ticket 42')]);
  assertEphemeral(j);
  const content = j.data.content;
  const block = /```\n([\s\S]*?)\n```/.exec(content);
  assert.ok(block, 'keys in a code block');
  const keys = block[1].split('\n');
  assert.equal(keys.length, 3);
  for (const k of keys) assert.match(k, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.match(content, /1 Monat/);
  assert.match(content, /beim Einlösen/);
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

test('/key erstellen without anzahl creates one key', async () => {
  const t = await setup();
  const j = await t.run('key', 'erstellen', [opt('stufe', STRING, 'lifetime')]);
  assert.equal(j.data.content.match(KEY_RE).length, 1);
  assert.match(j.data.content, /Lifetime/);
  assert.equal(await t.count('licence_keys'), 1);
});

test('/key erstellen: anzahl out of 1..10, unknown stufe or long notiz -> refusal without rows', async () => {
  const t = await setup();
  for (const options of [
    [opt('stufe', STRING, '1m'), opt('anzahl', INTEGER, 11)],
    [opt('stufe', STRING, '1m'), opt('anzahl', INTEGER, 0)],
    [opt('stufe', STRING, '1m'), opt('anzahl', INTEGER, 2.5)],
    [opt('stufe', STRING, '2y')],
    [],
    [opt('stufe', STRING, '1d'), opt('notiz', STRING, 'x'.repeat(201))],
  ]) {
    const j = await t.run('key', 'erstellen', options);
    assertEphemeral(j);
    assert.equal(j.data.content.match(KEY_RE), null, JSON.stringify(options));
  }
  assert.equal(await t.count('licence_keys'), 0);
});

// ---- /key info ----------------------------------------------------------------------------

test('/key info: unredeemed, redeemed with expiry, lifetime, unknown', async () => {
  const t = await setup();
  const fresh = await t.newKey('3d');
  const j1 = await t.run('key', 'info', [opt('schluessel', STRING, fresh.toLowerCase())]);
  assertEphemeral(j1);
  assert.match(j1.data.content, /3 Tage/);
  assert.match(j1.data.content, /noch nicht eingelöst/);
  assert.match(j1.data.content, new RegExp(`<@${ADMIN}>`));
  assert.ok(!j1.data.content.includes(fresh), 'reply shows only the hint');

  const week = await t.redeem(BUYER, '1w');
  const j2 = await t.run('key', 'info', [opt('schluessel', STRING, week)]);
  assert.match(j2.data.content, /1 Woche/);
  assert.match(j2.data.content, new RegExp(`<@${BUYER}>`));
  assert.match(j2.data.content, new RegExp(`<t:${t.nowS + 604800}:f>`));

  const life = await t.redeem(OTHER, 'lifetime');
  const j3 = await t.run('key', 'info', [opt('schluessel', STRING, life)]);
  assert.match(j3.data.content, /Lifetime/);
  assert.match(j3.data.content, new RegExp(`<@${OTHER}>`));
  assert.match(j3.data.content, /unbegrenzt/);

  const j4 = await t.run('key', 'info', [opt('schluessel', STRING, 'ZZZZ-ZZZZ-ZZZZ')]);
  assert.match(j4.data.content, /nicht gefunden/);
});

// ---- /key sperren, /lizenz entsperren -----------------------------------------------------

test('/key sperren on a redeemed key revokes the licence of <@id>; /lizenz entsperren lifts it', async () => {
  const t = await setup();
  const key = await t.redeem(BUYER, '1m');
  const j = await t.run('key', 'sperren', [opt('schluessel', STRING, key), opt('grund', STRING, 'Rückbuchung')]);
  assertEphemeral(j);
  assert.match(j.data.content, new RegExp(`Lizenz von <@${BUYER}>`));
  assert.match(j.data.content, /gesperrt/);
  const revoked = await t.env.DB.prepare('SELECT revoked_at FROM licences WHERE discord_id = ?').bind(BUYER).first('revoked_at');
  assert.notEqual(revoked, null);

  const info = await t.run('lizenz', 'info', [opt('nutzer', USER, BUYER)]);
  assert.match(info.data.content, /gesperrt/);

  const u = await t.run('lizenz', 'entsperren', [opt('nutzer', USER, BUYER)]);
  assertEphemeral(u);
  assert.match(u.data.content, /aufgehoben/);
  const after = await t.env.DB.prepare('SELECT revoked_at FROM licences WHERE discord_id = ?').bind(BUYER).first('revoked_at');
  assert.equal(after, null);

  const again = await t.run('lizenz', 'entsperren', [opt('nutzer', USER, BUYER)]);
  assert.match(again.data.content, /nicht gesperrt/);
  const none = await t.run('lizenz', 'entsperren', [opt('nutzer', USER, OTHER)]);
  assert.match(none.data.content, /keine Lizenz/);

  // Audit: acting admin and affected user, never the key.
  const { results } = await t.env.DB.prepare('SELECT discord_id, action, meta FROM audit_log').all();
  const text = JSON.stringify(results);
  assert.ok(!text.includes(key) && !text.includes(key.replaceAll('-', '')));
  const revokeRow = results.find(r => r.action === 'admin_key_revoke');
  assert.equal(revokeRow.discord_id, ADMIN);
  assert.equal(JSON.parse(revokeRow.meta).discord_id, BUYER);
  assert.equal(JSON.parse(revokeRow.meta).key_hint, key.slice(-4));
  const unrevokeRows = results.filter(r => r.action === 'admin_licence_unrevoke');
  assert.equal(unrevokeRows.length, 1, 'only the call that changed state is audited');
  assert.equal(unrevokeRows[0].discord_id, ADMIN);
  assert.equal(JSON.parse(unrevokeRows[0].meta).discord_id, BUYER);
});

test('/key sperren on an unredeemed key makes it unusable; unknown key -> nicht gefunden', async () => {
  const t = await setup();
  const key = await t.newKey('1d');
  const j = await t.run('key', 'sperren', [opt('schluessel', STRING, key)]);
  assert.match(j.data.content, /Schlüssel …[A-Z0-9]{4} gesperrt/);
  const r = await t.lic.redeemKey(t.env, { discordId: BUYER, rawKey: key, hwid: HW, now: t.nowS });
  assert.equal(r.ok, false);
  const row = (await t.env.DB.prepare("SELECT discord_id, meta FROM audit_log WHERE action = 'admin_key_revoke'").first());
  assert.equal(row.discord_id, ADMIN);
  assert.equal(JSON.parse(row.meta).discord_id, null);

  const u = await t.run('key', 'sperren', [opt('schluessel', STRING, 'ZZZZ-ZZZZ-ZZZZ')]);
  assert.match(u.data.content, /nicht gefunden/);
});

// ---- /lizenz geraet-zuruecksetzen ---------------------------------------------------------

test('/lizenz geraet-zuruecksetzen: third change in 30 days -> E_HWID_QUOTA text and erzwingen:ja hint', async () => {
  const t = await setup();
  await t.redeem(BUYER, '1m');
  for (let i = 0; i < 2; i++) {
    const j = await t.run('lizenz', 'geraet-zuruecksetzen', [opt('nutzer', USER, BUYER)]);
    assertEphemeral(j);
    assert.match(j.data.content, /gelöst/, `reset ${i}`);
  }
  const q = await t.run('lizenz', 'geraet-zuruecksetzen', [opt('nutzer', USER, BUYER)]);
  assertEphemeral(q);
  assert.match(q.data.content, /Gerätewechsel-Kontingent aufgebraucht\./);
  assert.match(q.data.content, /erzwingen:ja/);
  assert.equal(await t.count('hwid_resets'), 2);

  const f = await t.run('lizenz', 'geraet-zuruecksetzen', [opt('nutzer', USER, BUYER), opt('erzwingen', BOOLEAN, true)]);
  assert.match(f.data.content, /gelöst/);
  assert.equal(await t.count('hwid_resets'), 3);
  const resetRows = (await t.env.DB.prepare("SELECT discord_id, meta FROM audit_log WHERE action = 'licence_device_reset'").all()).results;
  assert.equal(resetRows.length, 3);
  for (const r of resetRows) {
    assert.equal(r.discord_id, ADMIN);
    assert.equal(JSON.parse(r.meta).discord_id, BUYER);
  }

  const n = await t.run('lizenz', 'geraet-zuruecksetzen', [opt('nutzer', USER, OTHER)]);
  assert.match(n.data.content, /keine Lizenz/);
});

// ---- /lizenz info -------------------------------------------------------------------------

test('/lizenz info: no licence -> keine Lizenz; with licence: tier, expiry, device, changes', async () => {
  const t = await setup();
  const j = await t.run('lizenz', 'info', [opt('nutzer', USER, OTHER)]);
  assertEphemeral(j);
  assert.match(j.data.content, /keine Lizenz/);

  await t.redeem(BUYER, '1w');
  const k = await t.run('lizenz', 'info', [opt('nutzer', USER, BUYER)]);
  assert.match(k.data.content, /1 Woche/);
  assert.match(k.data.content, new RegExp(`<t:${t.nowS + 604800}:f>`));
  assert.match(k.data.content, /Gerät gebunden: ja/);
  assert.match(k.data.content, /Gerätewechsel.*: 0/);

  await t.redeem(OTHER, 'lifetime');
  const l = await t.run('lizenz', 'info', [opt('nutzer', USER, OTHER)]);
  assert.match(l.data.content, /unbegrenzt/);
});

test('/lizenz with a malformed user option -> refusal, no state change', async () => {
  const t = await setup();
  const j = await t.run('lizenz', 'entsperren', [opt('nutzer', USER, '<@&admin-role>')]);
  assertEphemeral(j);
  assert.match(j.data.content, /Nutzer/);
  const j2 = await t.run('lizenz', 'info', []);
  assert.match(j2.data.content, /Nutzer/);
});

test('admin state changes are audited with the admin id, key creation included', async () => {
  const t = await setup();
  const j = await t.run('key', 'erstellen', [opt('stufe', STRING, '1d'), opt('anzahl', INTEGER, 2)]);
  const keys = j.data.content.match(KEY_RE);
  const row = await t.env.DB.prepare("SELECT discord_id, meta FROM audit_log WHERE action = 'licence_keys_create'").first();
  assert.equal(row.discord_id, ADMIN);
  assert.deepEqual(JSON.parse(row.meta).key_hints.sort(), keys.map(k => k.slice(-4)).sort());
});

// ---- other interaction types ---------------------------------------------------------------

test('button (type 3) -> ephemeral Unbekannte Aktion until tickets exist', async () => {
  const t = await setup();
  const r = await t.send({ type: 3, data: { custom_id: 'x' }, member: { user: { id: ADMIN }, roles: [] } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assertEphemeral(j);
  assert.match(j.data.content, /Unbekannte Aktion/);
});

test('unknown command or subcommand -> ephemeral answer', async () => {
  const t = await setup();
  const j = await t.run('key', 'loeschen', []);
  assertEphemeral(j);
  assert.match(j.data.content, /Unbekannt/);
  const j2 = await t.run('foo', 'bar', []);
  assert.match(j2.data.content, /Unbekannt/);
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
  const r = ephemeral('Hallo');
  assert.deepEqual(await r.json(), { type: 4, data: { content: 'Hallo', flags: 64, allowed_mentions: { parse: [] } } });
});

// ---- commands.json ------------------------------------------------------------------------

test('commands.json: key and lizenz, admin-only defaults, tier choices match TIERS', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const commands = JSON.parse(readFileSync(join(here, '..', 'commands.json'), 'utf8'));
  const { TIERS } = await loadModule('src/lib/licence.ts');
  assert.deepEqual(commands.map(c => c.name), ['key', 'lizenz']);
  for (const c of commands) {
    assert.equal(c.default_member_permissions, '0');
    assert.deepEqual(c.contexts, [0]);
    assert.equal(c.type ?? 1, 1);
    assert.ok(c.description && c.description.length <= 100);
    for (const s of c.options) {
      assert.equal(s.type, 1);
      assert.ok(s.description && s.description.length <= 100);
      for (const o of s.options ?? []) assert.ok(o.description && o.description.length <= 100, o.name);
    }
  }
  const sub = (cmd, name) => commands.find(c => c.name === cmd).options.find(s => s.name === name);
  const shape = (cmd, name) => sub(cmd, name).options.map(o => [o.name, o.type, !!o.required]);
  assert.deepEqual(shape('key', 'erstellen'), [['stufe', STRING, true], ['anzahl', INTEGER, false], ['notiz', STRING, false]]);
  assert.deepEqual(shape('key', 'info'), [['schluessel', STRING, true]]);
  assert.deepEqual(shape('key', 'sperren'), [['schluessel', STRING, true], ['grund', STRING, false]]);
  assert.deepEqual(shape('lizenz', 'info'), [['nutzer', USER, true]]);
  assert.deepEqual(shape('lizenz', 'geraet-zuruecksetzen'), [['nutzer', USER, true], ['erzwingen', BOOLEAN, false]]);
  assert.deepEqual(shape('lizenz', 'entsperren'), [['nutzer', USER, true]]);
  const erstellen = sub('key', 'erstellen').options;
  assert.deepEqual(erstellen[0].choices, Object.entries(TIERS).map(([value, t]) => ({ name: t.label, value })));
  assert.equal(erstellen[1].min_value, 1);
  assert.equal(erstellen[1].max_value, 10);
  assert.equal(erstellen[2].max_length, 200);
});
