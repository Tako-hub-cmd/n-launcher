// Session hardening: sealed Discord tokens, one session per account, refresh limits, purge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, createCtx, loadModule, stubDiscord } from './harness.mjs';

const HW = 'a'.repeat(64);

async function setup() {
  const env = createEnv();
  for (const id of ['u1', 'u2', 'live', 'dead']) {
    await env.DB.prepare('INSERT INTO users (discord_id, username, avatar) VALUES (?, ?, NULL)').bind(id, id).run();
  }
  const s = await loadModule('src/lib/session.ts');
  const worker = (await loadModule('src/index.ts')).default;
  const call = (method, path, { token, hwid = HW } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (hwid) headers['x-hwid'] = hwid;
    return worker.fetch(new Request(`https://w.test${path}`, { method, headers }), env, createCtx());
  };
  const row = async () => env.DB.prepare('SELECT * FROM sessions').first();
  return { env, s, worker, call, row };
}

test('createSession: Discord token is stored sealed, no refresh token, opens again with the secret', async () => {
  const t = await setup();
  const token = await t.s.createSession(t.env, 'u1', 'discord-access-SECRET', 604800, HW, '203.0.113.1');
  const r = await t.row();
  assert.ok(r.discord_access_token.startsWith('v1.'));
  assert.ok(!r.discord_access_token.includes('discord-access-SECRET'));
  assert.equal(r.discord_refresh_token, '');
  assert.equal(await t.s.discordAccessToken(t.env, r), 'discord-access-SECRET');
  assert.ok(token.length >= 32);

  // Another secret (or a tampered value) cannot open it: the session counts as gone.
  assert.equal(await t.s.discordAccessToken({ ...t.env, DISCORD_CLIENT_SECRET: 'other' }, r), null);
  const tampered = { ...r, discord_access_token: r.discord_access_token.slice(0, -4) + 'AAAA' };
  assert.equal(await t.s.discordAccessToken(t.env, tampered), null);
});

test('one session per account: a new login ends the older session', async () => {
  const t = await setup();
  await t.s.createSession(t.env, 'u1', 'a1', 604800, HW, null);
  await t.s.createSession(t.env, 'u2', 'b1', 604800, HW, null);
  await t.s.createSession(t.env, 'u1', 'a2', 604800, HW, null);
  const { results } = await t.env.DB.prepare('SELECT discord_id FROM sessions ORDER BY discord_id').all();
  assert.deepEqual(results.map(r => r.discord_id), ['u1', 'u2']);
});

test('refresh: needs the session device, is rate-limited by the session limiter, stops at 24 h', async () => {
  const t = await setup();
  const token = await t.s.createSession(t.env, 'u1', 'acc', 604800, HW, null);

  const ok = await t.call('POST', '/auth/refresh', { token });
  assert.equal(ok.status, 200);
  const { expiresAt } = await ok.json();
  const now = Math.floor(Date.now() / 1000);
  assert.ok(Math.abs(expiresAt - (now + 900)) < 5);

  const wrong = await t.call('POST', '/auth/refresh', { token, hwid: 'b'.repeat(64) });
  assert.equal((await wrong.json()).error.code, 'E_HWID_MISMATCH');
  const none = await t.call('POST', '/auth/refresh', { token, hwid: null });
  assert.equal((await none.json()).error.code, 'E_HWID_MISMATCH');

  // Logged in 24 h ago: nothing left to extend.
  await t.env.DB.prepare('UPDATE sessions SET created_at = ?').bind(now - 24 * 3600 - 1).run();
  const old = await t.call('POST', '/auth/refresh', { token });
  assert.equal((await old.json()).error.code, 'E_TOKEN_EXPIRED');
});

test('refresh never extends past the Discord token expiry', async () => {
  const t = await setup();
  const token = await t.s.createSession(t.env, 'u1', 'acc', 120, HW, null);
  const j = await (await t.call('POST', '/auth/refresh', { token })).json();
  const now = Math.floor(Date.now() / 1000);
  assert.ok(j.expiresAt <= now + 121);
});

test('validate binds a device-less session to the first device and refuses malformed X-HWID', async () => {
  const t = await setup();
  const discord = stubDiscord(async () => ({ status: 200, json: { roles: [], user: { id: 'u1' } } }));
  try {
    const token = await t.s.createSession(t.env, 'u1', 'acc', 604800, null, null);
    const bad = await t.call('GET', '/session/validate', { token, hwid: 'not-a-hash' });
    assert.equal((await bad.json()).error.code, 'E_HWID_MISMATCH');
    assert.equal((await t.row()).hwid, null);

    const first = await t.call('GET', '/session/validate', { token });
    assert.equal(first.status, 200);
    assert.equal((await t.row()).hwid, HW);
    const second = await t.call('GET', '/session/validate', { token, hwid: 'b'.repeat(64) });
    assert.equal((await second.json()).error.code, 'E_HWID_MISMATCH');
  } finally { discord.restore(); }
});

