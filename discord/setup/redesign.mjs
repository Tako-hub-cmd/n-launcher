// Pure helpers for the server redesign (setup.mjs --redesign). No network, no filesystem.
// Reads the approved structure from discord/design/structure.mjs and the posts from embeds.mjs.
import { basename } from 'node:path';
import { CATEGORIES as STRUCTURE, ROLES } from '../design/structure.mjs';
import { resolvePost, placeholders } from '../design/embeds.mjs';
import { ADMIN_ROLE_ID, RELEASE_CHANNEL_ID } from './lib.mjs';

export { STRUCTURE, ROLES };

export const CH_TYPE = { text: 0, category: 4, announcement: 5, forum: 15 };
export const TYPE_LABEL = { 0: 'Text', 2: 'Sprachkanal', 4: 'Kategorie', 5: 'Ankündigung', 13: 'Bühne', 15: 'Forum', 16: 'Medienkanal' };

// Channel permission bits (Discord API).
export const P = {
  ADD_REACTIONS: 1n << 6n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED_LINKS: 1n << 14n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MENTION_EVERYONE: 1n << 17n,
  MANAGE_THREADS: 1n << 34n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
  CREATE_PRIVATE_THREADS: 1n << 36n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
  PIN_MESSAGES: 1n << 51n,
};
const PERM_NAME = {
  ADD_REACTIONS: 'Reaktionen hinzufügen', VIEW_CHANNEL: 'Kanal ansehen', SEND_MESSAGES: 'Nachrichten senden',
  MANAGE_MESSAGES: 'Nachrichten verwalten', EMBED_LINKS: 'Links einbetten', ATTACH_FILES: 'Dateien anhängen',
  READ_MESSAGE_HISTORY: 'Nachrichtenverlauf lesen', MENTION_EVERYONE: 'Alle Rollen erwähnen', MANAGE_THREADS: 'Threads verwalten',
  CREATE_PUBLIC_THREADS: 'Öffentliche Threads erstellen', CREATE_PRIVATE_THREADS: 'Private Threads erstellen',
  SEND_MESSAGES_IN_THREADS: 'In Threads senden', PIN_MESSAGES: 'Nachrichten anheften',
};
export const permNames = (bits) => Object.entries(P).filter(([, b]) => (bits & b) !== 0n).map(([k]) => `„${PERM_NAME[k]}"`);

const READ = P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY;
const NO_WRITE = P.SEND_MESSAGES | P.ADD_REACTIONS | P.CREATE_PUBLIC_THREADS | P.CREATE_PRIVATE_THREADS | P.SEND_MESSAGES_IN_THREADS;
const WRITE = READ | P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS | P.ADD_REACTIONS | P.EMBED_LINKS | P.ATTACH_FILES;

// Access levels from structure.mjs. @everyone gets the denies; other roles only add allows,
// because role overwrites are summed up and an allow on one role beats a deny on another.
const ACCESS = {
  lesen:     { allow: READ, deny: NO_WRITE },
  schreiben: { allow: WRITE, deny: 0n },
  // #tickets: write only in the private threads the member was added to.
  threads:   { allow: READ | P.SEND_MESSAGES_IN_THREADS, deny: P.SEND_MESSAGES | P.ADD_REACTIONS | P.CREATE_PUBLIC_THREADS | P.CREATE_PRIVATE_THREADS },
  verwalten: { allow: WRITE | P.MANAGE_MESSAGES | P.MANAGE_THREADS | P.PIN_MESSAGES | P.CREATE_PUBLIC_THREADS, deny: 0n },
};
// The bot posts and pins in info channels where @everyone may not write, and runs the ticket threads.
const BOT_ALLOW = WRITE | P.MANAGE_MESSAGES | P.PIN_MESSAGES | P.MANAGE_THREADS | P.CREATE_PRIVATE_THREADS | P.MENTION_EVERYONE;

export const AUDIENCES = ['everyone', 'kunde', 'team', 'admin'];
const AUD_LABEL = { everyone: '@everyone', kunde: 'Kunde', team: 'Team', admin: 'Admin' };
export const accessSummary = (access) => AUDIENCES.filter((a) => a in access).map((a) => `${AUD_LABEL[a]} ${access[a] ?? '—'}`).join(' · ');

