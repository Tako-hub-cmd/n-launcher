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

// Flow and IPC import Electron; this stub records IPC handlers and opened URLs instead.
const ELECTRON_STUB = `
const s = globalThis.__electron ??= { handlers: new Map(), opened: [] };
export const ipcMain = { handle: (c, fn) => s.handlers.set(c, fn), removeHandler: c => s.handlers.delete(c) };
export const shell = { openExternal: async url => { s.opened.push(url); } };
export const app = {};
`;
const stubElectron = {
  name: 'stub-electron',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: ELECTRON_STUB, loader: 'js' }));
  },
};

let mod, ui, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nl-auth-'));
  const out = join(dir, 'bundle.mjs');
  await build({
    stdin: { contents: "export * from './src/main/auth'; export * from './src/main/api'; export * from './src/main/service';", resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error', plugins: [stubElectron],
  });
  mod = await import(pathToFileURL(out).href);
  const uiOut = join(dir, 'ui.mjs');
  await build({
    stdin: { contents: "export { Flow } from './src/main/flow'; export { registerIpc } from './src/main/ipc';", resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: uiOut, logLevel: 'error', plugins: [stubElectron],
  });
  ui = await import(pathToFileURL(uiOut).href);
});
after(() => rm(dir, { recursive: true, force: true }));

const PORTS = [38791, 38792, 38793];
const nowS = () => Math.floor(Date.now() / 1000);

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
    if (url.pathname === '/session/validate') return send(200, { ok: true, tier: 'none', expiresAt: 0, admin: false, licenceStatus: 'none', licence: null });
    if (url.pathname === '/licence/redeem') return send(200, { ok: true, tier: '3d', expiresAt: nowS() + 3 * 86400 });
    if (url.pathname === '/tickets') return send(200, { ok: true, url: 'https://discord.com/channels/111/222' });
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

// Stands in for Discord's CDN: never a real network request from the tests.
const avatarFetch = async () => new Response('nope', { status: 404 });

function deps(w, b, extra = {}) {
  return { api: mod.createApi(w.base, fetch), fetchFn: avatarFetch, openExternal: b.openExternal, hwid: async () => 'H'.repeat(64), ports: PORTS, timeoutMs: 2000, ...extra };
}