test('logout deletes the session and revokes the Discord token', async () => {
  const t = await setup();
  const discord = stubDiscord(async () => ({ status: 200, json: {} }));
  try {
    const token = await t.s.createSession(t.env, 'u1', 'acc-to-revoke', 604800, HW, null);
    const r = await t.call('POST', '/auth/logout', { token });
    assert.equal(r.status, 200);
    assert.equal(await t.row(), null);
    const revoke = discord.calls.find(c => c.path === '/oauth2/token/revoke');
    assert.ok(revoke, 'revoke called');
    assert.match(String(revoke.body), /token=acc-to-revoke/);
  } finally { discord.restore(); }
});

test('purge: ended sessions go, IP and user agent leave audit rows after 90 days', async () => {
  const t = await setup();
  const now = Math.floor(Date.now() / 1000);
  await t.s.createSession(t.env, 'live', 'a', 604800, HW, null);
  await t.s.createSession(t.env, 'dead', 'b', 604800, HW, null);
  await t.env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE discord_id = 'dead'").bind(now - 7200).run();
  await t.env.DB.prepare(`INSERT INTO audit_log (discord_id, action, ip, user_agent, created_at)
                          VALUES ('x', 'old', '1.2.3.4', 'UA', ?), ('x', 'new', '5.6.7.8', 'UA', ?)`)
    .bind(now - 91 * 86400, now - 86400).run();

  const r = await t.s.purgeExpired(t.env, now);
  assert.deepEqual(r, { sessions: 1, audit: 1 });
  const { results } = await t.env.DB.prepare('SELECT action, ip, user_agent FROM audit_log ORDER BY action').all();
  assert.deepEqual(results, [
    { action: 'new', ip: '5.6.7.8', user_agent: 'UA' },
    { action: 'old', ip: null, user_agent: null },
  ]);
  const left = (await t.env.DB.prepare('SELECT discord_id FROM sessions').all()).results.map(x => x.discord_id);
  assert.deepEqual(left, ['live']);

  // The cron entry point runs the same purge.
  await t.worker.scheduled({}, t.env, createCtx());
});

test('redeem refuses non-members (E_GUILD_MISSING), nothing is bound', async () => {
  const t = await setup();
  const discord = stubDiscord(async () => ({ status: 404, json: { message: 'Unknown Guild' } }));
  try {
    const token = await t.s.createSession(t.env, 'u1', 'acc', 604800, HW, null);
    const r = await t.worker.fetch(new Request('https://w.test/licence/redeem', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-hwid': HW, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'AAAA-BBBB-CCCC' }),
    }), t.env, createCtx());
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error.code, 'E_GUILD_MISSING');
  } finally { discord.restore(); }
});

test('edge rate limiter: used when bound, no KV writes; a broken limiter fails open', async () => {
  const t = await setup();
  const { checkRateLimit } = await loadModule('src/lib/kv.ts');
  const seen = [];
  const limiter = (allow) => ({ async limit({ key }) { seen.push(key); return { success: allow }; } });
  const env = { ...t.env, RL_TOKEN: limiter(true), RL_IP: limiter(false) };
  let writes = 0;
  env.KV = { ...t.env.KV, put: async () => { writes++; } };
  assert.equal(await checkRateLimit(env, 'tok', '1.2.3.4'), false);
  assert.deepEqual(seen.sort(), ['1.2.3.4', 'tok']);
  assert.equal(writes, 0);

  const broken = { async limit() { throw new Error('down'); } };
  assert.equal(await checkRateLimit({ ...env, RL_TOKEN: broken, RL_IP: broken }, 'tok', null), true);
});

test('JSON bodies over 4 KB are refused', async () => {
  const { readJsonBody } = await loadModule('src/lib/body.ts');
  const big = new Request('https://w.test/', { method: 'POST', body: JSON.stringify({ key: 'x'.repeat(5000) }) });
  assert.equal(await readJsonBody(big), null);
  const ok = new Request('https://w.test/', { method: 'POST', body: '{"key":"AB"}' });
  assert.deepEqual(await readJsonBody(ok), { key: 'AB' });
  const arr = new Request('https://w.test/', { method: 'POST', body: '[1]' });
  assert.equal(await readJsonBody(arr), null);
});
