// Tickets: private threads from the Discord button or the launcher, closed by a button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createEnv, createCtx, loadModule, stubDiscord, testKeyPair } from './harness.mjs';

const BUYER = '222222222222222222';
const OTHER = '333333333333333333';
const STAFF = '444444444444444444';
const GUILD = '1560633581502599311';
const TOKEN = 'tok-' + 'y'.repeat(60);
const DAY = 86400;

// Discord fake: threads are created as thr-1, thr-2, ...; `gone` holds deleted thread ids.
// `override(method, path, body)` may return a response (or a promise of one) to replace the default.
function fakeDiscord(override = () => undefined) {
  let seq = 0;
  const gone = new Set();
  const stub = stubDiscord(async (method, path, body) => {
    const o = await override(method, path, body);
    if (o) return o;
    let m;
    if (method === 'POST' && path === '/channels/tickets-chan/threads') return { status: 201, json: { id: `thr-${++seq}`, type: 12 } };
    if (method === 'PUT' && /^\/channels\/thr-\d+\/thread-members\/\d+$/.test(path)) return { status: 204 };
    if (method === 'POST' && /^\/channels\/thr-\d+\/messages$/.test(path)) return { status: 200, json: { id: 'msg-1' } };
    if ((m = path.match(/^\/channels\/(thr-\d+)$/))) {
      if (gone.has(m[1]) || Number(m[1].slice(4)) > seq) return { status: 404, json: { message: 'Unknown Channel', code: 10003 } };
      if (method === 'GET') return { status: 200, json: { id: m[1], type: 12 } };
      if (method === 'PATCH') return { status: 200, json: { id: m[1], type: 12, thread_metadata: body } };
      if (method === 'DELETE') { gone.add(m[1]); return { status: 200, json: { id: m[1] } }; }
    }
    if (method === 'PATCH' && path.startsWith('/webhooks/')) return { status: 200, json: { id: 'orig' } };
    // Membership read with the user's own token (POST /tickets).
    if (method === 'GET' && /^\/users\/@me\/guilds\/\d+\/member$/.test(path)) return { status: 200, json: { roles: [], user: { id: BUYER } } };
    return { status: 500, json: { message: `unexpected ${method} ${path}` } };
  });
  return { ...stub, gone, threadCalls: () => stub.calls.filter(c => c.method === 'POST' && c.path.endsWith('/threads')) };
}

async function setup(envOverrides = {}) {
  const env = createEnv(envOverrides);
  const tickets = await loadModule('src/lib/tickets.ts');
  const nowS = Math.floor(Date.now() / 1000);
  const open = (o = {}) => tickets.openTicket(env, {
    discordId: BUYER, username: 'buyer', kind: 'lizenz', source: 'discord', now: nowS, ...o,
  });
  const close = (o = {}) => tickets.closeTicket(env, {
    threadId: 'thr-1', actorId: BUYER, actorRoles: [], now: nowS, ...o,
  });
  const rows = async () => (await env.DB.prepare('SELECT * FROM tickets ORDER BY id').all()).results;
  const openRows = async () => (await rows()).filter(r => r.closed_at === null);
  const audit = async (action) => (await env.DB.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id')
    .bind(action).all()).results.map(r => ({ ...r, meta: JSON.parse(r.meta) }));
  return { env, tickets, nowS, open, close, rows, openRows, audit };
}

const url = (thread) => `https://discord.com/channels/${GUILD}/${thread}`;

// Collects console.error output; restore() puts the original back and returns the lines.
function captureErrors() {
  const lines = [];
  const original = console.error;
  console.error = (...a) => lines.push(a.map(String).join(' '));
  return { lines, restore() { console.error = original; return lines; } };
}

// ---- openTicket ------------------------------------------------------------------------------

