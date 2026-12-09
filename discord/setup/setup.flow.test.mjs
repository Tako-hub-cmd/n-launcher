// End-to-end run of setup.mjs against an in-memory Discord: plan, apply, second apply,
// rollback. No network. node --test discord/setup/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMOJI_NAMES } from './lib.mjs';

const GUILD = '1560633581502599311';
const ADMIN = '1570896411468243171';
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function fakeDiscord() {
  let seq = 1000;
  const id = () => String(++seq);
  const s = {
    guild: {
      id: GUILD, name: 'Nexus', premium_tier: 2, features: ['BANNER', 'INVITE_SPLASH', 'ROLE_ICONS'],
      icon: 'oldiconhash', banner: null, splash: null,
      roles: [
        { id: GUILD, name: '@everyone', position: 0, permissions: '0' },
        { id: ADMIN, name: 'Admin', position: 5, permissions: '0', icon: null, unicode_emoji: null },
        { id: '201', name: 'Team', position: 4, permissions: '0', icon: null, unicode_emoji: '🛡️' },
        { id: '202', name: 'Tester', position: 3, permissions: '0', icon: null, unicode_emoji: null },
        { id: '299', name: 'Bot', position: 10, permissions: String(1n << 3n) },
      ],
    },
    channels: [
      { id: '301', name: 'error-logs', type: 0, position: 0, topic: null },
      { id: '302', name: 'regeln', type: 0, position: 1, topic: 'Bitte lesen' },
      { id: '303', name: 'faq', type: 0, position: 2, topic: null },
      { id: '304', name: 'fehlercodes', type: 0, position: 3, topic: null },
      { id: '305', name: 'tickets', type: 0, position: 4, topic: null },
      { id: '306', name: 'download', type: 0, position: 5, topic: null },
      { id: '307', name: 'general', type: 0, position: 6, topic: 'Plaudern' },
    ],
    emojis: [],
    stickers: [],
    messages: {},
    pins: {},
    calls: [],
    // 429 on the first emoji POST, 503 on the first guild PATCH; nx_ok is created but its
    // response comes back as 502; the first #fehlercodes message is created but the
    // connection drops before the response.
    flaky: { 429: 1, 503: 1, lostEmoji: 'nx_ok', lostMessage: '304' },
  };
  const json = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  async function fetch(url, init = {}) {
    const method = init.method ?? 'GET';
    if (url.startsWith('https://cdn.discordapp.com/')) return new Response(PNG, { status: 200 });
    const path = url.replace('https://discord.com/api/v10', '').split('?')[0];
    s.calls.push(`${method} ${path}`);
    assert.ok(!/[^\x20-\x7e]/.test(init.headers?.['X-Audit-Log-Reason'] ?? ''), 'audit reason must be ASCII');
    if (method === 'POST' && path.endsWith('/emojis') && s.flaky[429]) { s.flaky[429]--; return json({ retry_after: 0.01 }, 429); }
    if (method === 'PATCH' && path === `/guilds/${GUILD}` && s.flaky[503]) { s.flaky[503]--; return json({}, 503); }
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    let m;
    if (method === 'GET' && path === `/guilds/${GUILD}`) return json(s.guild);
    if (method === 'PATCH' && path === `/guilds/${GUILD}`) { for (const k of Object.keys(body)) s.guild[k] = body[k] ? `set:${body[k].length}` : null; return json(s.guild); }
    if (path === '/users/@me') return json({ id: 'bot', username: 'NexusBot' });
    if (path === `/guilds/${GUILD}/members/bot`) return json({ roles: ['299'] });
    if (method === 'GET' && path === `/guilds/${GUILD}/channels`) return json(s.channels);
    if (method === 'GET' && path === `/guilds/${GUILD}/emojis`) return json(s.emojis);
    if (method === 'GET' && path === `/guilds/${GUILD}/stickers`) return json(s.stickers);
    if (method === 'POST' && path === `/guilds/${GUILD}/emojis`) {
      const e = { id: id(), name: body.name, animated: false }; s.emojis.push(e);
      if (s.flaky.lostEmoji === body.name) { s.flaky.lostEmoji = null; return json({ message: 'Bad Gateway' }, 502); }
      return json(e);
    }
    if (method === 'POST' && path === `/guilds/${GUILD}/stickers`) {
      const e = { id: id(), name: init.body.get('name'), description: init.body.get('description'), tags: init.body.get('tags') };
      s.stickers.push(e); return json(e);
    }
    if ((m = path.match(/^\/guilds\/\d+\/(emojis|stickers)\/(\d+)$/)) && method === 'DELETE') {
      s[m[1]] = s[m[1]].filter((x) => x.id !== m[2]); return json(null, 204);
    }
    if ((m = path.match(/^\/guilds\/\d+\/roles\/(\d+)$/))) { const r = s.guild.roles.find((x) => x.id === m[1]); Object.assign(r, body); return json(r); }
    if ((m = path.match(/^\/channels\/(\d+)$/)) && method === 'PATCH') { const c = s.channels.find((x) => x.id === m[1]); c.topic = body.topic; return json(c); }
    if ((m = path.match(/^\/channels\/(\d+)\/messages$/))) {
      const list = (s.messages[m[1]] ??= []);
      if (method === 'GET') return json([...list].reverse());
      const msg = { id: id(), content: body.content, components: body.components, author: { id: 'bot' } }; list.push(msg);
      if (s.flaky.lostMessage === m[1]) { s.flaky.lostMessage = null; throw new TypeError('fetch failed'); }
      return json(msg);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
      const list = (s.messages[m[1]] ??= []);
      const msg = list.find((x) => x.id === m[2]);
      if (!msg) return json({ message: 'Unknown Message' }, 404);
      if (method === 'PATCH') { msg.content = body.content; msg.components = body.components; return json(msg); }
      s.messages[m[1]] = list.filter((x) => x.id !== m[2]); return json(null, 204);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/pins\/(\d+)$/)) && method === 'PUT') { s.pins[m[1]] = m[2]; return json(null, 204); }
    throw new Error(`unhandled ${method} ${path}`);
  }
  return { s, fetch };
}

