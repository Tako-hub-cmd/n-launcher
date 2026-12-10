// Licence core: keys, redeem, device binding, device-change quota. Run: node --test worker/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, loadModule } from './harness.mjs';

const L = () => loadModule('src/lib/licence.ts');
const DAY = 86400;
const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

async function oneKey(env, tier, now = 1000) {
  const { createKeys } = await L();
  const [key] = await createKeys(env, { tier, count: 1, createdBy: 'admin', now });
  return key;
}

/** Makes every DB.batch wait until `n` batches have been requested, so all callers pass their
 *  async pre-checks before any of them writes. */
function holdBatches(env, n) {
  let arrived = 0;
  let release;
  const gate = new Promise(r => { release = r; });
  const original = env.DB.batch.bind(env.DB);
  env.DB.batch = async stmts => {
    if (++arrived === n) release();
    await gate;
    return original(stmts);
  };
}

/** Runs `action` once, right before the next DB.batch: after the caller's pre-checks, before its write. */
function beforeNextBatch(env, action) {
  const original = env.DB.batch.bind(env.DB);
  env.DB.batch = async stmts => {
    env.DB.batch = original;
    await action();
    return original(stmts);
  };
}

async function allText(env, table) {
  const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
  return JSON.stringify(results);
}

test('generateKey matches pattern and alphabet', async () => {
  const { generateKey } = await L();
  const seen = new Set();
  for (let i = 0; i < 1000; i++) {
    const k = generateKey();
    assert.match(k, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.doesNotMatch(k, /[01IO]/);
    seen.add(k);
  }
  assert.equal(seen.size, 1000);
});

test('normalizeKey', async () => {
  const { normalizeKey } = await L();
  assert.equal(normalizeKey('abcd efgh jkmn'), 'ABCD-EFGH-JKMN');
  assert.equal(normalizeKey('ABCDEFGHJKMN'), 'ABCD-EFGH-JKMN');
  assert.equal(normalizeKey('ABC-DEF'), null);
  assert.equal(normalizeKey('ABCD-EFGH-JKM!'), null);
});

test('TIERS values', async () => {
  const { TIERS } = await L();
  assert.deepEqual(TIERS, {
    '1d': { label: '1 Day', seconds: 86400, rank: 1 },
    '3d': { label: '3 Days', seconds: 259200, rank: 2 },
    '1w': { label: '1 Week', seconds: 604800, rank: 3 },
    '1m': { label: '1 Month', seconds: 2592000, rank: 4 },
    lifetime: { label: 'Lifetime', seconds: null, rank: 5 },
  });
});

test('createKeys stores only hash and hint', async () => {
  const { createKeys } = await L();
  const env = createEnv();
  const keys = await createKeys(env, { tier: '1w', count: 5, createdBy: 'admin', note: 'ticket 7', now: 1000 });
  assert.equal(keys.length, 5);
  assert.equal(new Set(keys).size, 5);
  const { results } = await env.DB.prepare('SELECT * FROM licence_keys').all();
  assert.equal(results.length, 5);
  for (const key of keys) {
    const compact = key.replace(/-/g, '');
    for (const row of results) {
      for (const v of Object.values(row)) {
        assert.ok(!String(v).includes(key) && !String(v).includes(compact), 'plaintext key stored');
      }
    }
    const row = results.find(r => r.key_hint === key.slice(-4));
    assert.ok(row, 'key_hint is the last 4 characters');
    assert.equal(row.tier, '1w');
    assert.equal(row.created_by, 'admin');
    assert.equal(row.created_at, 1000);
    assert.equal(row.note, 'ticket 7');
    assert.match(row.key_hash, /^[0-9a-f]{64}$/);
  }
  const audit = await allText(env, 'audit_log');
  for (const key of keys) assert.ok(!audit.includes(key.replace(/-/g, '')) && !audit.includes(key));
});

test('redeem starts runtime at redemption', async () => {
  const { redeemKey, licenceState } = await L();
  const env = createEnv();
  const key = await oneKey(env, '1w', 1000);
  const r = await redeemKey(env, { discordId: 'u1', rawKey: key.toLowerCase(), hwid: H1, now: 5000 });
  assert.deepEqual(r, { ok: true, tier: '1w', expiresAt: 5000 + 604800 });
  assert.deepEqual(await licenceState(env, { discordId: 'u1', hwid: H1, now: 6000 }),
    { status: 'active', tier: '1w', expiresAt: 5000 + 604800 });
  const audit = await allText(env, 'audit_log');
  assert.ok(audit.includes(key.slice(-4)), 'audit carries key_hint');
  assert.ok(!audit.includes(key) && !audit.includes(key.replace(/-/g, '')), 'audit never carries the key');
});

test('redeem extends active licence', async () => {
  const { redeemKey } = await L();
  const env = createEnv();
  const t0 = 10_000;
  const a = await oneKey(env, '1w');
  const b = await oneKey(env, '1d');
  await redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: t0 });
  const r = await redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now: t0 + 100 });
  assert.deepEqual(r, { ok: true, tier: '1w', expiresAt: t0 + 604800 + 86400 });
});

