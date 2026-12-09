// Nexus server setup via the Discord API.
//
//   $env:DISCORD_BOT_TOKEN = '<bot token>'
//   node discord/setup/setup.mjs                 # plan only, changes nothing
//   node discord/setup/setup.mjs --apply         # icon, banner, splash, emojis, stickers, role icons, channel topics
//   node discord/setup/setup.mjs --apply --post-fehlercodes   # additionally posts the error code list
//
// Idempotent: emojis and stickers that already exist by name are skipped.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPORT = join(HERE, '..', 'assets', 'export');
const CONTRACT = join(HERE, '..', '..', 'loader', 'api', 'contract.json');
const API = 'https://discord.com/api/v10';

const GUILD_ID = process.env.GUILD_ID ?? '1560633581502599311';
const ADMIN_ROLE_ID = '1570896411468243171';
const RELEASE_CHANNEL_ID = '1570896476517699674';

export const EMOJI_NAMES = [
  'ok', 'fail', 'warn', 'info', 'key', 'licence', 'device', 'firmware', 'dma',
  'loader', 'download', 'changelog', 'status', 'faq', 'rules', 'ticket', 'support', 'log',
  'esp', 'aimbot', 'radar', 'chest', 'patch', 'ban', 'unban', 'arrow',
].map((n) => `nx_${n}`);

const STICKERS = [
  { file: 'logo',        name: 'Nexus',       tags: '🔴', description: 'Nexus-Logo' },
  { file: 'laeuft',      name: 'Läuft',       tags: '✅', description: 'Alles läuft' },
  { file: 'karte_fehlt', name: 'Karte fehlt', tags: '❌', description: 'DMA-Karte nicht gefunden' },
  { file: 'update',      name: 'Update',      tags: '🔄', description: 'Neues Update verfügbar' },
  { file: 'support',     name: 'Support',     tags: '🎧', description: 'Support kontaktieren' },
];

const ROLE_ICONS = [
  { file: 'role_admin',  match: (r) => r.id === ADMIN_ROLE_ID, label: 'Admin' },
  { file: 'role_team',   match: (r) => /^team$/i.test(r.name), label: 'Team' },
  { file: 'role_tester', match: (r) => /tester/i.test(r.name), label: 'Tester' },
];

// Channel name -> emoji. First match wins; unmatched channels stay without an emoji on purpose.
const CHANNEL_RULES = [
  [/regel|rules/, 'rules'],
  [/faq/, 'faq'],
  [/fehler|error/, 'fail'],
  [/status/, 'status'],
  [/changelog|release|updates?$/, 'changelog'],
  [/download/, 'download'],
  [/ticket/, 'ticket'],
  [/support|hilfe|help/, 'support'],
  [/^(logs?|diagnose)$/, 'log'],
  [/loader|launcher/, 'loader'],
  [/einl[oö]s|redeem|schl[uü]ssel/, 'key'],
  [/lizenz|licen[cs]e/, 'licence'],
  [/firmware/, 'firmware'],
  [/dma|hardware/, 'dma'],
  [/patch/, 'patch'],
  [/ank[uü]ndig|announce|news/, 'info'],
];

export function emojiForChannel(ch) {
  if (ch.id === RELEASE_CHANNEL_ID) return 'nx_changelog';
  const name = ch.name.toLowerCase();
  for (const [re, key] of CHANNEL_RULES) if (re.test(name)) return `nx_${key}`;
  return null;
}

const PERM = {
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  MANAGE_ROLES: 1n << 28n,
  MANAGE_GUILD_EXPRESSIONS: 1n << 30n,
  CREATE_GUILD_EXPRESSIONS: 1n << 43n,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeApi(token) {
  return async function api(method, path, body, form) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const headers = { Authorization: `Bot ${token}`, 'X-Audit-Log-Reason': 'Nexus server setup' };
      if (body && !form) headers['Content-Type'] = 'application/json';
      const res = await fetch(API + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
      if (res.status === 429) {
        const j = await res.json().catch(() => ({}));
        await sleep(((j.retry_after ?? 2) * 1000) + 300);
        continue;
      }
      if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
      return res.status === 204 ? null : res.json();
    }
    throw new Error(`${method} ${path} -> still rate limited after retries`);
  };
}

const dataUri = async (rel) => `data:image/png;base64,${(await readFile(join(EXPORT, rel))).toString('base64')}`;

export function emojiTag(name, map) {
  const id = map.get(name);
  return id ? `<:${name}:${id}>` : `:${name}:`;
}