test('opens private thread and adds user', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    const r = await t.open({ username: 'Buyer.One_' });
    assert.deepEqual(r, { ok: true, url: url('thr-1'), created: true });

    assert.deepEqual(d.calls.map(c => `${c.method} ${c.path}`), [
      'POST /channels/tickets-chan/threads',
      `PUT /channels/thr-1/thread-members/${BUYER}`,
      'POST /channels/thr-1/messages',
    ]);
    const thread = d.calls[0].body;
    assert.equal(thread.type, 12);
    assert.equal(thread.invitable, false);
    assert.equal(thread.auto_archive_duration, 10080);
    assert.equal(thread.name, 'license-buyer-one');

    const msg = d.calls[2].body;
    assert.match(msg.content, /<@&team-role>/);
    assert.match(msg.content, /<@&admin-role>/);
    assert.match(msg.content, new RegExp(`\\*\\*Buy a license\\*\\* for <@${BUYER}>`));
    assert.match(msg.content, /1 Day, 3 Days, 1 Week, 1 Month, Lifetime/);
    assert.match(msg.content, /the button below closes the ticket/);
    assert.deepEqual([...msg.allowed_mentions.roles].sort(), ['admin-role', 'team-role']);
    assert.deepEqual(msg.allowed_mentions.users, [BUYER]);
    const buttons = msg.components.flatMap(row => row.components);
    assert.deepEqual(buttons.map(b => [b.custom_id, b.label]), [['ticket:close', 'Close ticket']]);

    const [row] = await t.rows();
    assert.equal(row.thread_id, 'thr-1');
    assert.equal(row.discord_id, BUYER);
    assert.equal(row.kind, 'lizenz');
    assert.equal(row.source, 'discord');
    assert.equal(row.created_at, t.nowS);
    assert.equal(row.closed_at, null);

    const [a] = await t.audit('ticket_open');
    assert.equal(a.discord_id, BUYER);
    assert.deepEqual(a.meta, { kind: 'lizenz', source: 'discord', thread_id: 'thr-1' });
  } finally { d.restore(); }
});

test('thread name: lowercase, only [a-z0-9-], at most 100 characters, falls back to the id', async () => {
  const { tickets } = await setup();
  assert.equal(tickets.threadName('support', '__Ä.B--c__', BUYER), 'support-b-c');
  assert.equal(tickets.threadName('lizenz', '...', BUYER), `license-${BUYER}`);
  assert.equal(tickets.threadName('lizenz', '', BUYER), `license-${BUYER}`);
  const long = tickets.threadName('lizenz', 'x'.repeat(98) + '-yyy', BUYER);
  assert.equal(long.length <= 100, true);
  assert.match(long, /^license-x+$/);
});

test('kinds are separate; same kind again reuses the open ticket', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    const a = await t.open({ kind: 'lizenz' });
    const b = await t.open({ kind: 'support' });
    assert.deepEqual(a, { ok: true, url: url('thr-1'), created: true });
    assert.deepEqual(b, { ok: true, url: url('thr-2'), created: true });
    assert.equal(d.calls[3].body.name, 'support-buyer');
    assert.equal((await t.openRows()).length, 2);

    const again = await t.open({ kind: 'lizenz' });
    assert.deepEqual(again, { ok: true, url: url('thr-1'), created: false });
    assert.equal(d.threadCalls().length, 2);
    assert.deepEqual(d.calls.at(-1), { method: 'GET', path: '/channels/thr-1', body: null });
    assert.equal((await t.audit('ticket_open')).length, 2);
  } finally { d.restore(); }
});

test('concurrent open -> one thread', async () => {
  const t = await setup();
  // Slow thread creation, so the second call finds the half-created ticket.
  const d = fakeDiscord(async (method, path) => {
    if (method === 'POST' && path.endsWith('/threads')) await new Promise(r => setTimeout(r, 50));
  });
  try {
    const [a, b] = await Promise.all([t.open(), t.open()]);
    assert.equal(d.threadCalls().length, 1);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(a.url, url('thr-1'));
    assert.equal(b.url, url('thr-1'));
    assert.deepEqual([a.created, b.created].sort(), [false, true]);
    assert.equal((await t.rows()).length, 1);
    // The second call waited for the first one's thread instead of checking a finished ticket.
    assert.equal(d.calls.filter(c => c.method === 'GET').length, 0);
  } finally { d.restore(); }
});