test('redeem with higher tier on active licence takes the higher tier', async () => {
  const { redeemKey } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1d');
  const b = await oneKey(env, '1m');
  await redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: 1000 });
  const r = await redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now: 2000 });
  assert.deepEqual(r, { ok: true, tier: '1m', expiresAt: 1000 + 86400 + 2592000 });
});

test('redeem after expiry restarts and takes new tier', async () => {
  const { redeemKey } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1m');
  const b = await oneKey(env, '1d');
  await redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: 1000 });
  const now = 1000 + 2592000 + 50;
  const r = await redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now });
  assert.deepEqual(r, { ok: true, tier: '1d', expiresAt: now + 86400 });
});

test('lifetime stays lifetime', async () => {
  const { redeemKey, licenceState } = await L();
  const env = createEnv();
  const a = await oneKey(env, 'lifetime');
  const b = await oneKey(env, '1w');
  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: 1000 }),
    { ok: true, tier: 'lifetime', expiresAt: null });
  const r = await redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now: 2000 });
  assert.deepEqual(r, { ok: true, tier: 'lifetime', expiresAt: null });
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H1, now: 10 ** 10 })).status, 'active');
});

test('lifetime on an active licence becomes lifetime', async () => {
  const { redeemKey } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1m');
  const b = await oneKey(env, 'lifetime');
  await redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: 1000 });
  const r = await redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now: 2000 });
  assert.deepEqual(r, { ok: true, tier: 'lifetime', expiresAt: null });
});

test('key redeemed by another account → E_LICENCE_INVALID; unknown key → E_LICENCE_INVALID', async () => {
  const { redeemKey, generateKey } = await L();
  const env = createEnv();
  const key = await oneKey(env, '1d');
  assert.equal((await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 2000 })).ok, true);
  assert.deepEqual(await redeemKey(env, { discordId: 'u2', rawKey: key, hwid: H2, now: 2002 }),
    { ok: false, code: 'E_LICENCE_INVALID' });
  assert.deepEqual(await redeemKey(env, { discordId: 'u2', rawKey: generateKey(), hwid: H2, now: 2003 }),
    { ok: false, code: 'E_LICENCE_INVALID' });
  assert.deepEqual(await redeemKey(env, { discordId: 'u2', rawKey: 'nonsense', hwid: H2, now: 2004 }),
    { ok: false, code: 'E_LICENCE_INVALID' });
});

test('same key again by the same account and device → ok with the current licence, nothing written', async () => {
  const { redeemKey } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1w');
  const b = await oneKey(env, '1d');
  const first = await redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: 2000 });
  assert.deepEqual(first, { ok: true, tier: '1w', expiresAt: 2000 + 604800 });

  // A retry (launcher timeout, audit error after commit) answers like the first redeem.
  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: a.toLowerCase(), hwid: H1, now: 2001 }), first);

  // It reports the licence as it is now, and never extends it a second time.
  await redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now: 2002 });
  const now = { ok: true, tier: '1w', expiresAt: 2000 + 604800 + 86400 };
  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: 2003 }), now);
  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now: 2004 }), now);
  const row = await env.DB.prepare('SELECT tier, expires_at FROM licences WHERE discord_id = ?').bind('u1').first();
  assert.deepEqual(row, { tier: '1w', expires_at: 2000 + 604800 + 86400 });
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'licence_redeem'").first();
  assert.equal(n, 2, 'a repeat is not audited as a new redemption');
});

