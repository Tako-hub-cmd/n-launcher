// Pure helpers for the server redesign (setup.mjs --redesign). No network, no filesystem.
// Reads the approved structure from discord/design/structure.mjs and the posts from embeds.mjs.
import { basename } from 'node:path';
import { CATEGORIES as STRUCTURE, ROLES } from '../design/structure.mjs';
import { resolvePost, placeholders } from '../design/embeds.mjs';
import { ADMIN_ROLE_ID, RELEASE_CHANNEL_ID } from './lib.mjs';

export { STRUCTURE, ROLES };

export const CH_TYPE = { text: 0, voice: 2, category: 4, announcement: 5, forum: 15 };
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
// A channel hidden from @everyone denies it the view plus every deny of the levels its roles
// have, so a read-only role (Member in #faq) cannot write through @everyone's server-wide rights.
const ACCESS = {
  lesen:     { allow: READ, deny: NO_WRITE },
  // Thread creation too: Member writes in #chat where a read-only role makes @everyone deny it.
  schreiben: { allow: WRITE | P.CREATE_PUBLIC_THREADS, deny: 0n },
  // #tickets: write only in the private threads the member was added to.
  threads:   { allow: READ | P.SEND_MESSAGES_IN_THREADS, deny: P.SEND_MESSAGES | P.ADD_REACTIONS | P.CREATE_PUBLIC_THREADS | P.CREATE_PRIVATE_THREADS },
  verwalten: { allow: WRITE | P.MANAGE_MESSAGES | P.MANAGE_THREADS | P.PIN_MESSAGES | P.CREATE_PUBLIC_THREADS, deny: 0n },
};
// The bot posts and pins in info channels where @everyone may not write, and runs the ticket threads.
const BOT_ALLOW = WRITE | P.MANAGE_MESSAGES | P.PIN_MESSAGES | P.MANAGE_THREADS | P.CREATE_PRIVATE_THREADS | P.MENTION_EVERYONE;

export const AUDIENCES = ['everyone', 'member', 'kunde', 'team', 'admin'];
const AUD_LABEL = { everyone: '@everyone', member: 'Member', kunde: 'Customer', team: 'Team', admin: 'Admin' };
export const accessSummary = (access) => AUDIENCES.filter((a) => a in access).map((a) => `${AUD_LABEL[a]} ${access[a] ?? '—'}`).join(' · ');

