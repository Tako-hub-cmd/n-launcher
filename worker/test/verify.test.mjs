// Verification: the verify:start button, GET /verify (Turnstile page) and POST /verify (check + role).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, createCtx, loadModule, testKeyPair } from './harness.mjs';

const USER = '555555555555555555';
const GUILD = '1560633581502599311';
const BASE = 'https://nexus.test';
const SECRET = 'turnstile-secret-do-not-log';
const SITE_KEY = '1x00000000000000000000AA';
const IP = '203.0.113.7';
const DISCORD = 'https://discord.com/api/v10';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ROLE_PATH = `/guilds/${GUILD}/members/${USER}/roles/member-role`;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const CONFIG = {
  MEMBER_ROLE_ID: 'member-role', TURNSTILE_SITE_KEY: SITE_KEY, PUBLIC_BASE_URL: BASE, TURNSTILE_SECRET: SECRET,
};

// Fake for Turnstile siteverify and the Discord API. `turnstile` and `discord` decide the answers.
function fakeFetch() {
  const state = {
    turnstile: () => ({ status: 200, json: { success: true, hostname: new URL(BASE).hostname } }),
    discord: () => ({ status: 204 }),
    siteverify: [],
    discordCalls: [],
  };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method ?? 'GET').toUpperCase();
    let res;
    if (url === SITEVERIFY) {
      const body = Object.fromEntries(new URLSearchParams(String(init.body)));
      state.siteverify.push(body);
      res = await state.turnstile(body);
    } else if (url.startsWith(DISCORD + '/')) {
      const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      state.discordCalls.push({ method, path: url.slice(DISCORD.length), headers });
      res = await state.discord(method, url.slice(DISCORD.length));
    } else {
      throw new Error(`unexpected fetch: ${url}`);
    }
    return new Response(res.json === undefined ? null : JSON.stringify(res.json), {
      status: res.status, headers: { 'Content-Type': 'application/json' },
    });
  };
  return { state, restore() { globalThis.fetch = original; } };
}

function captureErrors() {
  const lines = [];
  const original = console.error;
  console.error = (...a) => lines.push(a.map(String).join(' '));
  return { lines, restore() { console.error = original; return lines; } };
}