test('deleted thread is replaced', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    await t.open();
    d.gone.add('thr-1');
    const later = t.nowS + 60;
    const r = await t.open({ now: later });
    assert.deepEqual(r, { ok: true, url: url('thr-2'), created: true });
    const [old, fresh] = await t.rows();
    assert.equal(old.thread_id, 'thr-1');
    assert.equal(old.closed_at, later);
    assert.equal(fresh.thread_id, 'thr-2');
    assert.equal(fresh.closed_at, null);
    assert.deepEqual(d.calls.slice(3).map(c => `${c.method} ${c.path}`), [
      'GET /channels/thr-1',
      'POST /channels/tickets-chan/threads',
      `PUT /channels/thr-2/thread-members/${BUYER}`,
      'POST /channels/thr-2/messages',
    ]);
  } finally { d.restore(); }
});

test('existence check failing for a reason not about the thread (5xx, 429, 401, network) -> E_INTERNAL, ticket kept', async () => {
  const t = await setup();
  let fail = null;
  const d = fakeDiscord((method) => {
    if (method !== 'GET' || !fail) return undefined;
    if (fail === 'network') throw new TypeError('network down');
    return { status: fail, json: {} };
  });
  const log = captureErrors();
  try {
    await t.open();
    for (const f of [503, 429, 401, 'network']) {
      fail = f;
      assert.deepEqual(await t.open(), { ok: false, code: 'E_INTERNAL' }, String(f));
    }
    assert.equal(d.threadCalls().length, 1);
    assert.equal((await t.openRows()).length, 1);
    // Once Discord answers again, the same ticket is handed out.
    fail = null;
    assert.deepEqual(await t.open(), { ok: true, url: url('thr-1'), created: false });
    assert.deepEqual(log.restore(), [
      'ticket: thread check failed (503)',
      'ticket: thread check failed (429)',
      'ticket: thread check failed (401)',
      'ticket: thread check failed (TypeError)',
    ]);
  } finally { log.restore(); d.restore(); }
});

test('existence check: 403 (bot cannot reach the thread) closes the ticket and creates a new one', async () => {
  const t = await setup();
  const d = fakeDiscord((method, path) =>
    (method === 'GET' && path === '/channels/thr-1' ? { status: 403, json: { code: 50001 } } : undefined));
  const log = captureErrors();
  try {
    await t.open();
    const later = t.nowS + 60;
    assert.deepEqual(await t.open({ now: later }), { ok: true, url: url('thr-2'), created: true });
    const [old, fresh] = await t.rows();
    assert.equal(old.closed_at, later);
    assert.equal(fresh.closed_at, null);
    // Next time the new thread is checked and handed out; nothing loops.
    assert.deepEqual(await t.open({ now: later + 1 }), { ok: true, url: url('thr-2'), created: false });
    assert.deepEqual(log.restore(), ['ticket: thread unreachable (403), replacing it']);
  } finally { log.restore(); d.restore(); }
});

test('locked thread (locked by hand) is not handed out: ticket closed, new thread created', async () => {
  const t = await setup();
  let locked = false;
  const d = fakeDiscord((method, path) => (locked && method === 'GET' && path === '/channels/thr-1'
    ? { status: 200, json: { id: 'thr-1', type: 12, thread_metadata: { archived: true, locked: true } } }
    : undefined));
  try {
    await t.open();
    locked = true;
    const later = t.nowS + 60;
    assert.deepEqual(await t.open({ now: later }), { ok: true, url: url('thr-2'), created: true });
    const [old, fresh] = await t.rows();
    assert.equal(old.thread_id, 'thr-1');
    assert.equal(old.closed_at, later);
    assert.equal(fresh.thread_id, 'thr-2');
    assert.equal(fresh.closed_at, null);
    assert.deepEqual(d.calls.slice(3).map(c => `${c.method} ${c.path}`), [
      'GET /channels/thr-1',
      'POST /channels/tickets-chan/threads',
      `PUT /channels/thr-2/thread-members/${BUYER}`,
      'POST /channels/thr-2/messages',
    ]);
  } finally { d.restore(); }
});