// Overwrites for one channel or category. ids: { everyone, member, kunde, team, admin, bot }.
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
    // Hidden needs a deny only where @everyone could otherwise see it.
    const needed = level !== null || a === 'everyone' || access.everyone !== null;
    if (!needed) continue;
    if (!ids[a]) throw new Error(`Rolle ${AUD_LABEL[a]} fehlt, Rechte lassen sich nicht setzen`);
    if (level === null) {
      const below = a === 'everyone'
        ? AUDIENCES.filter((x) => x !== 'everyone' && access[x]).reduce((d, x) => d | ACCESS[access[x]].deny, 0n) : 0n;
      add(ids[a], 0, 0n, P.VIEW_CHANNEL | below);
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

// An adopted channel keeps the overwrites of roles and members the structure does not manage
// (managedIds: @everyone, Member, Customer, Team, Admin, the bot). Those are replaced; the rest is merged in.
export function mergeOverwrites(existing, ours, managedIds) {
  const managed = new Set(managedIds.filter(Boolean).map(String));
  const foreign = normalizeOverwrites(existing).filter((o) => !managed.has(o.id));
  return { overwrites: normalizeOverwrites([...ours, ...foreign]), foreign };
}

// --- matching existing channels to the new structure --------------------------------

// "📣・Ankündigungen" -> "ankuendigungen". A separator cuts only a prefix without letters
// (an emoji, a symbol, a number such as "01・"): "alt | regeln" stays "alt-regeln" and never
// matches #regeln. Every other run of non-letters becomes a single "-".
const SEPARATORS = /[・|┃︱»›▸·│]/u;
export function plainName(name) {
  let n = (name ?? '').toLowerCase().normalize('NFC');
  const sep = n.search(SEPARATORS);
  if (sep >= 0 && !/\p{L}/u.test(n.slice(0, sep))) n = n.slice(sep + 1);
  n = n.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  return n.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Channels Discord itself points at. They are never deleted, and never adopted into a channel
// that @everyone cannot see.
export function specialChannels(guild = {}) {
  return new Map([
    [guild.rules_channel_id, 'Regelkanal der Community'],
    [guild.public_updates_channel_id, 'Community-Updates-Kanal'],
    [guild.system_channel_id, 'Systemnachrichten-Kanal'],
    [guild.safety_alerts_channel_id, 'Sicherheitswarnungen-Kanal'],
    [guild.afk_channel_id, 'AFK-Kanal'],
  ].filter(([id]) => id));
}

// The special channels members must see. Community updates and safety alerts are messages for
// the moderators (Discord suggests a mod-only channel), so those may be, and stay, hidden.
const MOD_ONLY = ['public_updates_channel_id', 'safety_alerts_channel_id'];
export function visibleSpecialChannels(guild = {}) {
  const hide = new Set(MOD_ONLY.map((k) => guild[k]).filter(Boolean));
  return new Map([...specialChannels(guild)].filter(([id]) => !hide.has(id)
    || [guild.rules_channel_id, guild.system_channel_id, guild.afk_channel_id].includes(id)));
}

// All non-empty values of a [vars] entry in worker/wrangler.toml (staging and prod).
export function wranglerValues(text, name) {
  const re = new RegExp(`^\\s*${name}\\s*=\\s*"([^"]*)"`, 'gm');
  return [...new Set([...(text ?? '').matchAll(re)].map((m) => m[1]).filter(Boolean))];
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
// Category names before the English redesign (2026-12-09), plain.
const CAT_ALIASES = { HILFE: ['hilfe-support'] };
const ENV_IDS = { faq: 'FAQ_CHANNEL_ID', regeln: 'RULES_CHANNEL_ID', fehlercodes: 'ERROR_CHANNEL_ID', tickets: 'TICKET_CHANNEL_ID', download: 'DOWNLOAD_CHANNEL_ID' };

// A category's stable key (journal, matching); its `name` is only what Discord shows and may change.
export const catKey = (cat) => cat.key ?? cat.name;
export const STRUCTURE_CHANNELS = STRUCTURE.flatMap((cat, ci) => cat.channels.map((ch, i) => ({ ...ch, category: catKey(cat), categoryName: cat.name, catIndex: ci, position: i })));

// Old ticket channels often carry the word in a longer name ("support-tickets"), as the
// setup before the redesign matched them.
const PATTERNS = { tickets: /ticket/ };

// Target Discord type: announcement channels need the NEWS feature, forums COMMUNITY.
export function targetType(ch, { community = false, news = false } = {}) {
  const t = CH_TYPE[ch.type];
  if (t === 5 && !news) return 0;
  if (t === 15 && !community) return 0;
  return t;
}
// Text and announcement channels convert into each other; nothing else does.
const compatible = (have, want) => have === want || ([0, 5].includes(have) && [0, 5].includes(want));

// Picks an existing channel for every structure channel and category. Order: journal ID, ID from
// the environment, name, aliases, name pattern, then Discord's own rules channel.
// Never guesses between two candidates: those land in `ambiguous` and are never deleted.
// Every existing channel is used at most once; Discord's own channels (specialChannels) are
// never adopted into a channel hidden from @everyone; nor are the IDs in `noHide` (onboarding).
// A channel open to members (@everyone, Member or Customer) only adopts a channel that is not
// private: taking over a private "ticket-logs" would replace its @everyone overwrite and make its
// history readable for every member. Private = hidden from @everyone and not already opened to
// one of the `openTo` role IDs (Member). Such a channel lands in `hold` (never deleted) and a new
// channel is created.
export function matchStructure(channels, { journal = {}, env = {}, guild = {}, community = false, news = false, noHide = [], openTo = [] } = {}) {
  const used = new Set();
  const byKey = {};
  const cats = {};
  const notes = [];
  const ambiguous = new Map();
  const hold = new Map();
  const special = new Set([...visibleSpecialChannels(guild).keys(), ...noHide]);
  const byId = new Map(channels.map((c) => [c.id, c]));
  const hiddenFromEveryone = (c) => [c, byId.get(c.parent_id)].filter(Boolean).some((x) => (x.permission_overwrites ?? [])
    .some((o) => o.id === guild.id && Number(o.type ?? 0) === 0 && (BigInt(o.deny ?? 0) & P.VIEW_CHANNEL) !== 0n));
  const openToMembers = (c) => [c, byId.get(c.parent_id)].filter(Boolean).some((x) => (x.permission_overwrites ?? [])
    .some((o) => openTo.includes(o.id) && Number(o.type ?? 0) === 0 && (BigInt(o.allow ?? 0) & P.VIEW_CHANNEL) !== 0n));
  const private_ = (c) => hiddenFromEveryone(c) && !openToMembers(c);
  const take = (c) => { used.add(c.id); return c; };
  const free = (c) => c && !used.has(c.id);

  for (const cat of STRUCTURE) {
    const j = byId.get(journal.channels?.[`cat:${catKey(cat)}`]?.id);
    const names = new Set([plainName(cat.name), plainName(catKey(cat)), ...(CAT_ALIASES[catKey(cat)] ?? [])]);
    const hit = free(j) && j.type === 4 ? j
      : channels.find((c) => c.type === 4 && free(c) && names.has(plainName(c.name)));
    cats[catKey(cat)] = hit ? take(hit) : null;
  }

  const pending = [];
  for (const ch of STRUCTURE_CHANNELS) {
    const want = targetType(ch, { community, news });
    const hidden = ch.access.everyone === null;
    const open = ['everyone', 'member', 'kunde'].some((a) => ch.access[a] != null);
    const fits = (c) => free(c) && c.type !== 4 && compatible(c.type, want) && !(hidden && special.has(c.id));
    // A private channel never becomes a channel members can see: its whole history would turn
    // readable (an old #staff adopted as #changelog). Only the journal, which names channels
    // this tool created itself, skips this check.
    const exposes = (c) => open && !!c && private_(c);
    const ok = (c) => fits(c) && !exposes(c);
    const refuse = (c, how) => notes.push(`#${c.name} (${how}) ist für @everyone unsichtbar und wird nicht als ${ch.name} übernommen, sein Verlauf würde öffentlich; ${ch.name} wird neu angelegt`);
    const j = byId.get(journal.channels?.[ch.key]?.id);
    if (fits(j)) { byKey[ch.key] = take(j); continue; }
    if (j && hidden && special.has(j.id) && free(j)) {
      notes.push(`#${j.name} ist ein Kanal, den @everyone sehen muss (Regeln, System, AFK oder Onboarding), ${ch.name} ist künftig `
        + `für @everyone unsichtbar: #${j.name} bleibt, ${ch.name} wird neu angelegt. Vorher in den Servereinstellungen einen sichtbaren Kanal wählen (z. B. 📌・welcome)`);
    }
    const envId = ENV_IDS[ch.key] && env[ENV_IDS[ch.key]];
    if (envId) {
      const c = byId.get(envId);
      if (ok(c)) { byKey[ch.key] = take(c); continue; }
      if (fits(c) && exposes(c)) refuse(c, ENV_IDS[ch.key]);
      else notes.push(`${ENV_IDS[ch.key]}=${envId} ${c ? `(#${c.name}, ${TYPE_LABEL[c.type] ?? c.type}) passt nicht zu ${ch.name}` : 'gibt es nicht'}; gesucht wird per Name`);
    }
    if (ch.key === 'changelog') {
      const rel = byId.get(RELEASE_CHANNEL_ID);
      if (ok(rel)) { byKey[ch.key] = take(rel); continue; }
      if (fits(rel) && exposes(rel)) refuse(rel, 'alter Release-Kanal');
    }
    pending.push({ ch, want, ok: fits });
  }
  // The proposal's own name first, aliases only when no channel has it, a name pattern last.
  const candidates = {
    name: (ch, c) => [ch.key, plainName(ch.name)].includes(plainName(c.name)),
    alias: (ch, c) => (ALIASES[ch.key] ?? []).includes(plainName(c.name)),
    pattern: (ch, c) => !!PATTERNS[ch.key]?.test(plainName(c.name)),
  };
  for (const pass of Object.keys(candidates)) {
    for (const { ch, ok } of pending) {
      if (byKey[ch.key] !== undefined) continue;
      let hits = channels.filter((c) => ok(c) && candidates[pass](ch, c));
      if (['everyone', 'member', 'kunde'].some((a) => ch.access[a] != null)) {
        for (const h of hits.filter(private_)) {
          hold.set(h.id, `für @everyone unsichtbar, nicht als ${ch.name} übernommen (sein Verlauf würde öffentlich); bleibt`);
          notes.push(`#${h.name} passt zu ${ch.name}, ist aber für @everyone unsichtbar: wird nicht übernommen und bleibt; ${ch.name} wird neu angelegt`);
        }
        hits = hits.filter((h) => !private_(h));
      }
      if (hits.length === 1) byKey[ch.key] = take(hits[0]);
      else if (hits.length > 1) {
        byKey[ch.key] = null;
        for (const h of hits) ambiguous.set(h.id, ch.name);
        notes.push(`${ch.name}: mehrere Kandidaten (${hits.map((h) => '#' + h.name).join(', ')}), lege neu an; keiner davon wird gelöscht. `
          + 'Einen übernehmen: seine ID per Umgebung setzen (siehe README)');
      }
    }
  }
  for (const { ch } of pending) byKey[ch.key] ??= null;
  // The community rules channel moves into #regeln (visible to @everyone, as Discord needs it).
  const rules = byId.get(guild.rules_channel_id);
  const regeln = pending.find((p) => p.ch.key === 'regeln');
  if (regeln && !byKey.regeln && regeln.ok(rules)) {
    byKey.regeln = take(rules);
    notes.push(`#${rules.name} ist der Regelkanal der Community und wird zu ${regeln.ch.name}`);
  }
  for (const id of used) { ambiguous.delete(id); hold.delete(id); }
  return { byKey, cats, used, notes, ambiguous, hold };
}

// Existing channels and categories that are not part of the new structure, split into what
// --delete-old removes and what always stays (with the reason).
//   protect:  Map id -> reason, channels that must stay (worker's ticket channel, onboarding, ...)
//   threads:  Map parent id -> number of threads, active and archived, or null when the active
//             ones could not be read at all
//   threadErrors: Map channel id -> why its archived threads could not be read
//   force:    names or IDs from --force-delete; only overrides threads that were counted.
// Fail closed: a channel whose threads could not be read is never deleted, --force-delete or not.
const THREAD_TYPES = [0, 5, 15, 16];
export function planOld(channels, match, { guild = {}, keep = [], force = [], protect = new Map(), threads = new Map(), threadErrors = new Map() } = {}) {
  const required = new Map([...specialChannels(guild)].map(([id, why]) => [id, `${why}, von Discord benötigt`]));
  for (const [id, why] of protect) if (!required.has(id)) required.set(id, why);
  const set = (list) => new Set(list.map((k) => k.toLowerCase()));
  const named = (s) => (c) => s.has(c.id) || s.has(c.name.toLowerCase()) || s.has(plainName(c.name));
  const kept = named(set(keep));
  const forced = named(set(force));
  const remove = [];
  const stay = [];
  const rest = channels.filter((c) => !match.used.has(c.id));
  for (const c of rest.filter((x) => x.type !== 4)) {
    const count = threads?.get(c.id) ?? 0;
    const unreadable = threadErrors.get(c.id) ?? (threads === null && THREAD_TYPES.includes(c.type) ? 'aktive Threads nicht lesbar' : null);
    if (required.has(c.id)) stay.push({ ch: c, why: required.get(c.id) });
    else if (match.ambiguous?.has(c.id)) stay.push({ ch: c, why: `einer von mehreren Kandidaten für ${match.ambiguous.get(c.id)}, wird nie gelöscht` });
    else if (match.hold?.has(c.id)) stay.push({ ch: c, why: match.hold.get(c.id) });
    else if (kept(c)) stay.push({ ch: c, why: '--keep' });
    else if (unreadable) stay.push({ ch: c, why: `${unreadable}; bleibt, auch mit --force-delete` });
    else if (count && !forced(c)) {
      stay.push({ ch: c, why: `${count} Thread(s), aktiv oder archiviert; löschen nur mit --force-delete ${c.name}` });
    } else remove.push(c);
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

// Role names before the English redesign (2026-12-09): such a role is adopted and renamed, never
// duplicated. The journal (by key) comes first anyway.
export const ROLE_ALIASES = { kunde: ['Kunde'], updates: ['Benachrichtigungen'] };

export function matchRole(roles, def, journal = {}) {
  const j = journal.roles?.[def.key]?.id && roles.find((r) => r.id === journal.roles[def.key].id);
  if (j) return j;
  if (def.key === 'admin') {
    const byId = roles.find((r) => r.id === ADMIN_ROLE_ID);
    if (byId) return byId;
  }
  const named = (n) => roles.find((r) => !r.managed && r.name.toLowerCase() === n.toLowerCase());
  return [def.name, ...(ROLE_ALIASES[def.key] ?? [])].map(named).find(Boolean) ?? null;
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
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
