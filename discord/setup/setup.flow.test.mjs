// End-to-end run of setup.mjs against an in-memory Discord: plan, apply, second apply,
// rollback. No network. node --test discord/setup/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
    flaky: { 429: 1, 503: 1 },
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
    if (method === 'POST' && path === `/guilds/${GUILD}/emojis`) { const e = { id: id(), name: body.name, animated: false }; s.emojis.push(e); return json(e); }
    if (method === 'POST' && path === `/guilds/${GUILD}/stickers`) { const e = { id: id(), name: init.body.get('name') }; s.stickers.push(e); return json(e); }
    if ((m = path.match(/^\/guilds\/\d+\/(emojis|stickers)\/(\d+)$/)) && method === 'DELETE') {
      s[m[1]] = s[m[1]].filter((x) => x.id !== m[2]); return json(null, 204);
    }
    if ((m = path.match(/^\/guilds\/\d+\/roles\/(\d+)$/))) { const r = s.guild.roles.find((x) => x.id === m[1]); Object.assign(r, body); return json(r); }
    if ((m = path.match(/^\/channels\/(\d+)$/)) && method === 'PATCH') { const c = s.channels.find((x) => x.id === m[1]); c.topic = body.topic; return json(c); }
    if ((m = path.match(/^\/channels\/(\d+)\/messages$/))) {
      const list = (s.messages[m[1]] ??= []);
      if (method === 'GET') return json([...list].reverse());
      const msg = { id: id(), content: body.content, author: { id: 'bot' } }; list.push(msg); return json(msg);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
      const list = (s.messages[m[1]] ??= []);
      const msg = list.find((x) => x.id === m[2]);
      if (!msg) return json({ message: 'Unknown Message' }, 404);
      if (method === 'PATCH') { msg.content = body.content; return json(msg); }
      s.messages[m[1]] = list.filter((x) => x.id !== m[2]); return json(null, 204);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/pins\/(\d+)$/))) { s.pins[m[1]] = m[2]; return json(null, 204); }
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
    // 1. Plan changes nothing.
    const plan = await run('--post');
    assert.ok(!s.calls.some((c) => !c.startsWith('GET')), 'plan must only read');
    assert.match(plan, /fehlercodes\s+#fehlercodes \(304\)/);
    assert.match(plan, /Thema #regeln → nx_rules/);

    // 2. Apply everything.
    await run('--post', '--apply');
    assert.equal(s.emojis.length, 26);
    assert.equal(s.stickers.length, 5);
    assert.match(s.guild.icon, /^set:/);
    assert.equal(s.channels.find((c) => c.id === '302').topic, `<:nx_rules:${s.emojis.find((e) => e.name === 'nx_rules').id}> Bitte lesen`);
    assert.equal(s.channels.find((c) => c.id === '301').topic.startsWith('<:nx_log:'), true, '#error-logs gets nx_log, not nx_fail');
    assert.equal(s.channels.find((c) => c.id === '307').topic, 'Plaudern');
    assert.ok(s.messages['304'].length >= 1 && s.messages['304'][0].content.includes('Fehlercodes'));
    assert.ok(!s.messages['301'], 'nothing posted to #error-logs');
    assert.equal(s.pins['304'], s.messages['304'][0].id);
    const journal = JSON.parse(readFileSync(join(stateDir, 'applied.json'), 'utf8'));
    assert.equal(Object.keys(journal.emojis).length, 26);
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

    // 4. Rollback restores the previous state.
    await run('--rollback', '--apply');
    assert.equal(s.emojis.length, 0);
    assert.equal(s.stickers.length, 0);
    assert.equal(s.channels.find((c) => c.id === '302').topic, 'Bitte lesen');
    assert.equal(s.channels.find((c) => c.id === '303').topic, null);
    assert.deepEqual(['303', '302', '304'].map((c) => s.messages[c].length), [0, 0, 0]);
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
