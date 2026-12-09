// Launcher login and guild check against a fake Worker. The "browser" is a fetch to the
// loopback redirect, as Discord would send it. Run: node --test test/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

let mod, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nl-auth-'));
  const out = join(dir, 'bundle.mjs');
  await build({
    stdin: { contents: "export * from './src/main/auth'; export * from './src/main/api'; export * from './src/main/service';", resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error',
  });
  mod = await import(pathToFileURL(out).href);
});
after(() => rm(dir, { recursive: true, force: true }));

const PORTS = [38791, 38792, 38793];

/** Fake Worker. `routes` overrides answers; `calls` records what the launcher sent. */
async function fakeWorker(routes = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body: body ? JSON.parse(body) : null });
    const send = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
    const custom = routes[url.pathname];
    if (custom) return custom(url, send, calls.at(-1));
    if (url.pathname === '/auth/discord/start') {
      const a = new URL('https://discord.com/api/v10/oauth2/authorize');
      a.searchParams.set('redirect_uri', url.searchParams.get('redirect_uri'));
      a.searchParams.set('state', 'S1');
      return send(200, { ok: true, authUrl: a.toString(), state: 'S1' });
    }
    if (url.pathname === '/auth/discord/callback') {
      return send(200, { ok: true, sessionToken: 'T1', expiresAt: 0, user: { id: '1', username: 'tako' }, member: true, inviteUrl: 'https://discord.gg/abc' });
    }
    if (url.pathname === '/session/validate') return send(200, { ok: true, tier: 'none', expiresAt: 0, admin: false });
    send(404, { ok: false, error: { code: 'E_NOT_FOUND', message: 'Not found' } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { calls, base, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

/** Plays Discord: follows the authorize URL's redirect_uri with the given query. */
const browser = (query = s => `code=C1&state=${s}`) => {
  const opened = [];
  return {
    opened,
    openExternal: async url => {
      opened.push(url);
      const u = new URL(url);
      setTimeout(() => fetch(`${u.searchParams.get('redirect_uri')}?${query(u.searchParams.get('state'))}`).catch(() => {}), 10);
    },
  };
};

function deps(w, b, extra = {}) {
  return { api: mod.createApi(w.base, fetch), openExternal: b.openExternal, hwid: async () => 'H'.repeat(64), ports: PORTS, timeoutMs: 2000, ...extra };
}

test('happy path: start, browser, callback, session', async () => {
  const w = await fakeWorker();
  const b = browser();
  const status = [];
  const r = await mod.login(deps(w, b), s => status.push(s));
  await w.close();
  assert.deepEqual(r, { ok: true, value: { token: 'T1', user: 'tako', member: true, inviteUrl: 'https://discord.gg/abc' } });
  assert.equal(w.calls[0].query.get('redirect_uri'), `http://127.0.0.1:${PORTS[0]}/callback`);
  const cb = w.calls.find(c => c.path === '/auth/discord/callback');
  assert.deepEqual(cb.body, { code: 'C1', state: 'S1', hwid: 'H'.repeat(64) });
  assert.ok(status.includes('Warte auf deine Bestätigung in Discord…'));
});

test('loopback port is released after login, and a busy port falls through to the next', async () => {
  const blocker = http.createServer();
  await new Promise(r => blocker.listen(PORTS[0], '127.0.0.1', r));
  const w = await fakeWorker();
  const r = await mod.login(deps(w, browser()), () => {});
  blocker.close();
  assert.ok(r.ok);
  assert.equal(w.calls[0].query.get('redirect_uri'), `http://127.0.0.1:${PORTS[1]}/callback`);
  // Released: a second login can bind the same port again.
  const r2 = await mod.login(deps(w, browser()), () => {});
  await w.close();
  assert.ok(r2.ok);
});

test('all ports busy: clear error, no request to the Worker', async () => {
  const blockers = await Promise.all(PORTS.map(p => new Promise(r => { const s = http.createServer(); s.listen(p, '127.0.0.1', () => r(s)); })));
  const w = await fakeWorker();
  const r = await mod.login(deps(w, browser()), () => {});
  blockers.forEach(s => s.close());
  await w.close();
  assert.equal(r.ok, false);
  assert.match(r.error.message, /Port belegt/);
  assert.equal(w.calls.length, 0);
});

test('state mismatch from the browser → E_AUTH_STATE, code never reaches the Worker', async () => {
  const w = await fakeWorker();
  const r = await mod.login(deps(w, browser(() => 'code=C1&state=EVIL')), () => {});
  await w.close();
  assert.equal(r.error.code, 'E_AUTH_STATE');
  assert.ok(!w.calls.some(c => c.path === '/auth/discord/callback'));
});

test('user cancels in Discord → E_AUTH_CODE with a plain message', async () => {
  const w = await fakeWorker();
  const r = await mod.login(deps(w, browser(s => `error=access_denied&state=${s}`)), () => {});
  await w.close();
  assert.equal(r.error.code, 'E_AUTH_CODE');
  assert.match(r.error.message, /abgebrochen/);
});

test('no answer from the browser → E_AUTH_TIMEOUT, port released', async () => {
  const w = await fakeWorker();
  const r = await mod.login(deps(w, { openExternal: async () => {} }, { timeoutMs: 150 }), () => {});
  assert.equal(r.error.code, 'E_AUTH_TIMEOUT');
  assert.equal(r.error.message, 'Anmeldung abgelaufen.');
  const r2 = await mod.login(deps(w, browser()), () => {});
  await w.close();
  assert.equal(w.calls.at(-2).query.get('redirect_uri'), `http://127.0.0.1:${PORTS[0]}/callback`);
  assert.ok(r2.ok);
});

test('Worker hands out a non-Discord authorize URL → browser is never opened', async () => {
  // Every URL carries the right redirect_uri and state, so only the host/scheme/path check can stop it.
  for (const base of [
    'https://evil.example/oauth2/authorize',
    'http://discord.com/oauth2/authorize',
    'https://discord.com.evil.example/oauth2/authorize',
    'https://discord.com:8443/oauth2/authorize',
    'https://discord.com/login',
  ]) {
    const w = await fakeWorker({ '/auth/discord/start': (u, send) => {
      const a = new URL(base);
      a.searchParams.set('redirect_uri', u.searchParams.get('redirect_uri'));
      a.searchParams.set('state', 'S1');
      send(200, { ok: true, authUrl: a.toString(), state: 'S1' });
    } });
    const authUrl = base;
    const b = browser();
    const r = await mod.login(deps(w, b), () => {});
    await w.close();
    assert.equal(r.error.code, 'E_AUTH_CODE', authUrl);
    assert.equal(b.opened.length, 0, authUrl);
  }
});

test('Worker errors arrive as contract codes with German text; network failure is E_TIMEOUT', async () => {
  const w = await fakeWorker({ '/auth/discord/start': (_u, send) => send(429, { ok: false, error: { code: 'E_RATE_LIMIT', message: 'slow down' } }) });
  const r = await mod.login(deps(w, browser()), () => {});
  await w.close();
  assert.deepEqual(r.error, { code: 'E_RATE_LIMIT', message: 'Zu viele Anfragen.' });

  const down = await mod.login({ ...deps(w, browser()), api: mod.createApi('http://127.0.0.1:1', fetch, 500) }, () => {});
  assert.equal(down.error.code, 'E_TIMEOUT');
});

test('checkGuild: member, non-member, no session; token and HWID sent as headers', async () => {
  let member = false;
  const w = await fakeWorker({
    '/session/validate': (_u, send) => member
      ? send(200, { ok: true, tier: 'none', expiresAt: 0, admin: false })
      : send(403, { ok: false, error: { code: 'E_GUILD_MISSING', message: 'x' } }),
  });
  const rest = { boot: async () => ({ ok: true }), redeem: async () => ({ ok: true, value: { expiresInDays: 1 } }) };
  const svc = mod.createWorkerService(rest, deps(w, browser()));

  assert.equal((await svc.checkGuild()).error.code, 'E_TOKEN_EXPIRED');
  assert.deepEqual(await svc.login(() => {}), { ok: true, value: { user: 'tako' } });
  assert.deepEqual(await svc.checkGuild(), { ok: true, value: { isMember: false, inviteUrl: 'https://discord.gg/abc' } });
  member = true;
  assert.deepEqual(await svc.checkGuild(), { ok: true, value: { isMember: true, inviteUrl: 'https://discord.gg/abc' } });
  const v = w.calls.filter(c => c.path === '/session/validate').at(-1);
  assert.equal(v.headers.authorization, 'Bearer T1');
  assert.equal(v.headers['x-hwid'], 'H'.repeat(64));
  assert.equal(svc.redeem, rest.redeem, 'licence still comes from the mock');
  await w.close();
});