test('same key again by the same account: other device, revoked or unbound licence keep their error codes', async () => {
  const { redeemKey, revokeKey, resetDevice } = await L();
  const env = createEnv();
  const key = await oneKey(env, '1w');
  await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 2000 });

  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H2, now: 2001 }),
    { ok: false, code: 'E_HWID_MISMATCH' });

  // Device unbound by a reset: no device matches, the key stays spent.
  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: true, now: 2002 }), 'reset');
  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 2003 }),
    { ok: false, code: 'E_LICENCE_INVALID' });

  assert.equal(await revokeKey(env, { rawKey: key, by: 'admin', now: 2004 }), 'licence');
  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 2005 }),
    { ok: false, code: 'E_LICENCE_REVOKED' });
});

test('concurrent redeem of one key', async () => {
  const { redeemKey, keyInfo } = await L();
  const env = createEnv();
  const key = await oneKey(env, '1w');
  holdBatches(env, 2);
  const res = await Promise.all([
    redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 2000 }),
    redeemKey(env, { discordId: 'u2', rawKey: key, hwid: H2, now: 2000 }),
  ]);
  assert.equal(res.filter(r => r.ok).length, 1);
  assert.deepEqual(res.find(r => !r.ok), { ok: false, code: 'E_LICENCE_INVALID' });
  const winner = res[0].ok ? 'u1' : 'u2';
  assert.equal((await keyInfo(env, key, 2000)).redeemedBy, winner);
  const { results } = await env.DB.prepare('SELECT discord_id FROM licences').all();
  assert.deepEqual(results, [{ discord_id: winner }]);
});

test('concurrent redeem of two keys on one account keeps both', async () => {
  const { redeemKey } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1w');
  const b = await oneKey(env, '1d');
  holdBatches(env, 2);
  const res = await Promise.all([
    redeemKey(env, { discordId: 'u1', rawKey: a, hwid: H1, now: 2000 }),
    redeemKey(env, { discordId: 'u1', rawKey: b, hwid: H1, now: 2000 }),
  ]);
  assert.ok(res.every(r => r.ok));
  const row = await env.DB.prepare('SELECT tier, expires_at FROM licences WHERE discord_id = ?').bind('u1').first();
  assert.deepEqual(row, { tier: '1w', expires_at: 2000 + 604800 + 86400 });
});

test('foreign device keeps key unspent', async () => {
  const { redeemKey, keyInfo, revokeKey } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1w');
  const b = await oneKey(env, '1d');
  await redeemKey(env, { discordId: 'A', rawKey: a, hwid: H1, now: 2000 });
  assert.deepEqual(await redeemKey(env, { discordId: 'A', rawKey: b, hwid: H2, now: 2001 }),
    { ok: false, code: 'E_HWID_MISMATCH' });
  let info = await keyInfo(env, b, 2001);
  assert.equal(info.redeemedBy, null);
  assert.equal(info.redeemedAt, null);

  // Same with a revoked licence.
  assert.equal(await revokeKey(env, { rawKey: a, by: 'admin', now: 2002 }), 'licence');
  assert.deepEqual(await redeemKey(env, { discordId: 'A', rawKey: b, hwid: H1, now: 2003 }),
    { ok: false, code: 'E_LICENCE_REVOKED' });
  info = await keyInfo(env, b, 2003);
  assert.equal(info.redeemedBy, null);
  assert.equal(info.revoked, false);
  const row = await env.DB.prepare('SELECT expires_at FROM licences WHERE discord_id = ?').bind('A').first();
  assert.equal(row.expires_at, 2000 + 604800, 'licence not extended');
});

test('revoke landing between pre-check and batch keeps key unspent', async () => {
  const { redeemKey, revokeKey, keyInfo } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1w');
  const b = await oneKey(env, '1d');
  await redeemKey(env, { discordId: 'A', rawKey: a, hwid: H1, now: 2000 });
  beforeNextBatch(env, async () => {
    assert.equal(await revokeKey(env, { rawKey: a, by: 'admin', now: 2001 }), 'licence');
  });
  assert.deepEqual(await redeemKey(env, { discordId: 'A', rawKey: b, hwid: H1, now: 2002 }),
    { ok: false, code: 'E_LICENCE_REVOKED' });
  const info = await keyInfo(env, b, 2002);
  assert.equal(info.redeemedBy, null);
  assert.equal(info.revoked, false);
  const row = await env.DB.prepare('SELECT expires_at FROM licences WHERE discord_id = ?').bind('A').first();
  assert.equal(row.expires_at, 2000 + 604800, 'licence not extended');
});