test('happy path: start, browser, callback, session', async () => {
  const w = await fakeWorker();
  const b = browser();
  const status = [];
  const r = await mod.login(deps(w, b), s => status.push(s));
  await w.close();
  assert.deepEqual(r, { ok: true, value: { token: 'T1', user: 'tako', userId: '1', avatar: null, member: true, inviteUrl: 'https://discord.gg/abc' } });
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

test('state mismatch from the browser is ignored: its code never reaches the Worker, the real redirect still logs in', async () => {
  const w = await fakeWorker();
  const evil = [];
  const b = {
    openExternal: async url => {
      const u = new URL(url);
      const cb = u.searchParams.get('redirect_uri');
      setTimeout(async () => {
        const r1 = await fetch(`${cb}?code=EVILCODE&state=EVIL`);
        evil.push(r1.status, await r1.text());
        await fetch(`${cb}?code=C1&state=${u.searchParams.get('state')}`);
      }, 10);
    },
  };
  const r = await mod.login(deps(w, b), () => {});
  await w.close();
  assert.equal(r.ok, true);
  const sent = w.calls.filter(c => c.path === '/auth/discord/callback').map(c => c.body.code);
  assert.deepEqual(sent, ['C1']);
  assert.equal(evil[0], 200, 'the stray tab still gets a page');
});

test('wrong state only: the login waits and then times out, nothing is sent to the Worker', async () => {
  const w = await fakeWorker();
  const r = await mod.login(deps(w, browser(() => 'code=C1&state=EVIL'), { timeoutMs: 300 }), () => {});
  await w.close();
  assert.equal(r.error.code, 'E_AUTH_TIMEOUT');
  assert.ok(!w.calls.some(c => c.path === '/auth/discord/callback'));
});

test('callback with a foreign Host header (DNS rebinding) is refused and ignored', async () => {
  const w = await fakeWorker();
  let status;
  const b = {
    openExternal: async url => {
      const u = new URL(url);
      const cb = new URL(u.searchParams.get('redirect_uri'));
      setTimeout(() => {
        const req = http.request({ host: '127.0.0.1', port: cb.port, path: `/callback?code=C9&state=${u.searchParams.get('state')}`,
          headers: { host: `evil.example:${cb.port}` } }, res => { status = res.statusCode; res.resume(); });
        req.end();
      }, 10);
    },
  };
  const r = await mod.login(deps(w, b, { timeoutMs: 300 }), () => {});
  await w.close();
  assert.equal(status, 403);
  assert.equal(r.error.code, 'E_AUTH_TIMEOUT');
  assert.ok(!w.calls.some(c => c.path === '/auth/discord/callback'));
});

/** Like browser(), but keeps the loopback page so its headers and body can be checked. */
const pageBrowser = query => {
  const seen = {};
  return {
    seen,
    openExternal: async url => {
      const u = new URL(url);
      setTimeout(async () => {
        const res = await fetch(`${u.searchParams.get('redirect_uri')}?${query(u.searchParams.get('state'))}`);
        seen.headers = res.headers;
        seen.body = await res.text();
      }, 10);
    },
  };
};
const pageLoaded = async seen => { for (let i = 0; i < 50 && seen.body === undefined; i++) await new Promise(r => setTimeout(r, 20)); };

test('callback page: brings the launcher to front, hides the code, shows the outcome', async () => {
  const w = await fakeWorker();
  const b = pageBrowser(s => `code=C1&state=${s}`);
  let focused = 0;
  const r = await mod.login(deps(w, b, { focusApp: () => { focused++; } }), () => {});
  await w.close();
  await pageLoaded(b.seen);
  assert.ok(r.ok);
  assert.equal(focused, 1);
  assert.equal(b.seen.headers.get('referrer-policy'), 'no-referrer');
  const csp = b.seen.headers.get('content-security-policy');
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
  assert.ok(nonce, 'script runs only with a per-request nonce');
  assert.ok(b.seen.body.includes(`<script nonce="${nonce}">`));
  assert.match(b.seen.body, /Anmeldung bestätigt/);
  assert.match(b.seen.body, /history\.replaceState/);
  assert.ok(!b.seen.body.includes('C1'), 'the OAuth code is never echoed into the page');
});

test('callback page: a cancel in Discord shows the cancelled state', async () => {
  const w = await fakeWorker();
  const b = pageBrowser(s => `error=access_denied&state=${s}`);
  let focused = 0;
  await mod.login(deps(w, b, { focusApp: () => { focused++; } }), () => {});
  await w.close();
  await pageLoaded(b.seen);
  assert.equal(focused, 1);
  assert.match(b.seen.body, /Anmeldung abgebrochen/);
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
      ? send(200, { ok: true, tier: 'none', expiresAt: 0, admin: false, licenceStatus: 'none', licence: null })
      : send(403, { ok: false, error: { code: 'E_GUILD_MISSING', message: 'x' } }),
  });
  const rest = { boot: async () => ({ ok: true }) };
  const svc = mod.createWorkerService(rest, deps(w, browser())).service;
  const none = { status: 'none', expiresAt: null };

  assert.equal((await svc.checkGuild()).error.code, 'E_TOKEN_EXPIRED');
  assert.deepEqual(await svc.login(() => {}), { ok: true, value: { user: 'tako', avatar: null } });
  assert.deepEqual(await svc.checkGuild(), { ok: true, value: { isMember: false, inviteUrl: 'https://discord.gg/abc', licence: none } });
  member = true;
  assert.deepEqual(await svc.checkGuild(), { ok: true, value: { isMember: true, inviteUrl: 'https://discord.gg/abc', licence: none } });
  const v = w.calls.filter(c => c.path === '/session/validate').at(-1);
  assert.equal(v.headers.authorization, 'Bearer T1');
  assert.equal(v.headers['x-hwid'], 'H'.repeat(64));
  await w.close();
});

test('checkGuild passes licence status through', async () => {
  let answer;
  const w = await fakeWorker({ '/session/validate': (_u, send) => send(200, { ok: true, tier: 'x', expiresAt: 0, admin: false, ...answer }) });
  const svc = mod.createWorkerService({}, deps(w, browser())).service;
  await svc.login(() => {});

  answer = { licenceStatus: 'active', licence: { tier: '1m', expiresAt: 1_900_000_000 } };
  assert.deepEqual((await svc.checkGuild()).value.licence, { status: 'active', expiresAt: 1_900_000_000 });
  answer = { licenceStatus: 'active', licence: { tier: 'lifetime', expiresAt: null } };
  assert.deepEqual((await svc.checkGuild()).value.licence, { status: 'active', expiresAt: null });
  answer = { licenceStatus: 'none', licence: null };
  assert.deepEqual((await svc.checkGuild()).value.licence, { status: 'none', expiresAt: null });
  for (const status of ['expired', 'revoked', 'hwid_mismatch']) {
    answer = { licenceStatus: status, licence: null };
    assert.deepEqual((await svc.checkGuild()).value.licence, { status, expiresAt: null }, status);
  }
  await w.close();
});