// Topic keeps the existing text; a leading nx_ emoji is replaced, otherwise prepended.
export function topicWith(existing, tag) {
  const rest = (existing ?? '').replace(/^\s*(<:nx_[a-z_]+:\d+>|:nx_[a-z_]+:)\s*/, '').trim();
  return (rest ? `${tag} ${rest}` : tag).slice(0, 1024);
}

export async function fehlercodesMessages(map) {
  const contract = JSON.parse(await readFile(CONTRACT, 'utf8'));
  const arrow = emojiTag('nx_arrow', map);
  const lines = Object.entries(contract.error_codes)
    .filter(([code]) => code !== 'E_NOT_IMPLEMENTED')
    .map(([code, e]) => `${arrow} \`${code}\` — ${e.message} ${e.recommendation}`);
  const chunks = [`${emojiTag('nx_fail', map)} **Fehlercodes im Launcher**\n`];
  for (const line of lines) {
    if ((chunks.at(-1) + line + '\n').length > 1900) chunks.push('');
    chunks[chunks.length - 1] += line + '\n';
  }
  return chunks;
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const POST = process.argv.includes('--post-fehlercodes');
  const TOKEN = process.env.DISCORD_BOT_TOKEN;
  if (!TOKEN) {
    console.error('DISCORD_BOT_TOKEN ist nicht gesetzt.');
    process.exit(1);
  }
  const api = makeApi(TOKEN);

  const [guild, me, channels, emojis, stickers] = await Promise.all([
    api('GET', `/guilds/${GUILD_ID}`),
    api('GET', '/users/@me'),
    api('GET', `/guilds/${GUILD_ID}/channels`),
    api('GET', `/guilds/${GUILD_ID}/emojis`),
    api('GET', `/guilds/${GUILD_ID}/stickers`),
  ]);
  const roles = guild.roles;
  const member = await api('GET', `/guilds/${GUILD_ID}/members/${me.id}`);

  const everyone = roles.find((r) => r.id === GUILD_ID);
  const botRoles = roles.filter((r) => member.roles.includes(r.id));
  const perms = [everyone, ...botRoles].reduce((p, r) => p | BigInt(r.permissions), 0n);
  const has = (bit) => (perms & PERM.ADMINISTRATOR) !== 0n || (perms & bit) !== 0n;
  const botTop = Math.max(0, ...botRoles.map((r) => r.position));
  const features = new Set(guild.features);
  const tier = guild.premium_tier;

  const emojiLimit = [50, 100, 150, 250][tier];
  const stickerLimit = [5, 15, 30, 60][tier];

  console.log(`Server: ${guild.name}  Boost-Stufe ${tier}  Bot: ${me.username}`);
  console.log(`Rechte: Server verwalten ${has(PERM.MANAGE_GUILD) ? 'ja' : 'NEIN'}, `
    + `Ausdrücke ${has(PERM.MANAGE_GUILD_EXPRESSIONS) || has(PERM.CREATE_GUILD_EXPRESSIONS) ? 'ja' : 'NEIN'}, `
    + `Rollen ${has(PERM.MANAGE_ROLES) ? 'ja' : 'NEIN'}, Kanäle ${has(PERM.MANAGE_CHANNELS) ? 'ja' : 'NEIN'}`);
  console.log(APPLY ? '\nMODUS: ANWENDEN\n' : '\nMODUS: NUR PLAN (nichts wird geändert, --apply zum Ausführen)\n');

  const steps = [];
  const step = (label, run, skip = null) => steps.push({ label, run, skip });

  // Server icon, banner, invite splash.
  const needGuild = has(PERM.MANAGE_GUILD) ? null : 'Bot fehlt „Server verwalten"';
  step('Server-Icon setzen', async () => api('PATCH', `/guilds/${GUILD_ID}`, { icon: await dataUri('server/icon.png') }), needGuild);
  step('Banner setzen', async () => api('PATCH', `/guilds/${GUILD_ID}`, { banner: await dataUri('server/banner.png') }),
    needGuild ?? (features.has('BANNER') ? null : 'Banner erst ab Boost-Stufe 2'));
  step('Einladungs-Hintergrund setzen', async () => api('PATCH', `/guilds/${GUILD_ID}`, { splash: await dataUri('server/splash.png') }),
    needGuild ?? (features.has('INVITE_SPLASH') ? null : 'Einladungs-Hintergrund erst ab Boost-Stufe 1'));

  // Emojis.
  const emojiMap = new Map(emojis.filter((e) => e.name).map((e) => [e.name, e.id]));
  const staticCount = emojis.filter((e) => !e.animated).length;
  const missing = EMOJI_NAMES.filter((n) => !emojiMap.has(n));
  const needExpr = has(PERM.MANAGE_GUILD_EXPRESSIONS) || has(PERM.CREATE_GUILD_EXPRESSIONS) ? null : 'Bot fehlt „Ausdrücke erstellen/verwalten"';
  let freeEmoji = emojiLimit - staticCount;
  for (const name of EMOJI_NAMES) {
    if (emojiMap.has(name)) { step(`Emoji ${name}`, null, 'existiert schon'); continue; }
    const full = freeEmoji-- <= 0 ? `kein freier Platz (${staticCount}/${emojiLimit})` : null;
    step(`Emoji ${name} hochladen`, async () => {
      const e = await api('POST', `/guilds/${GUILD_ID}/emojis`, { name, image: await dataUri(`emoji/${name}.png`), roles: [] });
      emojiMap.set(name, e.id);
    }, needExpr ?? full);
  }

  // Stickers.
  const stickerNames = new Set(stickers.map((s) => s.name));
  let freeSticker = stickerLimit - stickers.length;
  for (const s of STICKERS) {
    if (stickerNames.has(s.name)) { step(`Sticker „${s.name}"`, null, 'existiert schon'); continue; }
    const full = freeSticker-- <= 0 ? `kein freier Platz (${stickers.length}/${stickerLimit})` : null;
    step(`Sticker „${s.name}" hochladen`, async () => {
      const form = new FormData();
      form.append('name', s.name);
      form.append('description', s.description);
      form.append('tags', s.tags);
      form.append('file', new Blob([await readFile(join(EXPORT, `stickers/${s.file}.png`))], { type: 'image/png' }), `${s.file}.png`);
      await api('POST', `/guilds/${GUILD_ID}/stickers`, null, form);
    }, needExpr ?? full);
  }

  // Role icons.
  for (const ri of ROLE_ICONS) {
    const role = roles.find(ri.match);
    const reason = !role ? `Rolle ${ri.label} nicht gefunden`
      : !features.has('ROLE_ICONS') ? 'Rollen-Icons erst ab Boost-Stufe 2'
      : !has(PERM.MANAGE_ROLES) ? 'Bot fehlt „Rollen verwalten"'
      : role.position >= botTop ? `Bot-Rolle steht nicht über „${role.name}"`
      : null;
    step(`Rollen-Icon ${ri.label}${role ? ` (${role.name})` : ''}`, async () =>
      api('PATCH', `/guilds/${GUILD_ID}/roles/${role.id}`, { icon: await dataUri(`roles/${ri.file}.png`) }), reason);
  }

  // Channel topics: custom emojis cannot appear in channel names, so the topic carries them.
  const needCh = has(PERM.MANAGE_CHANNELS) ? null : 'Bot fehlt „Kanäle verwalten"';
  const topicChannels = channels
    .filter((c) => [0, 5, 15].includes(c.type))
    .sort((a, b) => a.position - b.position);
  const unmatched = [];
  for (const ch of topicChannels) {
    const name = emojiForChannel(ch);
    if (!name) { unmatched.push(ch.name); continue; }
    step(`Thema #${ch.name} → ${name}`, async () =>
      api('PATCH', `/channels/${ch.id}`, { topic: topicWith(ch.topic, emojiTag(name, emojiMap)) }), needCh);
  }

  // Optional: post the error code list.
  const errChannel = topicChannels.find((c) => emojiForChannel(c) === 'nx_fail');
  if (POST) {
    step(`Fehlercode-Liste in #${errChannel?.name ?? '?'} posten`, async () => {
      for (const content of await fehlercodesMessages(emojiMap)) {
        await api('POST', `/channels/${errChannel.id}/messages`, { content, allowed_mentions: { parse: [] } });
      }
    }, errChannel ? null : 'kein #fehlercodes-Kanal gefunden');
  }

  let failed = 0;
  for (const s of steps) {
    if (s.skip) { console.log(`  –  ${s.label}  (${s.skip})`); continue; }
    if (!APPLY) { console.log(`  ○  ${s.label}`); continue; }
    try { await s.run(); console.log(`  ✓  ${s.label}`); }
    catch (err) { failed++; console.log(`  ✗  ${s.label}\n       ${err.message.slice(0, 300)}`); }
  }
  if (unmatched.length) console.log(`\nOhne Emoji (bewusst): ${unmatched.map((n) => '#' + n).join(', ')}`);
  console.log(`\nEmojis fehlen noch: ${missing.length}, Plätze statisch ${staticCount}/${emojiLimit}, Sticker ${stickers.length}/${stickerLimit}`);
  if (failed) { console.log(`\n${failed} Schritt(e) fehlgeschlagen.`); process.exit(1); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