test('two devices racing on an unbound account: one wins, the other key stays unspent', async () => {
  const { redeemKey, keyInfo, licenceState } = await L();
  const env = createEnv();
  const a = await oneKey(env, '1w');
  const b = await oneKey(env, '1d');
  holdBatches(env, 2);
  const res = await Promise.all([
    redeemKey(env, { discordId: 'A', rawKey: a, hwid: H1, now: 2000 }),
    redeemKey(env, { discordId: 'A', rawKey: b, hwid: H2, now: 2000 }),
  ]);
  assert.equal(res.filter(r => r.ok).length, 1);
  assert.deepEqual(res.find(r => !r.ok), { ok: false, code: 'E_HWID_MISMATCH' });
  const [winKey, loseKey, winHwid] = res[0].ok ? [a, b, H1] : [b, a, H2];
  assert.equal((await keyInfo(env, winKey, 2000)).redeemedBy, 'A');
  assert.equal((await keyInfo(env, loseKey, 2000)).redeemedBy, null);
  assert.equal((await licenceState(env, { discordId: 'A', hwid: winHwid, now: 2001 })).status, 'active');
});

test('revoked key → E_LICENCE_REVOKED; revoke and unrevoke a licence', async () => {
  const { redeemKey, revokeKey, keyInfo, licenceState, unrevokeLicence } = await L();
  const env = createEnv();
  const k1 = await oneKey(env, '1d');
  assert.equal(await revokeKey(env, { rawKey: k1, by: 'admin', now: 1500 }), 'key');
  assert.equal((await keyInfo(env, k1, 1500)).revoked, true);
  assert.deepEqual(await redeemKey(env, { discordId: 'u1', rawKey: k1, hwid: H1, now: 2000 }),
    { ok: false, code: 'E_LICENCE_REVOKED' });
  assert.equal((await keyInfo(env, k1, 2000)).redeemedBy, null);

  const k2 = await oneKey(env, '1w');
  assert.equal((await redeemKey(env, { discordId: 'u1', rawKey: k2, hwid: H1, now: 2000 })).ok, true);
  assert.equal(await revokeKey(env, { rawKey: k2, by: 'admin', now: 2100 }), 'licence');
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H1, now: 2200 })).status, 'revoked');
  assert.equal(await unrevokeLicence(env, 'u1'), true);
  assert.deepEqual(await licenceState(env, { discordId: 'u1', hwid: H1, now: 2300 }),
    { status: 'active', tier: '1w', expiresAt: 2000 + 604800 });
  assert.equal(await unrevokeLicence(env, 'u1'), false);
  assert.equal(await unrevokeLicence(env, 'nobody'), false);
  assert.equal(await revokeKey(env, { rawKey: 'ZZZZ-ZZZZ-ZZZZ', by: 'admin', now: 2400 }), 'unknown');
  assert.equal(await revokeKey(env, { rawKey: 'bad', by: 'admin', now: 2400 }), 'unknown');
});

test('keyInfo', async () => {
  const { createKeys, redeemKey, keyInfo } = await L();
  const env = createEnv();
  const [key] = await createKeys(env, { tier: '3d', count: 1, createdBy: 'admin', now: 1000 });
  const hint = key.slice(-4);
  assert.deepEqual(await keyInfo(env, key, 1000), {
    hint, tier: '3d', createdBy: 'admin', createdAt: 1000, redeemedBy: null, redeemedAt: null,
    revoked: false, expiresAt: null, note: null,
  });
  await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 2000 });
  assert.deepEqual(await keyInfo(env, key.replace(/-/g, ' ').toLowerCase(), 2000), {
    hint, tier: '3d', createdBy: 'admin', createdAt: 1000, redeemedBy: 'u1', redeemedAt: 2000,
    revoked: false, expiresAt: 2000 + 259200, note: null,
  });
  assert.equal(await keyInfo(env, 'ZZZZ-ZZZZ-ZZZZ', 2000), null);
  assert.equal(await keyInfo(env, 'bad', 2000), null);
});