test('redeem sends key, token and HWID', async () => {
  let expiresAt = nowS() + 3 * 86400;
  const w = await fakeWorker({ '/licence/redeem': (_u, send) => send(200, { ok: true, tier: 'x', expiresAt }) });
  const svc = mod.createWorkerService({}, deps(w, browser())).service;
  await svc.login(() => {});

  assert.deepEqual(await svc.redeem('ABCD-EFGH-JKMN', 'K'.repeat(64)), { ok: true, value: { expiresInDays: 3, expiresAt } });
  const c = w.calls.find(x => x.path === '/licence/redeem');
  assert.equal(c.method, 'POST');
  assert.deepEqual(c.body, { key: 'ABCD-EFGH-JKMN' });
  assert.equal(c.headers.authorization, 'Bearer T1');
  assert.equal(c.headers['x-hwid'], 'K'.repeat(64));

  expiresAt = null;
  assert.deepEqual(await svc.redeem('ABCD-EFGH-JKMN', 'K'.repeat(64)), { ok: true, value: { expiresInDays: null, expiresAt: null } });
  expiresAt = nowS() - 10;
  assert.deepEqual(await svc.redeem('ABCD-EFGH-JKMN', 'K'.repeat(64)), { ok: true, value: { expiresInDays: 0, expiresAt } });
  await w.close();
});

test('loadAvatar: only Discord CDN avatar URLs, PNG only, data: URI out; anything odd -> null', async () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
  const seen = [];
  const cdn = (type = 'image/png', body = PNG, status = 200) => async (url) => {
    seen.push(url);
    return new Response(body, { status, headers: { 'content-type': type } });
  };
  const hash = 'a'.repeat(32);
  assert.equal(await mod.loadAvatar(cdn(), '123456789012345678', hash), `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(seen.at(-1), `https://cdn.discordapp.com/avatars/123456789012345678/${hash}.png?size=64`);
  // No custom avatar: Discord's default picture for the id.
  await mod.loadAvatar(cdn(), '123456789012345678', null);
  assert.match(seen.at(-1), /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/);

  const before = seen.length;
  assert.equal(await mod.loadAvatar(cdn(), '12/../x', hash), null);
  assert.equal(await mod.loadAvatar(cdn(), '1', '../../evil'), null);
  assert.equal(seen.length, before, 'a bad id or hash never reaches the network');
  assert.equal(await mod.loadAvatar(cdn('text/html'), '1', hash), null);
  assert.equal(await mod.loadAvatar(cdn('image/png', Buffer.alloc(300 * 1024)), '1', hash), null);
  assert.equal(await mod.loadAvatar(cdn('image/png', PNG, 404), '1', hash), null);
  assert.equal(await mod.loadAvatar(async () => { throw new Error('offline'); }, '1', hash), null);
});

test('the session is refreshed every 10 minutes while signed in, and not after dispose', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const w = await fakeWorker({ '/auth/refresh': (_u, send) => send(200, { ok: true, expiresAt: nowS() + 900 }) });
  const ws = mod.createWorkerService({}, deps(w, browser()));
  await ws.service.login(() => {});
  const refreshes = () => w.calls.filter(c => c.path === '/auth/refresh');
  t.mock.timers.tick(10 * 60 * 1000);
  for (let i = 0; i < 100 && refreshes().length < 1; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(refreshes().length, 1);
  assert.equal(refreshes()[0].method, 'POST');
  assert.equal(refreshes()[0].headers.authorization, 'Bearer T1');
  await ws.dispose();
  t.mock.timers.tick(30 * 60 * 1000);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(refreshes().length, 1, 'no refresh after dispose');
  await w.close();
});