test('archived but unlocked thread is still handed out (a new message unarchives it)', async () => {
  const t = await setup();
  const d = fakeDiscord((method, path) => (method === 'GET' && path === '/channels/thr-1'
    ? { status: 200, json: { id: 'thr-1', type: 12, thread_metadata: { archived: true, locked: false } } }
    : undefined));
  try {
    await t.open();
    assert.deepEqual(await t.open(), { ok: true, url: url('thr-1'), created: false });
    assert.equal(d.threadCalls().length, 1);
  } finally { d.restore(); }
});

test('stale half-created ticket (no thread after 60 s) is closed and replaced', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    await t.env.DB.prepare(
      "INSERT INTO tickets (thread_id, discord_id, kind, source, created_at) VALUES (NULL, ?, 'lizenz', 'discord', ?)",
    ).bind(BUYER, t.nowS - 61).run();
    const r = await t.open();
    assert.deepEqual(r, { ok: true, url: url('thr-1'), created: true });
    const [stale, fresh] = await t.rows();
    assert.equal(stale.closed_at, t.nowS);
    assert.equal(fresh.thread_id, 'thr-1');
  } finally { d.restore(); }
});

test('daily limit: 3 new tickets per account and day; reuse does not count', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    for (let i = 1; i <= 3; i++) {
      assert.equal((await t.open()).created, true);
      assert.equal(await t.close({ threadId: `thr-${i}` }), 'closed');
    }
    const before = d.calls.length;
    assert.deepEqual(await t.open(), { ok: false, code: 'E_RATE_LIMIT' });
    assert.deepEqual(await t.open({ kind: 'support' }), { ok: false, code: 'E_RATE_LIMIT' });
    assert.equal(d.calls.length, before, 'no Discord call once the limit is reached');
    assert.equal((await t.rows()).length, 3);

    // Older than a day no longer counts.
    const r = await t.open({ now: t.nowS + DAY });
    assert.deepEqual(r, { ok: true, url: url('thr-4'), created: true });
  } finally { d.restore(); }
});

test('daily limit: an open ticket is still handed out at the limit', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    await t.open({ kind: 'support' });
    await t.close({ threadId: 'thr-1' });
    await t.open({ kind: 'support' });
    await t.close({ threadId: 'thr-2' });
    await t.open({ kind: 'lizenz' });                       // third, stays open
    assert.deepEqual(await t.open({ kind: 'lizenz' }), { ok: true, url: url('thr-3'), created: false });
    assert.deepEqual(await t.open({ kind: 'support' }), { ok: false, code: 'E_RATE_LIMIT' });
  } finally { d.restore(); }
});

test('discord failure leaves no open row', async () => {
  const t = await setup();
  let mode = 'threads-403';
  const d = fakeDiscord((method, path) => {
    if (mode === 'threads-403' && path.endsWith('/threads')) return { status: 403, json: { code: 50013 } };
    if (mode === 'member-500' && method === 'PUT') return { status: 500, json: {} };
    if (mode === 'network' && method === 'POST' && path.endsWith('/messages')) throw new TypeError('network down');
    return undefined;
  });
  const log = captureErrors();
  try {
    assert.deepEqual(await t.open(), { ok: false, code: 'E_INTERNAL' });
    assert.deepEqual(await t.rows(), []);

    // Thread created, adding the user fails: no row, the orphaned thread is deleted.
    mode = 'member-500';
    assert.deepEqual(await t.open(), { ok: false, code: 'E_INTERNAL' });
    assert.deepEqual(await t.rows(), []);
    assert.deepEqual(d.calls.at(-1), { method: 'DELETE', path: '/channels/thr-1', body: null });

    // A thrown network error is handled the same way.
    mode = 'network';
    assert.deepEqual(await t.open(), { ok: false, code: 'E_INTERNAL' });
    assert.deepEqual(await t.rows(), []);

    // Failed attempts do not count against the daily limit, and nothing was audited.
    mode = 'ok';
    assert.equal((await t.open()).created, true);
    assert.equal((await t.audit('ticket_open')).length, 1);
    assert.deepEqual(log.restore(), [
      'ticket: create thread failed (403)',
      'ticket: add member failed (500)',
      'ticket: first message failed (TypeError)',
    ]);
  } finally { log.restore(); d.restore(); }
});