// Overwrites for one channel or category. ids: { everyone, kunde, team, admin, bot }.
// botPerms: the bot's guild permissions, or null for Administrator. Discord rejects an overwrite
// that allows or denies a permission the bot does not have itself, so those bits are dropped
// and reported in `dropped`.
export function overwritesFor(access, ids, botPerms = null) {
  const out = [];
  let dropped = 0n;
  const add = (id, type, allow, deny) => {
    if (botPerms !== null) {
      dropped |= (allow | deny) & ~botPerms;
      allow &= botPerms; deny &= botPerms;
    }
    if (allow || deny) out.push({ id, type, allow: String(allow), deny: String(deny) });
  };
  for (const a of AUDIENCES) {
    if (!(a in access)) continue;
    const level = access[a];
    if (!ids[a]) throw new Error(`Rolle ${AUD_LABEL[a]} fehlt, Rechte lassen sich nicht setzen`);
    if (level === null) {
      // Hidden: only needs a deny where @everyone could otherwise see it.
      if (a === 'everyone' || access.everyone !== null) add(ids[a], 0, 0n, P.VIEW_CHANNEL);
    } else if (a === 'everyone') {
      add(ids[a], 0, ACCESS[level].allow, ACCESS[level].deny);
    } else {
      add(ids[a], 0, ACCESS[level].allow, 0n);
    }
  }
  if (ids.bot) add(ids.bot, 1, BOT_ALLOW, 0n);
  return { overwrites: normalizeOverwrites(out), dropped };
}

// Category access: the level every channel of the category shares, per audience.
export function categoryAccess(cat) {
  const out = {};
  for (const a of AUDIENCES) {
    const levels = new Set(cat.channels.map((c) => c.access[a] ?? null));
    if (levels.size === 1) out[a] = [...levels][0];
  }
  return out;
}

export function normalizeOverwrites(list) {
  return (list ?? [])
    .map((o) => ({ id: String(o.id), type: Number(o.type), allow: String(o.allow ?? '0'), deny: String(o.deny ?? '0') }))
    .filter((o) => o.allow !== '0' || o.deny !== '0')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.type - b.type));
}
export const sameOverwrites = (a, b) => JSON.stringify(normalizeOverwrites(a)) === JSON.stringify(normalizeOverwrites(b));

// --- matching existing channels to the new structure --------------------------------

// "📣・Ankündigungen" -> "ankuendigungen". Drops a leading emoji/symbol prefix and separators.
export function plainName(name) {
  let n = (name ?? '').toLowerCase().normalize('NFC');
  const sep = n.search(/[・|┃︱»›▸]/u);
  if (sep >= 0) n = n.slice(sep + 1);
  n = n.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  return n.replace(/^[^a-z0-9]+/, '').replace(/[^a-z0-9]+$/, '').replace(/[\s_]+/g, '-');
}

const ALIASES = {
  willkommen: ['welcome', 'start', 'start-hier'],
  regeln: ['rules', 'regelwerk'],
  ankuendigungen: ['ankuendigung', 'announcements', 'news'],
  status: [],
  download: ['downloads'],
  changelog: ['changelogs', 'releases', 'release-notes'],
  faq: [],
  fehlercodes: ['fehler-codes', 'error-codes', 'errorcodes'],
  tickets: ['ticket'],
  chat: ['general', 'allgemein'],
  vorschlaege: ['vorschlag', 'suggestions', 'ideen'],
  team: ['staff'],
  log: ['logs', 'mod-log', 'modlog'],
};
const ENV_IDS = { faq: 'FAQ_CHANNEL_ID', regeln: 'RULES_CHANNEL_ID', fehlercodes: 'ERROR_CHANNEL_ID', tickets: 'TICKET_CHANNEL_ID', download: 'DOWNLOAD_CHANNEL_ID' };

export const STRUCTURE_CHANNELS = STRUCTURE.flatMap((cat, ci) => cat.channels.map((ch, i) => ({ ...ch, category: cat.name, catIndex: ci, position: i })));

// Target Discord type; announcement and forum channels need the COMMUNITY feature.
export function targetType(ch, community) {
  const t = CH_TYPE[ch.type];
  return !community && (t === 5 || t === 15) ? 0 : t;
}
// Text and announcement channels convert into each other; nothing else does.
const compatible = (have, want) => have === want || ([0, 5].includes(have) && [0, 5].includes(want));