test('plan, apply, re-apply and rollback against a fake server', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'nexus-setup-'));
  process.env.NEXUS_SETUP_STATE_DIR = stateDir;
  process.env.DISCORD_BOT_TOKEN = 'test-token';
  delete process.env.GUILD_ID;
  const { s, fetch } = fakeDiscord();
  globalThis.fetch = fetch;
  const realExit = process.exit;
  process.exit = (code) => { throw new Error(`exit ${code}`); };
  const log = console.log;
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  const { main } = await import('./setup.mjs');
  const run = async (...argv) => { process.argv = ['node', 'setup.mjs', ...argv]; out.length = 0; await main(); return out.join('\n'); };

  try {
    // 1. Plan changes nothing; the preview shows the real message form.
    const plan = await run('--post', '--show-content');
    assert.ok(!s.calls.some((c) => !c.startsWith('GET')), 'plan must only read');
    assert.match(plan, /fehlercodes\s+#fehlercodes \(304\)/);
    assert.match(plan, /Thema #regeln → nx_rules/);
    assert.match(plan, /<:nx_faq:0> \*\*Häufige Fragen\*\*/);
    assert.doesNotMatch(plan, /(^|[^<]):nx_[a-z]+:(?!\d)/m, 'no bare :shortcode: in the preview');
    assert.match(plan, /\n-# faq 1\/\d/);

    // 2. Apply everything.
    await run('--post', '--apply');
    assert.equal(s.emojis.length, EMOJI_NAMES.length, 'a 502 after creating nx_ok must not create a second one');
    assert.equal(s.emojis.filter((e) => e.name === 'nx_ok').length, 1);
    assert.deepEqual([s.flaky.lostEmoji, s.flaky.lostMessage], [null, null], 'both lost responses were triggered');
    const markers = (c) => s.messages[c].map((m) => m.content.split('\n').at(-1));
    assert.equal(new Set(markers('304')).size, markers('304').length, 'a lost message response must not post a chunk twice');
    assert.equal(s.stickers.length, 5);
    assert.match(s.guild.icon, /^set:/);
    assert.equal(s.channels.find((c) => c.id === '302').topic, `<:nx_rules:${s.emojis.find((e) => e.name === 'nx_rules').id}> Bitte lesen`);
    assert.equal(s.channels.find((c) => c.id === '301').topic.startsWith('<:nx_log:'), true, '#error-logs gets nx_log, not nx_fail');
    assert.equal(s.channels.find((c) => c.id === '307').topic, 'Plaudern');
    assert.ok(s.messages['304'].length >= 1 && s.messages['304'][0].content.includes('Fehlercodes'));
    assert.ok(!s.messages['301'], 'nothing posted to #error-logs');
    assert.equal(s.pins['304'], s.messages['304'][0].id);
    const journal = JSON.parse(readFileSync(join(stateDir, 'applied.json'), 'utf8'));
    assert.equal(Object.keys(journal.emojis).length, EMOJI_NAMES.length);
    assert.equal(journal.topics['302'].old, 'Bitte lesen');
    assert.equal(journal.images.icon.oldHash, 'oldiconhash');
    assert.ok(existsSync(join(stateDir, journal.images.icon.backup)));

    // 3. Second apply is idempotent: no new emojis, stickers or messages.
    const counts = () => [s.emojis.length, s.stickers.length, ...['303', '302', '304'].map((c) => s.messages[c].length)];
    const before = counts();
    const again = await run('--post', '--apply');
    assert.deepEqual(counts(), before);
    assert.match(again, /Emoji nx_ok\s+\(existiert schon\)/);
    assert.match(again, /schon aktuell/);

    // 3b. Same bot posts something else after the FAQ; the journal entry is lost. The re-run
    // finds its messages by marker and leaves the foreign one alone, also on rollback.
    const foreign = { id: '9000000', content: 'Release 1.2 ist da.', author: { id: 'bot' } };
    s.messages['303'].push(foreign);
    const j = JSON.parse(readFileSync(join(stateDir, 'applied.json'), 'utf8'));
    delete j.posts.faq;
    writeFileSync(join(stateDir, 'applied.json'), JSON.stringify(j));
    await run('--post', '--apply', '--only', 'posts');
    assert.equal(s.messages['303'].length, before[2] + 1);
    assert.equal(foreign.content, 'Release 1.2 ist da.');

    // 4. Rollback with one backup missing: that image stays, nothing fails, entry is kept.
    const backupFile = join(stateDir, journal.images.icon.backup);
    const saved = readFileSync(backupFile);
    unlinkSync(backupFile);
    const partial = await run('--rollback', '--apply');
    assert.match(partial, /Sicherung backup\/icon\.png fehlt, Bild bleibt/);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(stateDir, 'applied.json'), 'utf8')).images), ['icon']);
    assert.deepEqual(s.messages['303'], [foreign], 'only the foreign message survives');
    writeFileSync(backupFile, saved);
    await run('--rollback', '--apply');
    assert.equal(s.emojis.length, 0);
    assert.equal(s.stickers.length, 0);
    assert.equal(s.channels.find((c) => c.id === '302').topic, 'Bitte lesen');
    assert.equal(s.channels.find((c) => c.id === '303').topic, null);
    assert.deepEqual(['303', '302', '304'].map((c) => s.messages[c].length), [1, 0, 0]);
    assert.equal(s.guild.banner, null);
    assert.match(s.guild.icon, /^set:/, 'icon restored from backup, not cleared');
    assert.equal(s.guild.roles.find((r) => r.id === '201').unicode_emoji, '🛡️');
    const after = JSON.parse(readFileSync(join(stateDir, 'applied.json'), 'utf8'));
    assert.deepEqual([after.emojis, after.stickers, after.topics, after.posts, after.images, after.roleIcons], [{}, {}, {}, {}, {}, {}]);
  } finally {
    console.log = log;
    process.exit = realExit;
  }
});