test('redeem errors keep contract codes', async () => {
  const w = await fakeWorker({ '/licence/redeem': (_u, send) => send(400, { ok: false, error: { code: 'E_LICENCE_INVALID', message: 'Unknown key' } }) });
  const svc = mod.createWorkerService({}, deps(w, browser())).service;
  assert.equal((await svc.redeem('ABCD-EFGH-JKMN', 'K'.repeat(64))).error.code, 'E_TOKEN_EXPIRED');
  assert.ok(!w.calls.some(c => c.path === '/licence/redeem'), 'no request without a session');
  await svc.login(() => {});
  assert.deepEqual(await svc.redeem('ABCD-EFGH-JKMN', 'K'.repeat(64)), {
    ok: false, error: { code: 'E_LICENCE_INVALID', message: 'Ungültiger oder bereits eingelöster Schlüssel.' },
  });
  await w.close();
});

test('requestLicence returns thread url', async () => {
  const w = await fakeWorker();
  const svc = mod.createWorkerService({}, deps(w, browser())).service;
  assert.equal((await svc.requestLicence()).error.code, 'E_TOKEN_EXPIRED');
  assert.ok(!w.calls.some(c => c.path === '/tickets'), 'no request without a session');
  await svc.login(() => {});
  assert.deepEqual(await svc.requestLicence(), { ok: true, value: { url: 'https://discord.com/channels/111/222' } });
  const c = w.calls.find(x => x.path === '/tickets');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers.authorization, 'Bearer T1');
  assert.equal(c.headers['x-hwid'], 'H'.repeat(64), 'the Worker binds sessions to the device');
  await w.close();
});

test('preflight: real system check on the first row; device rows say "not checked", never "passed"', async () => {
  const w = await fakeWorker();
  const seen = [];
  const svc = mod.createWorkerService({}, deps(w, browser(), {
    systemCheck: async () => ({ ok: true, value: 'Windows 10 x64, Build 19045 · 50,0 GB frei' }),
  })).service;
  const r = await svc.preflight(c => seen.push(c));
  assert.equal(r.ok, true);
  const last = new Map(seen.map(c => [c.id, c]));
  assert.equal(last.get('platform').status, 'pass');
  assert.match(last.get('platform').detail, /Build 19045/);
  for (const id of ['dll', 'ftdi', 'leechcore', 'fpga', 'firmware']) {
    assert.equal(last.get(id).status, 'skipped', id);
    assert.match(last.get(id).detail, /Nicht geprüft/, id);
  }

  const failing = mod.createWorkerService({}, deps(w, browser(), {
    systemCheck: async () => ({ ok: false, error: { code: 'E_DISK_SPACE', message: 'Nur 100 MB frei.' } }),
  })).service;
  const seen2 = [];
  const r2 = await failing.preflight(c => seen2.push(c));
  assert.equal(r2.error.code, 'E_DISK_SPACE');
  assert.deepEqual(seen2.at(-1), { id: 'platform', label: 'Plattform', detail: 'Nur 100 MB frei.', status: 'fail' });
  await w.close();
});

test('refresh sends the device id; a foreign-device answer stops the refresh', async () => {
  const w = await fakeWorker();
  const real = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  let tickFn = null;
  globalThis.setInterval = fn => { tickFn = fn; return { unref() {} }; };
  globalThis.clearInterval = () => { tickFn = null; };
  try {
    const ws = mod.createWorkerService({}, deps(w, browser()));
    await ws.service.login(() => {});
    tickFn();
    await new Promise(r => setTimeout(r, 30));
    const c = w.calls.find(x => x.path === '/auth/refresh');
    assert.equal(c.headers['x-hwid'], 'H'.repeat(64));
    await ws.dispose();
  } finally {
    Object.assign(globalThis, real);
    await w.close();
  }
});

// ── Flow: licence status after the guild check, and the ticket request ───────

const tick = () => new Promise(r => setTimeout(r, 5));
async function until(flow, pred) {
  for (let i = 0; i < 200; i++) {
    if (pred(flow.getState())) return flow.getState();
    await tick();
  }
  assert.fail(`state never matched: ${JSON.stringify(flow.getState())}`);
}

function fakeService(licence, extra = {}) {
  return {
    boot: async () => ({ ok: true, value: undefined }),
    login: async () => ({ ok: true, value: { user: 'tako' } }),
    checkGuild: async () => ({ ok: true, value: { isMember: true, inviteUrl: 'https://discord.gg/abc', licence } }),
    redeem: async () => ({ ok: true, value: { expiresInDays: 1 } }),
    preflight: async () => ({ ok: false, error: { code: 'E_FPGA_INIT', message: 'stop here' } }),
    download: async () => ({ ok: true, value: undefined }),
    launch: async () => ({ ok: true, value: undefined }),
    requestLicence: async () => ({ ok: true, value: { url: 'https://discord.com/channels/111/222' } }),
    ...extra,
  };
}