// Picks an existing channel for every structure channel and category. Order: journal ID, ID from
// the environment, name (with aliases), then Discord's own rules / community-updates channel.
// Never guesses between two candidates; every existing channel is used at most once.
export function matchStructure(channels, { journal = {}, env = {}, guild = {}, community = false } = {}) {
  const used = new Set();
  const byKey = {};
  const cats = {};
  const notes = [];
  const byId = new Map(channels.map((c) => [c.id, c]));
  const take = (c) => { used.add(c.id); return c; };
  const free = (c) => c && !used.has(c.id);

  for (const cat of STRUCTURE) {
    const j = byId.get(journal.channels?.[`cat:${cat.name}`]?.id);
    const hit = free(j) && j.type === 4 ? j
      : channels.find((c) => c.type === 4 && free(c) && plainName(c.name) === plainName(cat.name));
    cats[cat.name] = hit ? take(hit) : null;
  }

  const pending = [];
  for (const ch of STRUCTURE_CHANNELS) {
    const want = targetType(ch, community);
    const ok = (c) => free(c) && c.type !== 4 && compatible(c.type, want);
    const j = byId.get(journal.channels?.[ch.key]?.id);
    if (ok(j)) { byKey[ch.key] = take(j); continue; }
    const envId = ENV_IDS[ch.key] && env[ENV_IDS[ch.key]];
    if (envId) {
      const c = byId.get(envId);
      if (ok(c)) { byKey[ch.key] = take(c); continue; }
      notes.push(`${ENV_IDS[ch.key]}=${envId} ${c ? `(#${c.name}, ${TYPE_LABEL[c.type] ?? c.type}) passt nicht zu ${ch.name}` : 'gibt es nicht'}; gesucht wird per Name`);
    }
    if (ch.key === 'changelog' && ok(byId.get(RELEASE_CHANNEL_ID))) { byKey[ch.key] = take(byId.get(RELEASE_CHANNEL_ID)); continue; }
    pending.push({ ch, want, ok });
  }
  // The proposal's own name first, aliases only when no channel has it.
  for (const pass of ['name', 'alias']) {
    for (const { ch, ok } of pending) {
      if (byKey[ch.key] !== undefined) continue;
      const names = new Set(pass === 'name' ? [ch.key, plainName(ch.name)] : ALIASES[ch.key] ?? []);
      const hits = channels.filter((c) => ok(c) && names.has(plainName(c.name)));
      if (hits.length === 1) byKey[ch.key] = take(hits[0]);
      else if (hits.length > 1) {
        byKey[ch.key] = null;
        notes.push(`${ch.name}: mehrere Kandidaten (${hits.map((h) => '#' + h.name).join(', ')}), lege neu an; ID per Umgebung setzen, um einen zu übernehmen`);
      }
    }
  }
  for (const { ch } of pending) byKey[ch.key] ??= null;
  // Channels Discord requires for a community server move into the matching new channel.
  const required = [['regeln', guild.rules_channel_id, 'der Regelkanal der Community'], ['log', guild.public_updates_channel_id, 'der Community-Updates-Kanal']];
  for (const [key, id, what] of required) {
    const c = byId.get(id);
    const want = targetType(STRUCTURE_CHANNELS.find((x) => x.key === key), community);
    if (!byKey[key] && free(c) && c.type !== 4 && compatible(c.type, want)) {
      byKey[key] = take(c);
      notes.push(`#${c.name} ist ${what} und wird zu ${STRUCTURE_CHANNELS.find((x) => x.key === key).name}`);
    }
  }
  return { byKey, cats, used, notes };
}

// Existing channels and categories that are not part of the new structure, split into what
// --delete-old removes and what always stays (with the reason).
export function planOld(channels, match, { guild = {}, keep = [] } = {}) {
  const required = new Map([
    [guild.rules_channel_id, 'Regelkanal der Community'],
    [guild.public_updates_channel_id, 'Community-Updates-Kanal'],
    [guild.system_channel_id, 'Systemnachrichten-Kanal'],
    [guild.safety_alerts_channel_id, 'Sicherheitswarnungen-Kanal'],
  ].filter(([id]) => id));
  const keepSet = new Set(keep.map((k) => k.toLowerCase()));
  const kept = (c) => keepSet.has(c.id) || keepSet.has(c.name.toLowerCase()) || keepSet.has(plainName(c.name));
  const remove = [];
  const stay = [];
  const rest = channels.filter((c) => !match.used.has(c.id));
  for (const c of rest.filter((x) => x.type !== 4)) {
    if (required.has(c.id)) stay.push({ ch: c, why: `${required.get(c.id)}, von Discord benötigt` });
    else if (kept(c)) stay.push({ ch: c, why: '--keep' });
    else remove.push(c);
  }
  const staying = new Set(stay.map((s) => s.ch.id));
  for (const c of rest.filter((x) => x.type === 4)) {
    const holds = channels.filter((x) => x.parent_id === c.id && staying.has(x.id));
    if (kept(c)) stay.push({ ch: c, why: '--keep' });
    else if (holds.length) stay.push({ ch: c, why: `enthält ${holds.map((h) => '#' + h.name).join(', ')}, der bleibt` });
    else remove.push(c);
  }
  // Channels before categories: a category is deleted only after its channels.
  remove.sort((a, b) => (a.type === 4) - (b.type === 4) || a.position - b.position);
  return { remove, stay };
}

// What a deleted channel's settings backup holds. Messages are not part of it.
export function channelBackup(c, byId) {
  return {
    id: c.id, name: c.name, type: c.type, typeName: TYPE_LABEL[c.type] ?? String(c.type),
    topic: c.topic ?? null, parent_id: c.parent_id ?? null, parentName: byId.get(c.parent_id)?.name ?? null,
    position: c.position, permission_overwrites: c.permission_overwrites ?? [],
    nsfw: c.nsfw ?? false, rate_limit_per_user: c.rate_limit_per_user ?? 0,
    ...(c.bitrate !== undefined && { bitrate: c.bitrate, user_limit: c.user_limit }),
    ...(c.available_tags && { available_tags: c.available_tags }),
  };
}

// --- roles ----------------------------------------------------------------------------

export const colorInt = (hex) => (hex ? parseInt(hex.slice(1), 16) : 0);

export function matchRole(roles, def, journal = {}) {
  const j = journal.roles?.[def.key]?.id && roles.find((r) => r.id === journal.roles[def.key].id);
  if (j) return j;
  if (def.key === 'admin') {
    const byId = roles.find((r) => r.id === ADMIN_ROLE_ID);
    if (byId) return byId;
  }
  return roles.find((r) => !r.managed && r.name.toLowerCase() === def.name.toLowerCase()) ?? null;
}

// --- posts ----------------------------------------------------------------------------

// Emojis, channels and roles a post needs, including button emojis.
export function postNeeds(messages) {
  const ph = placeholders(messages);
  const buttonEmojis = messages.flatMap((m) => (m.components ?? []).flatMap((r) => r.components.map((b) => b.emoji?.name).filter(Boolean)));
  return { emojis: [...new Set([...ph.emoji, ...buttonEmojis])], channels: [...new Set([...ph.channel, ...ph.url])], roles: [...ph.role], vars: [...ph.var] };
}

export const footerText = (messages) => messages[0]?.embeds?.at(-1)?.footer?.text ?? null;

// One message as a Discord request: payload_json plus the files it uploads. Header files from
// `files` show above the embeds; {{asset:…}} becomes attachment://<name> and is uploaded too.
// ctx: emoji(name) -> id, channel(key) -> id, role(name) -> id, guildId. Each throws if unknown.
export function renderMessage(m, ctx) {
  const assets = [];
  const rctx = {
    emoji: (n) => `<:${n}:${ctx.emoji(n)}>`,
    channel: (k) => `<#${ctx.channel(k)}>`,
    role: (r) => `<@&${ctx.role(r)}>`,
    channelUrl: (k) => `https://discord.com/channels/${ctx.guildId}/${ctx.channel(k)}`,
    asset: (p) => { if (!assets.includes(p)) assets.push(p); return `attachment://${basename(p)}`; },
    var: (n) => { throw new Error(`Platzhalter {{var:${n}}} hat keinen Wert`); },
  };
  const { files = [], components = [], ...rest } = m;
  const body = resolvePost(rest, rctx);
  const rows = resolvePost(components, rctx).map((row) => ({
    ...row,
    components: row.components.map((b) => (b.emoji ? { ...b, emoji: { name: b.emoji.name, id: ctx.emoji(b.emoji.name) } } : b)),
  }));
  const all = [...files, ...assets.filter((a) => !files.includes(a))];
  return {
    payload: {
      content: body.content ?? '',
      embeds: body.embeds ?? [],
      components: rows,
      attachments: all.map((f, i) => ({ id: i, filename: basename(f) })),
      allowed_mentions: { parse: [] },
    },
    files: all,
  };
}

// IDs of a post's messages without a journal: own messages whose last embed carries the post's
// footer, starting at the one with the post's header image. Only as many as the post has;
// a later message with the same footer (an incident in #status) is never taken.
export function findByFooter(messages, authorId, footer, header, count) {
  const sorted = [...messages].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  const own = sorted.filter((m) => m.author?.id === authorId && m.embeds?.at(-1)?.footer?.text === footer);
  const start = own.findIndex((m) => (m.attachments ?? []).some((a) => a.filename === header));
  return start < 0 ? [] : own.slice(start, start + count).map((m) => m.id);
}

export function formatSize(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}