test('not set up: empty TICKET_CHANNEL_ID or TEAM_ROLE_ID -> E_INTERNAL without Discord calls', async () => {
  for (const missing of ['TICKET_CHANNEL_ID', 'TEAM_ROLE_ID']) {
    const t = await setup({ [missing]: '' });
    const d = fakeDiscord();
    try {
      assert.deepEqual(await t.open(), { ok: false, code: 'E_INTERNAL' });
      assert.equal(d.calls.length, 0);
      assert.deepEqual(await t.rows(), []);
    } finally { d.restore(); }
  }
});

// ---- closeTicket -----------------------------------------------------------------------------

test('close: owner, Team and Admin may close (archive + lock); a stranger may not', async () => {
  const cases = [
    { who: 'owner', actorId: BUYER, actorRoles: [] },
    { who: 'team', actorId: STAFF, actorRoles: ['team-role'] },
    { who: 'admin', actorId: STAFF, actorRoles: ['other', 'admin-role'] },
  ];
  for (const c of cases) {
    const t = await setup();
    const d = fakeDiscord();
    try {
      await t.open();
      assert.equal(await t.close({ actorId: OTHER, actorRoles: ['some-role'] }), 'forbidden', c.who);
      assert.equal(d.calls.some(x => x.method === 'PATCH'), false);
      assert.equal((await t.openRows()).length, 1);

      assert.equal(await t.close({ actorId: c.actorId, actorRoles: c.actorRoles }), 'closed', c.who);
      assert.deepEqual(d.calls.at(-1), { method: 'PATCH', path: '/channels/thr-1', body: { archived: true, locked: true } });
      const [row] = await t.rows();
      assert.equal(row.closed_at, t.nowS);
      const [a] = await t.audit('ticket_close');
      assert.equal(a.discord_id, BUYER);
      assert.deepEqual(a.meta, { thread_id: 'thr-1', actor: c.actorId });

      // Closed now: further clicks find no open ticket.
      assert.equal(await t.close({ actorId: c.actorId, actorRoles: c.actorRoles }), 'unknown');
    } finally { d.restore(); }
  }
});

test('close: unknown thread -> unknown; archive failure throws and leaves the ticket open', async () => {
  const t = await setup();
  let fail = false;
  const d = fakeDiscord((method) => (fail && method === 'PATCH' ? { status: 403, json: { code: 50013 } } : undefined));
  try {
    assert.equal(await t.close({ threadId: 'thr-9' }), 'unknown');
    await t.open();
    fail = true;
    await assert.rejects(t.close());
    assert.equal((await t.openRows()).length, 1);
    assert.equal((await t.audit('ticket_close')).length, 0);
  } finally { d.restore(); }
});

// Discord refuses to modify an archived thread unless the same request sets archived: false.
function archivedThread() {
  const state = { archived: true, locked: false };
  return {
    state,
    override(method, path, body) {
      if (method !== 'PATCH' || path !== '/channels/thr-1') return undefined;
      if (state.archived && body.archived !== false) return { status: 400, json: { code: 50083, message: 'Thread is archived' } };
      Object.assign(state, body);
      return { status: 200, json: { id: 'thr-1', type: 12, thread_metadata: { ...state } } };
    },
  };
}

test('close: archived thread (7 days idle) is unarchived first, then archived and locked', async () => {
  const t = await setup();
  const thread = archivedThread();
  const d = fakeDiscord((...a) => thread.override(...a));
  try {
    await t.open();
    assert.equal(await t.close(), 'closed');
    assert.deepEqual(d.calls.filter(c => c.method === 'PATCH').map(c => c.body), [
      { archived: true, locked: true },
      { archived: false },
      { archived: true, locked: true },
    ]);
    assert.deepEqual(thread.state, { archived: true, locked: true });
    assert.equal((await t.openRows()).length, 0);
    assert.equal((await t.audit('ticket_close')).length, 1);
  } finally { d.restore(); }
});