// Harness for the ticket tests: shares the state dir of the first run, fresh fake server each time.
async function ticketHarness(botPermissions) {
  process.env.NEXUS_SETUP_STATE_DIR ??= mkdtempSync(join(tmpdir(), 'nexus-setup-'));
  process.env.DISCORD_BOT_TOKEN = 'test-token';
  delete process.env.GUILD_ID;
  const { s, fetch } = fakeDiscord();
  s.flaky = {};
  if (botPermissions !== undefined) s.guild.roles.find((r) => r.id === '299').permissions = String(botPermissions);
  globalThis.fetch = fetch;
  const realExit = process.exit;
  process.exit = (code) => { throw new Error(`exit ${code}`); };
  const log = console.log;
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  const { main } = await import('./setup.mjs');
  const run = async (...argv) => { process.argv = ['node', 'setup.mjs', ...argv]; out.length = 0; await main(); return out.join('\n'); };
  const restore = () => { console.log = log; process.exit = realExit; };
  return { s, run, restore };
}

const BIT = (n) => 1n << BigInt(n);
const BASE = BIT(11) | BIT(13) | BIT(16) | BIT(43); // send, manage messages, history, create expressions
const THREADS = BIT(34) | BIT(36) | BIT(38);
const MENTION_ALL = BIT(17);