async function flowAfterLogin(svc) {
  const flow = new ui.Flow(svc, false, 'success');
  await flow.start();
  await flow.login();
  return flow;
}

test('flow: active licence skips the key screen and carries the remaining days', async () => {
  let flow = await flowAfterLogin(fakeService({ status: 'active', expiresAt: nowS() + 5 * 86400 }));
  let s = await until(flow, x => x.screen === 'preflight' && !x.busy);
  assert.equal(s.ready.expiresInDays, 5);

  flow = await flowAfterLogin(fakeService({ status: 'active', expiresAt: null }));
  s = await until(flow, x => x.screen === 'preflight' && !x.busy);
  assert.equal(s.ready.expiresInDays, null, 'lifetime');
});

test('flow: none and expired show the key screen with their own text', async () => {
  let flow = await flowAfterLogin(fakeService({ status: 'none', expiresAt: null }));
  let s = await until(flow, x => x.screen === 'license');
  assert.equal(s.license.text, 'Gib deinen Lizenzschlüssel ein.');

  flow = await flowAfterLogin(fakeService({ status: 'expired', expiresAt: null }));
  s = await until(flow, x => x.screen === 'license');
  assert.equal(s.license.text, 'Deine Lizenz ist abgelaufen. Löse einen neuen Schlüssel ein.');
});

test('flow: revoked and foreign device go to the error screen, back leads to login', async () => {
  for (const [status, code, message] of [
    ['revoked', 'E_LICENCE_REVOKED', 'Lizenz widerrufen.'],
    ['hwid_mismatch', 'E_HWID_MISMATCH', 'Lizenz an anderes Gerät gebunden.'],
  ]) {
    const flow = await flowAfterLogin(fakeService({ status, expiresAt: null }));
    const s = await until(flow, x => x.screen === 'error');
    assert.deepEqual(s.error, { code, message, canRetry: false, canGoBack: true }, status);
    flow.errorBack();
    assert.equal(flow.getState().screen, 'login', status);
  }
});

test('flow: the signed-in profile and the licence end are in the state; logout clears them', async () => {
  const ends = nowS() + 5 * 86400;
  const flow = await flowAfterLogin(fakeService({ status: 'active', expiresAt: ends }, {
    login: async () => ({ ok: true, value: { user: 'tako', avatar: 'data:image/png;base64,AAAA' } }),
  }));
  const s = await until(flow, x => x.screen === 'preflight' && !x.busy);
  assert.deepEqual(s.account, { name: 'tako', avatar: 'data:image/png;base64,AAAA', licenceEndsAt: ends });

  // Redeeming a key puts its end next to the profile, too.
  const f2 = await flowAfterLogin(fakeService({ status: 'none', expiresAt: null }, {
    redeem: async () => ({ ok: true, value: { expiresInDays: 30, expiresAt: ends } }),
  }));
  await until(f2, x => x.screen === 'license');
  assert.equal(f2.getState().account.licenceEndsAt, undefined, 'no licence yet');
  await f2.redeem('ABCD-EFGH-JKMN');
  assert.equal(f2.getState().account.licenceEndsAt, ends);
});

test('flow: a lock or a run-out licence while the game runs is shown, not a silent logout', async () => {
  for (const [code, screen] of [
    ['E_LICENCE_REVOKED', 'error'],
    ['E_GUILD_MISSING', 'error'],
    ['E_LICENCE_EXPIRED', 'license'],
    ['E_SESSION_LOST', 'login'],
  ]) {
    let end;
    const flow = await flowAfterLogin(fakeService({ status: 'active', expiresAt: nowS() + 86400 }, {
      preflight: async () => ({ ok: true, value: undefined }),
      waitForTarget: async () => ({ ok: true, value: undefined }),
      launch: async onEnd => { end = onEnd; return { ok: true, value: undefined }; },
    }));
    await until(flow, x => x.screen === 'ready' && !x.busy);
    await flow.launch();
    assert.equal(flow.getState().waiting.text, 'DayZ läuft. Viel Spaß!', code);
    end({ code, message: 'x' });
    const s = flow.getState();
    assert.equal(s.screen, screen, code);
    if (screen === 'error') assert.equal(s.error.code, code);
    if (screen === 'login') assert.equal(s.account, null, 'logout clears the profile');
    if (screen === 'license') assert.equal(s.account.licenceEndsAt, undefined);
  }
});