test('licenceState', async () => {
  const { redeemKey, licenceState, resetDevice } = await L();
  const env = createEnv();
  assert.deepEqual(await licenceState(env, { discordId: 'u1', hwid: H1, now: 1000 }),
    { status: 'none', tier: null, expiresAt: null });
  const key = await oneKey(env, '1d');
  await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 1000 });
  const exp = 1000 + 86400;
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H1, now: exp - 1 })).status, 'active');
  assert.deepEqual(await licenceState(env, { discordId: 'u1', hwid: H1, now: exp }),
    { status: 'expired', tier: '1d', expiresAt: exp });
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H2, now: 2000 })).status, 'hwid_mismatch');

  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: 3000 }), 'reset');
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H2, now: 3001 })).status, 'active');
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H1, now: 3002 })).status, 'hwid_mismatch');
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H2, now: 3003 })).status, 'active');
});

test('licenceState does not bind an expired or revoked licence', async () => {
  const { redeemKey, licenceState, resetDevice, revokeKey } = await L();
  const env = createEnv();
  const key = await oneKey(env, '1d');
  await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 1000 });
  await resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: 1100 });
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H2, now: 10 ** 9 })).status, 'expired');
  await revokeKey(env, { rawKey: key, by: 'admin', now: 1200 });
  assert.equal((await licenceState(env, { discordId: 'u1', hwid: H2, now: 1300 })).status, 'revoked');
  const row = await env.DB.prepare('SELECT hwid FROM licences WHERE discord_id = ?').bind('u1').first();
  assert.equal(row.hwid, null);
});

test('resetDevice quota', async () => {
  const { redeemKey, resetDevice, licenceInfo } = await L();
  const env = createEnv();
  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: 1000 }), 'no_licence');
  const key = await oneKey(env, '1m');
  await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 1000 });
  const t = 2000;
  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: t }), 'reset');
  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: t + 10 }), 'reset');
  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: t + 20 }), 'quota');
  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: true, now: t + 30 }), 'reset');
  let info = await licenceInfo(env, 'u1', t + 40);
  assert.equal(info.resetsLast30d, 3);
  const later = t + 30 + 30 * DAY;
  assert.equal(await resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: later }), 'reset');
  info = await licenceInfo(env, 'u1', later);
  assert.equal(info.resetsLast30d, 1);
  const { results } = await env.DB.prepare('SELECT forced FROM hwid_resets ORDER BY id').all();
  assert.deepEqual(results.map(r => r.forced), [0, 0, 1, 0]);
  const row = await env.DB.prepare('SELECT hwid_changes FROM licences WHERE discord_id = ?').bind('u1').first();
  assert.equal(row.hwid_changes, 4);
});

test('concurrent resets cannot exceed the quota', async () => {
  const { redeemKey, resetDevice } = await L();
  const env = createEnv();
  const key = await oneKey(env, '1m');
  await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 1000 });
  holdBatches(env, 3);
  const res = await Promise.all([1, 2, 3].map(i =>
    resetDevice(env, { discordId: 'u1', by: 'admin', force: false, now: 2000 + i })));
  assert.deepEqual(res.sort(), ['quota', 'reset', 'reset']);
});

test('licenceInfo', async () => {
  const { redeemKey, licenceInfo, licenceState } = await L();
  const env = createEnv();
  assert.equal(await licenceInfo(env, 'u1', 1000), null);
  const key = await oneKey(env, '1w');
  await redeemKey(env, { discordId: 'u1', rawKey: key, hwid: H1, now: 1000 });
  assert.deepEqual(await licenceInfo(env, 'u1', 1000), {
    tier: '1w', expiresAt: 1000 + 604800, status: 'active', deviceBound: true, resetsLast30d: 0,
  });
  assert.equal((await licenceInfo(env, 'u1', 1000 + 604800)).status, 'expired');
  // licenceState from a foreign device does not change what licenceInfo reports.
  await licenceState(env, { discordId: 'u1', hwid: H2, now: 1001 });
  assert.equal((await licenceInfo(env, 'u1', 1001)).deviceBound, true);
});