test('tickets post carries the open button', async () => {
  const { s, run, restore } = await ticketHarness();
  try {
    await run('--only', 'emojis,posts', '--apply');
    const last = () => s.messages['305'].at(-1);
    const button = [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'ticket:open', label: 'Ticket öffnen' }] }];
    assert.deepEqual(last().components, button);
    assert.match(last().content, /Lizenz kaufen/);
    assert.match(last().content, /Support/);
    assert.match(last().content, /privat/);
    assert.equal(s.messages['305'].slice(0, -1).filter((m) => m.components).length, 0, 'only the last message has the button');

    // Second run edits in place; the button is sent again with the PATCH.
    const count = s.messages['305'].length;
    const id = last().id;
    for (const m of s.messages['305']) m.components = undefined;
    await run('--only', 'posts', '--apply');
    assert.equal(s.messages['305'].length, count, 'no new message');
    assert.equal(last().id, id);
    assert.deepEqual(last().components, button);
    assert.ok(s.calls.includes(`PATCH /channels/305/messages/${id}`));
    await run('--rollback', '--apply');
  } finally { restore(); }
});

test('plan warns about missing thread permissions', async () => {
  const { s, run, restore } = await ticketHarness(BASE | MENTION_ALL);
  try {
    const plan = await run('--post');
    assert.match(plan, /Private Threads erstellen/);
    assert.match(plan, /In Threads senden/);
    assert.match(plan, /Threads verwalten/);
    assert.match(plan, /○\s+Beitrag in #tickets/, 'the post is still planned');
    assert.ok(!s.calls.some((c) => !c.startsWith('GET')), 'plan must only read');
  } finally { restore(); }
  const one = await ticketHarness(BASE | MENTION_ALL | THREADS & ~BIT(36));
  try {
    const plan = await one.run('--post');
    assert.match(plan, /Private Threads erstellen/);
    assert.doesNotMatch(plan, /In Threads senden|Threads verwalten/);
  } finally { one.restore(); }
  const full = await ticketHarness(BASE | MENTION_ALL | THREADS);
  try {
    assert.doesNotMatch(await full.run('--post'), /Warnung/);
  } finally { full.restore(); }
  const admin = await ticketHarness();
  try {
    assert.doesNotMatch(await admin.run('--post'), /Warnung/, 'administrator has every permission');
  } finally { admin.restore(); }
});

test('plan warns when team roles cannot be mentioned', async () => {
  const { s, run, restore } = await ticketHarness(BASE | THREADS);
  try {
    const plan = await run('--post');
    assert.match(plan, /Warnung[^\n]*Team/);
    assert.match(plan, /Warnung[^\n]*Admin/);
    assert.match(plan, /○\s+Beitrag in #tickets/, 'the post is still planned');
    s.guild.roles.find((r) => r.name === 'Team').mentionable = true;
    assert.doesNotMatch(await run('--post'), /Warnung[^\n]*Team/);
    assert.match(await run('--post'), /Warnung[^\n]*Admin/);
    s.guild.roles.find((r) => r.name === 'Admin').mentionable = true;
    assert.doesNotMatch(await run('--post'), /Warnung/);
  } finally { restore(); }
  const bit = await ticketHarness(BASE | THREADS | MENTION_ALL);
  try {
    assert.doesNotMatch(await bit.run('--post'), /Warnung/, 'the mention-all permission is enough');
  } finally { bit.restore(); }
});

test('a GUILD_ID from another project aborts before any request', async () => {
  const { s, fetch } = fakeDiscord();
  globalThis.fetch = fetch;
  process.env.GUILD_ID = '999';
  const realExit = process.exit;
  const err = console.error;
  console.error = () => {};
  process.exit = (code) => { throw new Error(`exit ${code}`); };
  const { main } = await import('./setup.mjs');
  process.argv = ['node', 'setup.mjs', '--apply'];
  try {
    await assert.rejects(main(), /exit 1/);
    assert.equal(s.calls.length, 0);
  } finally {
    delete process.env.GUILD_ID;
    process.exit = realExit;
    console.error = err;
  }
});