test('close: archived thread deleted meanwhile (404 on unarchive) -> record closed', async () => {
  const t = await setup();
  const thread = archivedThread();
  const d = fakeDiscord((method, path, body) => {
    if (method === 'PATCH' && body?.archived === false) return { status: 404, json: { code: 10003 } };
    return thread.override(method, path, body);
  });
  try {
    await t.open();
    assert.equal(await t.close(), 'closed');
    assert.equal((await t.openRows()).length, 0);
  } finally { d.restore(); }
});

test('close: unarchive refused -> throws, ticket stays open', async () => {
  const t = await setup();
  const thread = archivedThread();
  const d = fakeDiscord((method, path, body) => {
    if (method === 'PATCH' && body?.archived === false) return { status: 403, json: { code: 50013 } };
    return thread.override(method, path, body);
  });
  try {
    await t.open();
    await assert.rejects(t.close());
    assert.equal((await t.openRows()).length, 1);
    assert.equal((await t.audit('ticket_close')).length, 0);
  } finally { d.restore(); }
});

// ---- POST /tickets ---------------------------------------------------------------------------

async function launcher(t) {
  const worker = (await loadModule('src/index.ts')).default;
  await t.env.DB.prepare('INSERT INTO users (discord_id, username, avatar) VALUES (?, ?, NULL)').bind(BUYER, 'Launcher.User').run();
  await t.env.DB.prepare(`
    INSERT INTO sessions (token_hash, discord_id, discord_access_token, discord_refresh_token,
                          discord_token_expires_at, expires_at, hwid, created_at)
    VALUES (?, ?, 'acc', 'ref', ?, ?, NULL, ?)
  `).bind(createHash('sha256').update(TOKEN).digest('hex'), BUYER, t.nowS + 3600, t.nowS + 900, t.nowS - 100).run();
  return (token, hwid = 'c'.repeat(64)) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (hwid) headers['x-hwid'] = hwid;
    return worker.fetch(new Request('https://w.test/tickets', { method: 'POST', headers }), t.env, createCtx());
  };
}

test('POST /tickets: non-member -> E_GUILD_MISSING without a thread; other device -> E_HWID_MISMATCH', async () => {
  const t = await setup();
  const d = fakeDiscord((method, path) => /\/users\/@me\/guilds\//.test(path)
    ? { status: 404, json: { message: 'Unknown Guild', code: 10004 } } : undefined);
  try {
    const post = await launcher(t);
    const r = await post(TOKEN);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error.code, 'E_GUILD_MISSING');
    assert.equal(d.threadCalls().length, 0);
    // The session is now bound to the first device; a second one is refused.
    const other = await post(TOKEN, 'd'.repeat(64));
    assert.equal((await other.json()).error.code, 'E_HWID_MISMATCH');
    const noHwid = await post(TOKEN, null);
    assert.equal((await noHwid.json()).error.code, 'E_HWID_MISMATCH');
  } finally { d.restore(); }
});

test('POST /tickets without session -> E_TOKEN_EXPIRED; with session -> { ok, url }', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    const post = await launcher(t);
    const r1 = await post('nope');
    assert.equal(r1.status, 401);
    assert.equal((await r1.json()).error.code, 'E_TOKEN_EXPIRED');
    assert.equal(d.calls.length, 0);

    const r2 = await post(TOKEN);
    assert.equal(r2.status, 200);
    assert.deepEqual(await r2.json(), { ok: true, url: url('thr-1') });
    assert.equal(d.threadCalls()[0].body.name, 'license-launcher-user');
    const [row] = await t.rows();
    assert.equal(row.kind, 'lizenz');
    assert.equal(row.source, 'launcher');

    // Again: the open ticket's link, no new thread.
    const r3 = await post(TOKEN);
    assert.deepEqual(await r3.json(), { ok: true, url: url('thr-1') });
    assert.equal(d.threadCalls().length, 1);
  } finally { d.restore(); }
});