async function setup(overrides = {}) {
  const env = createEnv({ ...CONFIG, ...overrides });
  const ctx = createCtx();
  const worker = (await loadModule('src/index.ts')).default;
  const kp = await testKeyPair();

  // Records every KV put (key, value, options) for TTL and "nothing stored" checks.
  const puts = [];
  const put = env.KV.put.bind(env.KV);
  env.KV.put = async (key, value, opts) => { puts.push({ key, value, opts }); return put(key, value, opts); };
  const verifyPuts = () => puts.filter(p => p.key.startsWith('verify:'));

  const click = async ({ userId = USER, roles = [], member = true, guildId = GUILD } = {}) => {
    const who = member ? { member: { user: { id: userId, username: 'new.member' }, roles } } : { user: { id: userId } };
    const payload = {
      type: 3, id: 'int-3', token: 'int-token', application_id: 'app-id', guild_id: guildId, channel_id: 'rules-chan',
      data: { custom_id: 'verify:start', component_type: 2 }, ...who,
    };
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const r = await worker.fetch(new Request('https://w.test/interactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signature-ed25519': await kp.sign(timestamp, body), 'x-signature-timestamp': timestamp },
      body,
    }), env, ctx);
    assert.equal(r.status, 200);
    return r.json();
  };
  // A fresh link via the button; returns the token.
  const newToken = async () => {
    const j = await click();
    const url = new URL(j.data.components[0].components[0].url);
    return url.searchParams.get('t');
  };
  const get = (query) => worker.fetch(new Request(`${BASE}/verify${query}`), env, ctx);
  const post = (fields, { ip = IP } = {}) => worker.fetch(new Request(`${BASE}/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(ip ? { 'cf-connecting-ip': ip } : {}) },
    body: new URLSearchParams(fields).toString(),
  }), env, ctx);
  const audit = async (action) => (await env.DB.prepare('SELECT * FROM audit_log WHERE action = ?').bind(action).all()).results;
  return { env, worker, click, newToken, get, post, puts, verifyPuts, audit };
}

function assertSecurityHeaders(r) {
  const csp = r.headers.get('content-security-policy');
  assert.ok(csp, 'CSP present');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-[A-Za-z0-9_-]{22}' https:\/\/challenges\.cloudflare\.com(;|$)/);
  assert.match(csp, /style-src 'nonce-[A-Za-z0-9_-]{22}'(;|$)/);
  assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com(;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-type'), /^text\/html; charset=utf-8$/);
  assert.equal(r.headers.get('access-control-allow-origin'), null, 'no CORS on the pages');
}

// Every inline <style>/<script> carries the response's nonce; nothing uses style attributes.
function assertNonces(r, html) {
  const nonce = /'nonce-([^']+)'/.exec(r.headers.get('content-security-policy'))[1];
  const tags = [...html.matchAll(/<(script|style)\b([^>]*)>/g)];
  assert.ok(tags.length > 0);
  for (const [, , attrs] of tags) assert.match(attrs, new RegExp(`nonce="${nonce}"`));
  assert.doesNotMatch(html, /\sstyle="/);
}

function assertNoUserId(html) {
  assert.ok(!html.includes(USER), 'the Discord user id is never on the page');
}

// ---- verify:start ----------------------------------------------------------------------------

test('verify:start: ephemeral link button, token stored in KV for 600 s', async () => {
  const t = await setup();
  const f = fakeFetch();
  try {
    const j = await t.click();
    assert.equal(j.type, 4);
    assert.equal(j.data.flags, 64);
    assert.match(j.data.content, /10 minutes/);
    const [row] = j.data.components;
    assert.equal(row.type, 1);
    assert.equal(row.components.length, 1);
    const button = row.components[0];
    assert.equal(button.type, 2);
    assert.equal(button.style, 5);
    assert.equal(button.label, 'Verify now');
    assert.equal(button.custom_id, undefined);
    const url = new URL(button.url);
    assert.equal(`${url.origin}${url.pathname}`, `${BASE}/verify`);
    const token = url.searchParams.get('t');
    assert.match(token, TOKEN_RE);

    const [p] = t.verifyPuts();
    assert.equal(p.key, `verify:${token}`);
    assert.deepEqual(p.opts, { expirationTtl: 600 });
    const entry = JSON.parse(p.value);
    assert.equal(entry.userId, USER);
    assert.equal(entry.guildId, GUILD);
    assert.ok(Math.abs(entry.createdAt - Date.now() / 1000) < 5);

    // Lives 10 minutes in KV.
    t.env.KV.__advance(599);
    assert.ok(await t.env.KV.get(`verify:${token}`));
    t.env.KV.__advance(1);
    assert.equal(await t.env.KV.get(`verify:${token}`), null);

    // A second click gives a different token; nothing called Discord or Turnstile.
    assert.notEqual(await t.newToken(), token);
    assert.equal(f.state.discordCalls.length + f.state.siteverify.length, 0);
  } finally { f.restore(); }
});

test('verify:start: PUBLIC_BASE_URL with a trailing slash still gives one /verify path', async () => {
  const t = await setup({ PUBLIC_BASE_URL: `${BASE}/` });
  const j = await t.click();
  assert.match(j.data.components[0].components[0].url, new RegExp(`^${BASE}/verify\\?t=[A-Za-z0-9_-]{43}$`));
});

test('verify:start: member who already has the role -> already verified, no token', async () => {
  const t = await setup();
  const j = await t.click({ roles: ['other', 'member-role'] });
  assert.equal(j.type, 4);
  assert.equal(j.data.flags, 64);
  assert.equal(j.data.content, "You're already verified.");
  assert.equal(j.data.components, undefined);
  assert.equal(t.verifyPuts().length, 0);
});

test('verify:start: missing config -> not set up yet, no token', async () => {
  for (const missing of Object.keys(CONFIG)) {
    const t = await setup({ [missing]: '' });
    const j = await t.click();
    assert.equal(j.data.flags, 64, missing);
    assert.equal(j.data.content, 'Verification is not set up yet. Please ping the team.', missing);
    assert.equal(t.verifyPuts().length, 0, missing);
  }
});

test('verify:start outside the server (DM or another guild) -> refusal, no token', async () => {
  const t = await setup();
  for (const opts of [{ member: false }, { guildId: '999' }]) {
    const j = await t.click(opts);
    assert.equal(j.data.flags, 64);
    assert.match(j.data.content, /only works on the Nexus server/);
  }
  assert.equal(t.verifyPuts().length, 0);
});

test('verify:start: at most 5 links per user in 10 minutes', async () => {
  const t = await setup();
  for (let i = 0; i < 5; i++) assert.match(await t.newToken(), TOKEN_RE);
  const j = await t.click();
  assert.equal(j.data.flags, 64);
  assert.match(j.data.content, /^Too many requests\./);
  assert.equal(j.data.components, undefined);
  assert.equal(t.verifyPuts().length, 5);

  // Another user is not affected.
  const other = await t.click({ userId: '666666666666666666' });
  assert.equal(other.data.components[0].components[0].label, 'Verify now');

  // After the window the user gets links again.
  t.env.KV.__advance(600);
  assert.match(await t.newToken(), TOKEN_RE);
});

// ---- GET /verify -----------------------------------------------------------------------------

test('GET /verify with a valid token -> Turnstile page with the token in a hidden field', async () => {
  const t = await setup();
  const token = await t.newToken();
  const r = await t.get(`?t=${token}`);
  assert.equal(r.status, 200);
  assertSecurityHeaders(r);
  const html = await r.text();
  assertNonces(r, html);
  assertNoUserId(html);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<script nonce="[^"]+" src="https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js" async defer><\/script>/);
  assert.match(html, new RegExp(`class="cf-turnstile" data-sitekey="${SITE_KEY}" data-theme="dark"`));
  assert.match(html, /<form id="f" method="post" action="\/verify">/);
  assert.match(html, new RegExp(`<input type="hidden" name="t" value="${token}">`));
  assert.match(html, /Step 2 of 2 · Prove you're human/);
  assert.match(html, /Nexus · Verification/);
  assert.match(html, /#E8202F/);
});

test('GET /verify with a missing, malformed, unknown or expired token -> 410 page with a way back', async () => {
  const t = await setup();
  const token = await t.newToken();
  t.env.KV.__advance(600);
  for (const query of ['', '?t=', '?t=abc', `?t=${'A'.repeat(43)}`, `?t=${token}`, '?t=%3Cscript%3E']) {
    const r = await t.get(query);
    assert.equal(r.status, 410, query);
    assertSecurityHeaders(r);
    const html = await r.text();
    assert.match(html, /This link has expired/);
    assert.match(html, new RegExp(`href="https://discord\\.com/channels/${GUILD}"`));
    assert.match(html, /#rules/);
    assert.ok(!html.includes('<script>'), 'nothing from the query lands in the page');
  }
});

// ---- POST /verify ----------------------------------------------------------------------------

test('POST /verify: Turnstile solved on another hostname -> 400, no role call', async () => {
  const t = await setup();
  const f = fakeFetch();
  f.state.turnstile = () => ({ status: 200, json: { success: true, hostname: 'evil.example' } });
  try {
    const token = await t.newToken();
    const r = await t.post({ t: token, 'cf-turnstile-response': 'foreign' });
    assert.equal(r.status, 400);
    assert.equal(f.state.discordCalls.length, 0);
  } finally { f.restore(); }
});

test('POST /verify: Turnstile fails -> 400 with the widget again, token kept, no role call', async () => {
  const t = await setup();
  const f = fakeFetch();
  f.state.turnstile = () => ({ status: 200, json: { success: false, 'error-codes': ['invalid-input-response'] } });
  try {
    const token = await t.newToken();
    const r = await t.post({ t: token, 'cf-turnstile-response': 'bad-response' });
    assert.equal(r.status, 400);
    assertSecurityHeaders(r);
    const html = await r.text();
    assertNonces(r, html);
    assertNoUserId(html);
    assert.match(html, /Verification failed, please try again\./);
    assert.match(html, /class="cf-turnstile"/);
    assert.match(html, new RegExp(`name="t" value="${token}"`));

    assert.deepEqual(f.state.siteverify, [{ secret: SECRET, response: 'bad-response', remoteip: IP }]);
    assert.equal(f.state.discordCalls.length, 0);
    assert.equal((await t.get(`?t=${token}`)).status, 200, 'token still valid');

    // No Turnstile response at all: fails without calling siteverify.
    const r2 = await t.post({ t: token });
    assert.equal(r2.status, 400);
    assert.equal(f.state.siteverify.length, 1);
  } finally { f.restore(); }
});

test('POST /verify: success -> role added with audit reason, token deleted, success page redirects', async () => {
  const t = await setup();
  const f = fakeFetch();
  try {
    const token = await t.newToken();
    const r = await t.post({ t: token, 'cf-turnstile-response': 'good-response' });
    assert.equal(r.status, 200);
    assertSecurityHeaders(r);
    const html = await r.text();
    assertNonces(r, html);
    assertNoUserId(html);
    assert.match(html, /You're verified/);
    assert.match(html, new RegExp(`<meta http-equiv="refresh" content="2;url=https://discord\\.com/channels/${GUILD}">`));
    assert.match(html, new RegExp(`<a class="btn" href="https://discord\\.com/channels/${GUILD}"[^>]*>Back to Discord</a>`));

    assert.equal(f.state.discordCalls.length, 1);
    const [call] = f.state.discordCalls;
    assert.equal(call.method, 'PUT');
    assert.equal(call.path, ROLE_PATH);
    assert.equal(call.headers.authorization, 'Bot bot-test');
    assert.equal(decodeURIComponent(call.headers['x-audit-log-reason']), 'Nexus verification');

    // Single use: the token is gone.
    assert.equal(await t.env.KV.get(`verify:${token}`), null);
    assert.equal((await t.get(`?t=${token}`)).status, 410);
    const again = await t.post({ t: token, 'cf-turnstile-response': 'good-response' });
    assert.equal(again.status, 410);
    assert.match(await again.text(), /This link has expired/);
    assert.equal(f.state.discordCalls.length, 1, 'no second role call');
    assert.equal(f.state.siteverify.length, 1, 'expired token is refused before Turnstile');

    const rows = await t.audit('verify_ok');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].discord_id, USER);
    assert.equal(rows[0].ip, IP);
    assert.ok(!JSON.stringify(rows).includes(token));
  } finally { f.restore(); }
});

test('POST /verify: member left the server (Discord 404 Unknown Member) -> join-first page', async () => {
  const t = await setup();
  const f = fakeFetch();
  f.state.discord = () => ({ status: 404, json: { message: 'Unknown Member', code: 10007 } });
  try {
    const token = await t.newToken();
    const r = await t.post({ t: token, 'cf-turnstile-response': 'good-response' });
    assert.equal(r.status, 404);
    assertSecurityHeaders(r);
    const html = await r.text();
    assertNoUserId(html);
    assert.match(html, /Join the server first/);
    assert.match(html, /href="https:\/\/discord\.gg\/u9a7gHQYnH"/);
    assert.equal((await t.audit('verify_ok')).length, 0);
  } finally { f.restore(); }
});

test('POST /verify: other Discord errors -> 502, token kept for a retry, nothing secret logged', async () => {
  const t = await setup();
  const f = fakeFetch();
  const log = captureErrors();
  let mode = 500;
  f.state.discord = () => (mode === 'network' ? Promise.reject(new TypeError('network down'))
    : mode === 'role404' ? { status: 404, json: { message: 'Unknown Role', code: 10011 } }
      : mode ? { status: mode, json: {} } : { status: 204 });
  try {
    const token = await t.newToken();
    for (const m of [500, 403, 'role404', 'network']) {
      mode = m;
      const r = await t.post({ t: token, 'cf-turnstile-response': 'good-response' });
      assert.equal(r.status, 502, String(m));
      assertSecurityHeaders(r);
      const html = await r.text();
      assert.match(html, /Something went wrong, please try again in a minute\./);
      assert.match(html, new RegExp(`name="t" value="${token}"`), 'retry on the same link');
      assert.ok(await t.env.KV.get(`verify:${token}`), `token kept after ${m}`);
    }
    assert.equal((await t.audit('verify_ok')).length, 0);

    // Discord is back: the same link works.
    mode = null;
    const ok = await t.post({ t: token, 'cf-turnstile-response': 'good-response' });
    assert.equal(ok.status, 200);
    assert.equal(await t.env.KV.get(`verify:${token}`), null);

    const lines = log.restore();
    assert.deepEqual(lines, [
      'verify: role add failed (500)',
      'verify: role add failed (403)',
      'verify: role add failed (404)',
      'verify: role add failed (TypeError)',
    ]);
    for (const line of lines) {
      assert.ok(!line.includes(token) && !line.includes(SECRET) && !line.includes('good-response'));
    }
  } finally { log.restore(); f.restore(); }
});

test('POST /verify: siteverify unreachable -> 502 with the widget, token kept, secret never logged', async () => {
  const t = await setup();
  const f = fakeFetch();
  const log = captureErrors();
  f.state.turnstile = () => ({ status: 500, json: {} });
  try {
    const token = await t.newToken();
    const r = await t.post({ t: token, 'cf-turnstile-response': 'good-response' });
    assert.equal(r.status, 502);
    assert.match(await r.text(), /class="cf-turnstile"/);
    assert.ok(await t.env.KV.get(`verify:${token}`));
    assert.equal(f.state.discordCalls.length, 0);
    const lines = log.restore();
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes(SECRET) && !lines[0].includes(token));
  } finally { log.restore(); f.restore(); }
});

test('POST /verify: at most 10 per IP in 10 minutes -> 429 page', async () => {
  const t = await setup();
  const f = fakeFetch();
  f.state.turnstile = () => ({ status: 200, json: { success: false } });
  try {
    const token = await t.newToken();
    for (let i = 0; i < 10; i++) {
      assert.equal((await t.post({ t: token, 'cf-turnstile-response': 'x' })).status, 400, `attempt ${i}`);
    }
    const r = await t.post({ t: token, 'cf-turnstile-response': 'x' });
    assert.equal(r.status, 429);
    assertSecurityHeaders(r);
    assert.match(await r.text(), /Too many attempts/);
    assert.equal(f.state.siteverify.length, 10, 'no siteverify once limited');

    // Another IP is not affected.
    assert.equal((await t.post({ t: token, 'cf-turnstile-response': 'x' }, { ip: '198.51.100.1' })).status, 400);
  } finally { f.restore(); }
});

test('/verify when not configured -> 503 page, no Turnstile or Discord call', async () => {
  const t = await setup({ TURNSTILE_SECRET: '' });
  const f = fakeFetch();
  try {
    for (const r of [await t.get('?t=' + 'A'.repeat(43)), await t.post({ t: 'A'.repeat(43), 'cf-turnstile-response': 'x' })]) {
      assert.equal(r.status, 503);
      assertSecurityHeaders(r);
      assert.match(await r.text(), /not set up yet/);
    }
    assert.equal(f.state.siteverify.length + f.state.discordCalls.length, 0);
  } finally { f.restore(); }
});

test('/verify with HEAD, PUT or OPTIONS -> 405 with security headers', async () => {
  const t = await setup();
  for (const method of ['HEAD', 'PUT', 'DELETE', 'OPTIONS']) {
    const r = await t.worker.fetch(new Request(`${BASE}/verify`, { method }), t.env, createCtx());
    assert.equal(r.status, 405, method);
    assert.equal(r.headers.get('allow'), 'GET, POST');
    assertSecurityHeaders(r);
  }
});

test('pages escape dynamic values', async () => {
  const { esc, formPage, messagePage } = await loadModule('src/pages/verify.ts');
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  const html = formPage({ nonce: 'n1', token: '"><script>x</script>', siteKey: '<k>', error: '<b>oops</b>' });
  assert.ok(!html.includes('<script>x</script>') && !html.includes('<k>') && !html.includes('<b>oops</b>'));
  const msg = messagePage({ nonce: 'n1', title: '<t>', text: '<p>', discordUrl: 'https://x/"y' });
  assert.ok(!msg.includes('<t>') && !msg.includes('"y'));
});
