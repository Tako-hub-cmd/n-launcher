// In-memory Discord REST API for the setup tests. No network. Covers what setup.mjs --redesign
// uses: guild, roles, channels, emojis, stickers, messages (JSON and multipart), pins.
// `hooks.before(method, path, init)` may return a Response to inject a failure (429, 5xx, ...).
export const GUILD = '1560633581502599311';
export const ADMIN = '1570896411468243171';
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function fakeDiscord({ guild = {}, roles, channels = [], botPermissions = String(1n << 3n), hooks = {} } = {}) {
  let seq = 5000;
  const id = () => String(++seq);
  const s = {
    guild: {
      id: GUILD, name: 'Nexus', premium_tier: 2, features: ['BANNER', 'INVITE_SPLASH', 'ROLE_ICONS', 'COMMUNITY', 'NEWS'],
      icon: null, banner: null, splash: null,
      rules_channel_id: null, public_updates_channel_id: null, system_channel_id: null,
      roles: roles ?? [
        { id: GUILD, name: '@everyone', position: 0, permissions: '0', color: 0, hoist: false },
        { id: ADMIN, name: 'Admin', position: 5, permissions: '0', color: 0xff0000, hoist: true, icon: null },
        { id: '201', name: 'Team', position: 4, permissions: '0', color: 0, hoist: false, icon: null },
        { id: '202', name: 'Tester', position: 3, permissions: '0', color: 0xA3A3AD, hoist: false, icon: null },
        { id: '203', name: 'Member', position: 2, permissions: '0', color: 0, hoist: false },
        { id: '299', name: 'NexusBot', position: 10, permissions: botPermissions, managed: true },
      ],
      ...guild,
    },
    channels: channels.map((c) => ({ permission_overwrites: [], parent_id: null, topic: null, ...c })),
    emojis: [],
    stickers: [],
    messages: {},
    pins: {},
    threads: [],      // active threads: { id, parent_id }
    archived: {},     // channel id -> archived public threads
    archivedPrivate: {}, // channel id -> archived private threads (closed tickets)
    onboarding: { default_channel_ids: [], prompts: [] },
    automod: [],
    bodies: [],       // [method, path, body] of every JSON or multipart write
    calls: [],
  };
  const json = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const channel = (cid) => s.channels.find((c) => c.id === cid);

  // JSON body, or multipart with payload_json plus files[n].
  function parseBody(init) {
    if (typeof init.body === 'string') return { body: JSON.parse(init.body), files: [] };
    if (init.body instanceof FormData) {
      const payload = init.body.get('payload_json');
      const files = [...init.body.entries()].filter(([k]) => k.startsWith('files[')).map(([, f]) => f.name);
      return { body: payload ? JSON.parse(payload) : null, files, form: init.body };
    }
    return { body: null, files: [] };
  }

  async function fetch(url, init = {}) {
    const method = init.method ?? 'GET';
    if (url.startsWith('https://cdn.discordapp.com/')) return new Response(PNG, { status: 200 });
    if (!url.startsWith('https://discord.com/api/v10/')) throw new Error(`Netzwerk im Test: ${url}`);
    const path = url.replace('https://discord.com/api/v10', '').split('?')[0];
    s.calls.push(`${method} ${path}`);
    const injected = await hooks.before?.(method, path, init, s);
    if (injected) return injected;
    const { body, files, form } = parseBody(init);
    if (method !== 'GET') s.bodies.push([method, path, body]);
    const g = `/guilds/${GUILD}`;
    let m;

    if (path === `${g}/threads/active`) return json({ threads: s.threads, members: [] });
    if (path === `${g}/onboarding`) return json(s.onboarding);
    if (path === `${g}/auto-moderation/rules`) return json(s.automod);
    if ((m = path.match(/^\/channels\/(\d+)\/threads\/archived\/public$/))) return json({ threads: s.archived[m[1]] ?? [], has_more: false });
    if ((m = path.match(/^\/channels\/(\d+)\/threads\/archived\/private$/))) return json({ threads: s.archivedPrivate[m[1]] ?? [], has_more: false });

    if (path === g && method === 'GET') return json(s.guild);
    if (path === g && method === 'PATCH') { for (const k of Object.keys(body)) s.guild[k] = body[k] ? `set:${body[k].length}` : null; return json(s.guild); }
    if (path === '/users/@me') return json({ id: 'bot', username: 'NexusBot' });
    if (path === `${g}/members/bot`) return json({ roles: ['299'] });

    if (path === `${g}/roles` && method === 'GET') return json(s.guild.roles);
    if (path === `${g}/roles` && method === 'POST') {
      const r = { id: id(), position: 1, permissions: '0', color: 0, hoist: false, mentionable: false, icon: null, ...body };
      if (r.icon) r.icon = `hash${r.id}`;
      s.guild.roles.push(r);
      return json(r);
    }
    if (path === `${g}/roles` && method === 'PATCH') {
      for (const { id: rid, position } of body) s.guild.roles.find((r) => r.id === rid).position = position;
      return json(s.guild.roles);
    }
    if ((m = path.match(/^\/guilds\/\d+\/roles\/(\d+)$/))) {
      const r = s.guild.roles.find((x) => x.id === m[1]);
      if (!r) return json({ message: 'Unknown Role' }, 404);
      if (method === 'DELETE') { s.guild.roles = s.guild.roles.filter((x) => x !== r); return json(null, 204); }
      Object.assign(r, body);
      if (body.icon) r.icon = `hash${r.id}`;
      return json(r);
    }

    if (path === `${g}/channels` && method === 'GET') return json(s.channels);
    if (path === `${g}/channels` && method === 'POST') {
      if (body.parent_id && !channel(body.parent_id)) return json({ message: 'Invalid parent' }, 400);
      const c = { id: id(), parent_id: null, topic: null, permission_overwrites: [], position: 0, ...body };
      s.channels.push(c);
      return json(c);
    }
    if ((m = path.match(/^\/channels\/(\d+)$/))) {
      const c = channel(m[1]);
      if (!c) return json({ message: 'Unknown Channel' }, 404);
      if (method === 'DELETE') {
        s.channels = s.channels.filter((x) => x !== c);
        for (const x of s.channels) if (x.parent_id === c.id) x.parent_id = null;
        delete s.messages[c.id];
        return json(c);
      }
      Object.assign(c, body);
      return json(c);
    }

    if (path === `${g}/emojis` && method === 'GET') return json(s.emojis);
    if (path === `${g}/emojis` && method === 'POST') { const e = { id: id(), name: body.name, animated: false }; s.emojis.push(e); return json(e); }
    if (path === `${g}/stickers` && method === 'GET') return json(s.stickers);
    if (path === `${g}/stickers` && method === 'POST') {
      const e = { id: id(), name: form.get('name'), description: form.get('description'), tags: form.get('tags') };
      s.stickers.push(e); return json(e);
    }
    if ((m = path.match(/^\/guilds\/\d+\/stickers\/(\d+)$/)) && method === 'PATCH') {
      const st = s.stickers.find((x) => x.id === m[1]);
      if (!st) return json({ message: 'Unknown Sticker' }, 404);
      for (const k of ['name', 'description', 'tags']) if (k in body) st[k] = body[k];
      return json(st);
    }
    if ((m = path.match(/^\/guilds\/\d+\/(emojis|stickers)\/(\d+)$/)) && method === 'DELETE') {
      s[m[1]] = s[m[1]].filter((x) => x.id !== m[2]); return json(null, 204);
    }

    if ((m = path.match(/^\/channels\/(\d+)\/messages$/))) {
      if (!channel(m[1])) return json({ message: 'Unknown Channel' }, 404);
      const list = (s.messages[m[1]] ??= []);
      if (method === 'GET') return json([...list].reverse());
      const msg = {
        id: id(), author: { id: 'bot' }, content: body.content ?? '', embeds: body.embeds ?? [],
        components: body.components ?? [], attachments: files.map((f) => ({ id: id(), filename: f })),
      };
      list.push(msg);
      return json(msg);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
      const list = (s.messages[m[1]] ??= []);
      const msg = list.find((x) => x.id === m[2]);
      if (!msg) return json({ message: 'Unknown Message' }, 404);
      if (method === 'DELETE') { s.messages[m[1]] = list.filter((x) => x !== msg); return json(null, 204); }
      for (const k of ['content', 'embeds', 'components']) if (k in body) msg[k] = body[k];
      if ('attachments' in body) msg.attachments = files.map((f) => ({ id: id(), filename: f }));
      return json(msg);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/pins\/(\d+)$/)) && method === 'PUT') { s.pins[m[1]] = m[2]; return json(null, 204); }
    throw new Error(`unhandled ${method} ${path}`);
  }
  return { s, fetch };
}

// Runs setup.mjs main() with argv against a fake server; returns the console output.
// process.exit throws, so a failed run rejects with "exit 1".
export async function harness(fake, stateDir) {
  process.env.NEXUS_SETUP_STATE_DIR = stateDir;
  process.env.DISCORD_BOT_TOKEN = 'test-token';
  delete process.env.GUILD_ID;
  globalThis.fetch = fake.fetch;
  const { main } = await import('./setup.mjs');
  return async (...argv) => {
    const out = [];
    const log = console.log;
    const err = console.error;
    const exit = process.exit;
    console.log = (...a) => out.push(a.join(' '));
    console.error = (...a) => out.push(a.join(' '));
    process.exit = (code) => { throw Object.assign(new Error(`exit ${code}\n${out.join('\n')}`), { out: out.join('\n') }); };
    process.argv = ['node', 'setup.mjs', ...argv];
    try {
      await main();
      return out.join('\n');
    } finally {
      console.log = log; console.error = err; process.exit = exit;
    }
  };
}