test('POST /tickets at the daily limit -> E_RATE_LIMIT', async () => {
  const t = await setup();
  const d = fakeDiscord();
  try {
    const post = await launcher(t);
    for (let i = 1; i <= 3; i++) {
      await t.open({ kind: 'support' });
      await t.close({ threadId: `thr-${i}` });
    }
    const r = await post(TOKEN);
    assert.equal(r.status, 429);
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.error.code, 'E_RATE_LIMIT');
  } finally { d.restore(); }
});

// ---- buttons ---------------------------------------------------------------------------------

async function buttons(envOverrides = {}) {
  const t = await setup(envOverrides);
  const ctx = createCtx();
  const worker = (await loadModule('src/index.ts')).default;
  const kp = await testKeyPair();
  const click = async (customId, { userId = BUYER, roles = [], channelId = 'tickets-chan', member = true } = {}) => {
    const who = member
      ? { member: { user: { id: userId, username: 'Click.User' }, roles } }
      : { user: { id: userId, username: 'Click.User' } };
    const payload = {
      type: 3, id: 'int-2', token: 'int-token', application_id: 'app-id', guild_id: GUILD, channel_id: channelId,
      data: { custom_id: customId, component_type: 2 }, ...who,
    };
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const r = await worker.fetch(new Request('https://w.test/interactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signature-ed25519': await kp.sign(timestamp, body), 'x-signature-timestamp': timestamp },
      body,
    }), t.env, ctx);
    assert.equal(r.status, 200);
    return r.json();
  };
  const edits = (d) => d.calls.filter(c => c.method === 'PATCH' && c.path.startsWith('/webhooks/'));
  return { ...t, ctx, click, edits };
}

const EDIT_PATH = '/webhooks/app-id/int-token/messages/@original';

function assertDeferred(j) {
  assert.equal(j.type, 5);
  assert.equal(j.data.flags, 64);
}

test('ticket:open shows an ephemeral choice of kind', async () => {
  const t = await buttons();
  const d = fakeDiscord();
  try {
    const j = await t.click('ticket:open');
    assert.equal(j.type, 4);
    assert.equal(j.data.flags, 64);
    const btns = j.data.components.flatMap(row => row.components);
    assert.deepEqual(btns.map(b => [b.custom_id, b.label]), [
      ['ticket:new:lizenz', 'Buy a license'],
      ['ticket:new:support', 'Support'],
    ]);
    assert.equal(d.calls.length, 0);
  } finally { d.restore(); }
});

test('ticket:new:lizenz -> deferred ephemeral reply, then @original edited with the link', async () => {
  const t = await buttons();
  const d = fakeDiscord();
  try {
    const j = await t.click('ticket:new:lizenz');
    assertDeferred(j);
    await t.ctx.flush();
    assert.equal(d.calls[0].body.name, 'license-click-user');
    const [edit] = t.edits(d);
    assert.equal(edit.path, EDIT_PATH);
    assert.equal(edit.body.content, `Your ticket is open: ${url('thr-1')}`);
    assert.deepEqual(edit.body.allowed_mentions, { parse: [] });
    const [row] = await t.rows();
    assert.equal(row.source, 'discord');

    // Second click: the existing ticket's link.
    assertDeferred(await t.click('ticket:new:lizenz'));
    await t.ctx.flush();
    assert.equal(t.edits(d)[1].body.content, `You already have an open ticket: ${url('thr-1')}`);
    assert.equal(d.threadCalls().length, 1);

    // Other kind: its own ticket.
    assertDeferred(await t.click('ticket:new:support'));
    await t.ctx.flush();
    assert.match(t.edits(d)[2].body.content, new RegExp(url('thr-2')));
  } finally { d.restore(); }
});

test('ticket:new:* at the daily limit -> E_RATE_LIMIT text', async () => {
  const t = await buttons();
  const d = fakeDiscord();
  try {
    for (let i = 1; i <= 3; i++) {
      await t.open();
      await t.close({ threadId: `thr-${i}` });
    }
    assertDeferred(await t.click('ticket:new:support'));
    await t.ctx.flush();
    assert.match(t.edits(d)[0].body.content, /^Too many requests\. You can open at most 3 new tickets per day\./);
  } finally { d.restore(); }
});