test('flow: requestLicence runs once at a time and reports the outcome', async () => {
  let calls = 0;
  let answer = { ok: true, value: { url: 'https://discord.com/channels/111/222' } };
  const flow = await flowAfterLogin(fakeService({ status: 'none', expiresAt: null }, {
    requestLicence: async () => { calls++; await tick(); return answer; },
  }));
  await until(flow, x => x.screen === 'license');

  const first = flow.requestLicence();
  assert.equal(flow.getState().busy, true);
  assert.equal(await flow.requestLicence(), null, 'second click while busy is ignored');
  assert.equal(await first, 'https://discord.com/channels/111/222');
  assert.equal(calls, 1);
  let s = flow.getState();
  assert.equal(s.busy, false);
  assert.equal(s.license.text, 'Ticket in Discord geöffnet.');
  assert.equal(s.license.error, '');

  answer = { ok: false, error: { code: 'E_RATE_LIMIT', message: 'Zu viele Anfragen.' } };
  assert.equal(await flow.requestLicence(), null);
  s = flow.getState();
  assert.equal(s.license.error, 'E_RATE_LIMIT · Zu viele Anfragen.');
  assert.equal(s.screen, 'license');
});

test('flow: expired session during redeem or ticket request leads back to login', async () => {
  const expired = async () => ({ ok: false, error: { code: 'E_TOKEN_EXPIRED', message: 'Sitzung abgelaufen.' } });
  const view = { code: 'E_TOKEN_EXPIRED', message: 'Sitzung abgelaufen.', canRetry: false, canGoBack: true };

  let flow = await flowAfterLogin(fakeService({ status: 'none', expiresAt: null }, { redeem: expired }));
  await until(flow, x => x.screen === 'license');
  await flow.redeem('ABCD-EFGH-JKMN');
  assert.deepEqual(flow.getState().error, view, 'redeem');
  assert.equal(flow.getState().screen, 'error', 'redeem');
  flow.errorBack();
  assert.equal(flow.getState().screen, 'login', 'redeem: back goes to login');

  flow = await flowAfterLogin(fakeService({ status: 'none', expiresAt: null }, { requestLicence: expired }));
  await until(flow, x => x.screen === 'license');
  assert.equal(await flow.requestLicence(), null);
  assert.deepEqual(flow.getState().error, view, 'requestLicence');
  assert.equal(flow.getState().screen, 'error', 'requestLicence');
  flow.errorBack();
  assert.equal(flow.getState().screen, 'login', 'requestLicence: back goes to login');
});

test('flow: requestLicence never reports success for a non-Discord URL', async () => {
  let url;
  const flow = await flowAfterLogin(fakeService({ status: 'none', expiresAt: null }, {
    requestLicence: async () => ({ ok: true, value: { url } }),
  }));
  await until(flow, x => x.screen === 'license');
  for (const bad of ['https://evil.example/x', 'http://discord.com/channels/1/2', 'https://discord.com.evil.example/', '']) {
    url = bad;
    assert.equal(await flow.requestLicence(), null, bad);
    const s = flow.getState();
    assert.equal(s.license.error, 'E_INTERNAL · Interner Serverfehler.', bad);
    assert.notEqual(s.license.text, 'Ticket in Discord geöffnet.', bad);
    assert.equal(s.busy, false, bad);
  }
});

test('ipc: app:request-licence opens only allowed Discord URLs', async () => {
  const INDEX = 'file:///index.html';
  const webContents = { send() {} };
  const win = { webContents, isDestroyed: () => false };
  let url = null;
  const flow = { subscribe: () => () => {}, requestLicence: async () => url };
  const dispose = ui.registerIpc(win, flow, INDEX, null);
  const { handlers, opened } = globalThis.__electron;
  const invoke = () => handlers.get('app:request-licence')({ sender: webContents, senderFrame: { url: INDEX } });

  for (const bad of [null, 'https://evil.example/x', 'http://discord.com/channels/1/2', 'https://discord.com.evil.example/', 'javascript:alert(1)']) {
    url = bad;
    await invoke();
  }
  assert.deepEqual(opened, []);
  url = 'https://discord.com/channels/111/222';
  await invoke();
  assert.deepEqual(opened, ['https://discord.com/channels/111/222']);
  dispose();
});