test('ticket:new:* when tickets are not set up -> says so, no Discord call', async () => {
  const t = await buttons({ TICKET_CHANNEL_ID: '' });
  const d = fakeDiscord();
  try {
    const j = await t.click('ticket:new:lizenz');
    assert.equal(j.type, 4);
    assert.equal(j.data.flags, 64);
    assert.equal(j.data.content, 'Tickets are not set up yet. Please ping an admin.');
    await t.ctx.flush();
    assert.equal(d.calls.length, 0);
  } finally { d.restore(); }
});

test('ticket:new:* error inside waitUntil: logged without secrets, reply edited, no rejection', async () => {
  const t = await buttons();
  const d = fakeDiscord();
  const log = captureErrors();
  const origPrepare = t.env.DB.prepare;
  t.env.DB.prepare = (sql) => { if (/INSERT[\s\S]*tickets/.test(sql)) throw new Error('D1 down'); return origPrepare(sql); };
  try {
    assertDeferred(await t.click('ticket:new:lizenz'));
    await t.ctx.flush();
    const [edit] = t.edits(d);
    assert.equal(edit.path, EDIT_PATH);
    assert.match(edit.body.content, /try again/);
    const logged = log.restore();
    assert.ok(logged.length > 0);
    for (const line of logged) {
      assert.equal(line.includes('int-token'), false);
      assert.equal(line.includes('bot-test'), false);
      assert.equal(line.includes('D1 down'), false);
    }
  } finally {
    log.restore();
    t.env.DB.prepare = origPrepare;
    d.restore();
  }
});

test('ticket:close -> deferred; owner closes, stranger gets a permission refusal, unknown thread', async () => {
  const t = await buttons();
  const d = fakeDiscord();
  try {
    await t.open();

    assertDeferred(await t.click('ticket:close', { userId: OTHER, roles: [], channelId: 'thr-1' }));
    await t.ctx.flush();
    assert.equal(t.edits(d)[0].body.content, "You don't have permission to close this ticket.");
    assert.equal((await t.openRows()).length, 1);

    assertDeferred(await t.click('ticket:close', { userId: STAFF, roles: ['team-role'], channelId: 'thr-1' }));
    await t.ctx.flush();
    assert.equal(t.edits(d)[1].body.content, 'Ticket closed.');
    assert.ok(d.calls.some(c => c.method === 'PATCH' && c.path === '/channels/thr-1' && c.body.archived && c.body.locked));
    assert.equal((await t.openRows()).length, 0);

    assertDeferred(await t.click('ticket:close', { userId: BUYER, channelId: 'thr-1' }));
    await t.ctx.flush();
    assert.equal(t.edits(d)[2].body.content, 'Ticket not found.');
  } finally { d.restore(); }
});

test('ticket:close: archive failure -> generic failure text, ticket stays open', async () => {
  const t = await buttons();
  const d = fakeDiscord((method, path) => (method === 'PATCH' && path === '/channels/thr-1' ? { status: 500, json: {} } : undefined));
  const log = captureErrors();
  try {
    await t.open();
    assertDeferred(await t.click('ticket:close', { userId: BUYER, channelId: 'thr-1' }));
    await t.ctx.flush();
    assert.match(t.edits(d)[0].body.content, /try again/);
    assert.equal((await t.openRows()).length, 1);
    assert.deepEqual(log.restore(), ['ticket button failed (Error)']);
  } finally { log.restore(); d.restore(); }
});

test('ticket buttons outside the server and unknown buttons', async () => {
  const t = await buttons();
  const d = fakeDiscord();
  try {
    const dm = await t.click('ticket:new:lizenz', { member: false });
    assert.equal(dm.type, 4);
    assert.equal(dm.data.flags, 64);
    assert.match(dm.data.content, /only work on the server/);
    const unknown = await t.click('something:else');
    assert.equal(unknown.data.content, 'Unknown action.');
    await t.ctx.flush();
    assert.equal(d.calls.length, 0);
  } finally { d.restore(); }
});
