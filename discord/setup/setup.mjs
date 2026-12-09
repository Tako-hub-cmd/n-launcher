// Nexus server setup via the Discord API. See discord/assets/README.md for usage.
//
//   node discord/setup/setup.mjs [--only images,emojis,stickers,roles,topics,posts] [--post]
//                                [--apply] [--rollback] [--show-content] [--force-guild]
//
//   Redesign 2026-12 (discord/design/): rebuilds roles, channels and posts from the approved proposal.
//   node discord/setup/setup.mjs --redesign [--apply] [--delete-old [--force-delete a,b]] [--keep a,b]
//                                [--only roles,emojis,stickers,channels,images,posts,delete]
//                                [--download-url URL --download-file PATH [--download-version X]]
//
// Without --apply nothing is changed. Every change is recorded in applied.json in the state
// directory (%USERPROFILE%\nexus-discord-state, or NEXUS_SETUP_STATE_DIR), outside the repository.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_GUILD_ID, EMOJI_NAMES, STICKERS, ROLE_ICONS, IMAGES, EMOJI_SLOTS, STICKER_SLOTS,
  validateAssets, AssetError, emojiForChannel, resolveChannel, emojiTag, topicWith,
  slotPlan, stickerPlan, auditReason, isRetryableStatus, isIdempotent, createOnce, markChunks, findMarked, readDevVar, parseArgs,
} from './lib.mjs';
import { POSTS, buildPost } from './content.mjs';
import { emptyJournal, loadJournal, saveJournal, journalIsEmpty } from './journal.mjs';
import { POSTS as DESIGN_POSTS, TEMPLATES, resolveText } from '../design/embeds.mjs';
import {
  STRUCTURE, ROLES, STRUCTURE_CHANNELS, TYPE_LABEL, permNames, accessSummary, overwritesFor, categoryAccess,
  sameOverwrites, matchStructure, planOld, channelBackup, colorInt, matchRole, postNeeds, footerText,
  renderMessage, findByFooter, formatSize, targetType, mergeOverwrites, visibleSpecialChannels, catKey, wranglerValues, P as CH_PERM,
} from './redesign.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPORT = join(HERE, '..', 'assets', 'export');
const CONTRACT = join(HERE, '..', '..', 'loader', 'api', 'contract.json');
const PACKAGE = join(HERE, '..', '..', 'package.json');
const WRANGLER = join(HERE, '..', '..', 'worker', 'wrangler.toml');
const API = 'https://discord.com/api/v10';
const CDN = 'https://cdn.discordapp.com';

// Journal and backups live outside the repository, so a checkout, a worktree cleanup or a
// `git clean` never takes them. Read at call time, so tests can point each run elsewhere.
export function statePaths(env = process.env) {
  const dir = env.NEXUS_SETUP_STATE_DIR || join(env.USERPROFILE || homedir(), 'nexus-discord-state');
  return { dir, journal: join(dir, 'applied.json'), backup: join(dir, 'backup') };
}
// Where they lived before; copied over once (never moved) when the new place is still empty.
const LEGACY_STATE = { journal: join(HERE, 'applied.json'), backup: join(HERE, 'backup') };

const pinPath = (channelId, messageId) => `/channels/${channelId}/messages/pins/${messageId}`;
const CAT_LABEL = { roles: 'Rollen', emojis: 'Emojis', stickers: 'Sticker', channels: 'Kanäle', images: 'Bilder', topics: 'Themen', posts: 'Beiträge', delete: 'Löschen' };

const PERM = {
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MENTION_EVERYONE: 1n << 17n,
  MANAGE_ROLES: 1n << 28n,
  MANAGE_GUILD_EXPRESSIONS: 1n << 30n,
  CREATE_GUILD_EXPRESSIONS: 1n << 43n,
  PIN_MESSAGES: 1n << 51n,
  MANAGE_THREADS: 1n << 34n,
  CREATE_PRIVATE_THREADS: 1n << 36n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
};

const IMAGE_LABEL = { icon: 'Server-Icon', banner: 'Banner', splash: 'Einladungs-Hintergrund' };
const IMAGE_TIER = { banner: 2, splash: 1 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => { console.error(msg); process.exit(1); };
const dataUri = (buf) => `data:image/png;base64,${buf.toString('base64')}`;
const readAsset = (rel) => (existsSync(join(EXPORT, rel)) ? readFileSync(join(EXPORT, rel)) : null);
const thrower = (msg) => { throw new Error(msg); };

class ApiError extends Error {
  constructor(method, path, status, text) {
    super(`${method} ${path} -> ${status} ${text.slice(0, 300)}`);
    this.status = status;
  }
}

// 429 is always retried: Discord did not process the request. Network errors and 5xx are
// retried only for idempotent methods; for POST they come back as .uncertain so the caller
// can check whether the object was created before trying again (createOnce).
function makeApi(token) {
  const reason = auditReason('Nexus Server-Setup');
  return async function api(method, path, body, form) {
    let backoff = 1000;
    const uncertain = async (err) => {
      await sleep(backoff);
      err.uncertain = true;
      throw err;
    };
    for (let attempt = 1; ; attempt++) {
      const headers = { Authorization: `Bot ${token}`, 'X-Audit-Log-Reason': reason };
      if (body && !form) headers['Content-Type'] = 'application/json';
      let res;
      try {
        res = await fetch(API + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
      } catch (err) {
        if (!isIdempotent(method)) return uncertain(err);
        if (attempt >= 5) throw err;
        await sleep(backoff); backoff *= 2; continue;
      }
      if (res.status === 429 && attempt < 8) {
        const j = await res.json().catch(() => ({}));
        await sleep((j.retry_after ?? 2) * 1000 + 300);
        continue;
      }
      if (isRetryableStatus(res.status)) {
        if (!isIdempotent(method)) return uncertain(new ApiError(method, path, res.status, await res.text()));
        if (attempt < 5) { await sleep(backoff); backoff *= 2; continue; }
      }
      if (!res.ok) throw new ApiError(method, path, res.status, await res.text());
      return res.status === 204 ? null : res.json();
    }
  };
}

async function backupImage(url, name, dir) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Sicherung von ${url} fehlgeschlagen: ${res.status}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), Buffer.from(await res.arrayBuffer()));
  return `backup/${name}`;
}

const MISSING_BACKUP = (rel) => `Sicherung ${rel} fehlt, Bild bleibt; Journal-Eintrag bleibt für einen späteren Lauf`;

export async function main() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) fail(`Node ${process.versions.node} ist zu alt: fetch, FormData und Blob brauchen Node 18 oder neuer.`);

  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { fail(err.message); }

  const guildId = process.env.GUILD_ID ?? EXPECTED_GUILD_ID;
  if (guildId !== EXPECTED_GUILD_ID && !args.forceGuild) {
    fail(`GUILD_ID=${guildId} ist nicht der Nexus-Server (${EXPECTED_GUILD_ID}). Abbruch; nur mit --force-guild weiter.`);
  }

  if (!args.rollback) {
    try { validateAssets(readAsset); } catch (err) {
      if (err instanceof AssetError) fail(err.message);
      throw err;
    }
  }

  // Cloudflare never returns a secret's value, so the local copy is worker/.dev.vars
  // (the same file wrangler dev uses). The environment variable wins when set.
  const devVars = join(HERE, '..', '..', 'worker', '.dev.vars');
  const token = process.env.DISCORD_BOT_TOKEN
    || (existsSync(devVars) ? readDevVar(readFileSync(devVars, 'utf8'), 'DISCORD_BOT_TOKEN') : null);
  if (!token) fail('DISCORD_BOT_TOKEN fehlt: weder als Umgebungsvariable gesetzt noch in worker/.dev.vars.');
  const api = makeApi(token);
  const paths = statePaths();

  const guild = await api('GET', `/guilds/${guildId}`);
  if (guild.id !== EXPECTED_GUILD_ID && !args.forceGuild) fail(`Guild ${guild.id} (${guild.name}) ist nicht der Nexus-Server. Abbruch.`);

  // A journal from before the move (discord/setup/applied.json) is copied once; the plan only reads it.
  let journalFile = paths.journal;
  if (!process.env.NEXUS_SETUP_STATE_DIR && !existsSync(paths.journal) && existsSync(LEGACY_STATE.journal)) {
    if (args.apply) {
      await mkdir(paths.dir, { recursive: true });
      await copyFile(LEGACY_STATE.journal, paths.journal);
      if (existsSync(LEGACY_STATE.backup)) await cp(LEGACY_STATE.backup, paths.backup, { recursive: true });
      console.log(`Hinweis: altes Journal und backup/ aus ${HERE} nach ${paths.dir} kopiert; die alten Dateien bleiben.`);
    } else {
      journalFile = LEGACY_STATE.journal;
      console.log(`Hinweis: Journal liegt noch in ${HERE}; --apply kopiert es nach ${paths.dir}.`);
    }
  }
  let journal = await loadJournal(journalFile);
  if (journal && journal.guild !== guild.id) fail(`applied.json gehört zu Guild ${journal.guild}, nicht zu ${guild.id}. Abbruch.`);
  journal ??= emptyJournal(guild.id);
  const save = () => saveJournal(paths.journal, journal);

  const [me, channels, emojis, stickers] = await Promise.all([
    api('GET', '/users/@me'),
    api('GET', `/guilds/${guild.id}/channels`),
    api('GET', `/guilds/${guild.id}/emojis`),
    api('GET', `/guilds/${guild.id}/stickers`),
  ]);
  const member = await api('GET', `/guilds/${guild.id}/members/${me.id}`);
  const roles = guild.roles;
  const botRoles = roles.filter((r) => member.roles.includes(r.id));
  const perms = [roles.find((r) => r.id === guild.id), ...botRoles].reduce((p, r) => p | BigInt(r?.permissions ?? 0), 0n);
  const has = (bit) => (perms & PERM.ADMINISTRATOR) !== 0n || (perms & bit) !== 0n;
  const botTop = Math.max(0, ...botRoles.map((r) => r.position));
  const features = new Set(guild.features);
  const tier = guild.premium_tier;
  const emojiMap = new Map(emojis.filter((e) => e.name).map((e) => [e.name, e.id]));

  const yn = (b) => (b ? 'ja' : 'NEIN');
  console.log(`Server: ${guild.name} (${guild.id})  Boost-Stufe ${tier}  Bot: ${me.username}`);
  console.log(`Rechte: Server verwalten ${yn(has(PERM.MANAGE_GUILD))}, Ausdrücke ${yn(has(PERM.MANAGE_GUILD_EXPRESSIONS) || has(PERM.CREATE_GUILD_EXPRESSIONS))}, `
    + `Rollen ${yn(has(PERM.MANAGE_ROLES))}, Kanäle ${yn(has(PERM.MANAGE_CHANNELS))}, Nachrichten ${yn(has(PERM.SEND_MESSAGES))}, `
    + `Anheften ${yn(has(PERM.PIN_MESSAGES))}`);
  console.log('(Rechte aus den Rollen berechnet; Kanal-Überschreibungen sind nicht berücksichtigt.)');
  console.log(`Kategorien: ${[...args.cats].join(', ')}`);
  console.log(`Journal und Sicherungen: ${paths.dir}`);
  const mode = args.rollback ? 'RÜCKNAHME' : args.redesign ? `NEUAUFBAU${args.deleteOld ? ' MIT LÖSCHEN' : ''}` : 'EINRICHTUNG';
  console.log(`Modus: ${mode}, ${args.apply ? 'WIRD AUSGEFÜHRT' : 'NUR PLAN (--apply zum Ausführen)'}\n`);

  const steps = [];
  // local: the step only updates the journal and never writes to Discord.
  const step = (cat, label, run, skip = null, note = null, local = false) => steps.push({ cat, label, run, skip, note, local });
  const section = (cat, heading) => steps.push({ cat, heading });
  const info = (cat, text) => steps.push({ cat, info: text });
  const ignore404 = (p) => p.catch((err) => { if (err.status !== 404) throw err; });
  const c = {
    api, guild, me, channels, emojis, stickers, roles, features, tier, emojiMap, journal, save, step, section, info,
    has, perms, botTop, args, paths, ignore404,
  };

  let after = null;
  if (args.rollback) buildRollbackSteps(c);
  else if (args.redesign) after = await buildRedesignSteps(c);
  else await buildSetupSteps(c);

  // One line up front: which steps of this run write to Discord (at most; some find nothing to do).
  const writing = new Map();
  for (const s of steps) {
    if (s.run && !s.skip && !s.local && args.cats.has(s.cat)) writing.set(s.cat, (writing.get(s.cat) ?? 0) + 1);
  }
  const summary = [...writing].map(([cat, n]) => `${CAT_LABEL[cat] ?? cat} ${n}`).join(', ') || 'keine';
  console.log(`\n${args.apply ? 'Schreibende Schritte in diesem Lauf' : 'Mit --apply schreibende Schritte'} (höchstens): ${summary}`);

  let failed = 0;
  for (const s of steps) {
    if (!args.cats.has(s.cat)) continue;
    if (s.heading) { console.log(`\n${s.heading}`); continue; }
    if (s.info) { console.log(`     ${s.info}`); continue; }
    if (s.skip) { console.log(`  –  ${s.label}  (${s.skip})`); continue; }
    if (!args.apply) { console.log(`  ○  ${s.label}${s.note ? `  (${s.note})` : ''}`); continue; }
    try {
      const r = await s.run();
      console.log(typeof r === 'string' ? `  –  ${s.label}  (${r})` : `  ✓  ${s.label}`);
    } catch (err) {
      failed++;
      console.log(`  ✗  ${s.label}\n       ${err.message.slice(0, 300)}`);
    }
  }
  if (args.apply && after) after();
  if (args.apply) console.log(`\nJournal: ${paths.journal}`);
  if (failed) { console.log(`\n${failed} Schritt(e) fehlgeschlagen. Das Journal ist aktuell; derselbe Befehl setzt fort (oder --only <kategorie>).`); process.exit(1); }
}

// --- steps shared by both modes ---------------------------------------------------------

// Ticket threads: warnings only, the post is still set. Role permissions only (has());
// channel overrides on #tickets are not evaluated, as for every other check here.
function ticketWarnings(has, staffRoles) {
  const out = [];
  const threadPerms = [
    [PERM.CREATE_PRIVATE_THREADS, 'Private Threads erstellen'],
    [PERM.SEND_MESSAGES_IN_THREADS, 'In Threads senden'],
    [PERM.MANAGE_THREADS, 'Threads verwalten'],
  ].filter(([bit]) => !has(bit)).map(([, name]) => `„${name}"`);
  if (threadPerms.length) out.push(`Bot fehlt ${threadPerms.join(', ')}: Ticket-Threads lassen sich nicht (vollständig) anlegen oder führen.`);
  // A private thread only pulls in a role through a mention, which needs a mentionable role
  // or the bot's „Alle Rollen erwähnen".
  const unmentionable = staffRoles.filter((r) => r && !r.mentionable).map((r) => `„${r.name}"`);
  if (unmentionable.length && !has(PERM.MENTION_EVERYONE)) {
    out.push(`Rolle ${unmentionable.join(', ')} ist nicht erwähnbar und dem Bot fehlt „Alle Rollen erwähnen": Tickets holen diese Rolle nicht in den Thread.`);
  }
  return out;
}

function imageSteps(c) {
  const { api, guild, features, journal, save, step, has, paths } = c;
  const needGuild = has(PERM.MANAGE_GUILD) ? null : 'Bot fehlt „Server verwalten"';
  for (const img of IMAGES) {
    const skip = needGuild ?? (img.feature && !features.has(img.feature) ? `erst ab Boost-Stufe ${IMAGE_TIER[img.key]}` : null);
    step('images', `${IMAGE_LABEL[img.key]} setzen`, async () => {
      if (!journal.images[img.key]) {
        const oldHash = guild[img.key] ?? null;
        const backup = oldHash ? await backupImage(`${CDN}/${img.cdn}/${guild.id}/${oldHash}.png?size=4096`, `${img.key}.png`, paths.backup) : null;
        journal.images[img.key] = { oldHash, backup, set: false };
        await save();
      }
      await api('PATCH', `/guilds/${guild.id}`, { [img.key]: dataUri(readAsset(img.file)) });
      journal.images[img.key].set = true;
      await save();
    }, skip, guild[img.key] && !journal.images[img.key] ? 'bisheriges Bild wird nach backup/ gesichert' : null);
  }
}

// Returns willHave(name): the emoji exists or this run uploads it.
function emojiSteps(c, wanted) {
  const { api, guild, emojis, emojiMap, journal, save, step, has, tier, args } = c;
  const needExpr = has(PERM.MANAGE_GUILD_EXPRESSIONS) || has(PERM.CREATE_GUILD_EXPRESSIONS) ? null : 'Bot fehlt „Ausdrücke erstellen"';
  const staticCount = emojis.filter((e) => !e.animated).length;
  const emojiLimit = EMOJI_SLOTS[tier] ?? EMOJI_SLOTS[0];
  const ePlan = slotPlan(wanted, new Set(emojiMap.keys()), staticCount, emojiLimit);
  for (const n of wanted) {
    if (ePlan.exists.includes(n)) { step('emojis', `Emoji ${n}`, null, 'existiert schon'); continue; }
    step('emojis', `Emoji ${n} hochladen`, async () => {
      const e = await createOnce(
        () => api('POST', `/guilds/${guild.id}/emojis`, { name: n, image: dataUri(readAsset(`emoji/${n}.png`)), roles: [] }),
        async () => (await api('GET', `/guilds/${guild.id}/emojis`)).find((x) => x.name === n),
      );
      emojiMap.set(n, e.id);
      journal.emojis[n] = e.id;
      await save();
    }, needExpr ?? (ePlan.noSlot.includes(n) ? `kein freier Platz (${staticCount}/${emojiLimit})` : null));
  }
  return (n) => emojiMap.has(n) || (args.cats.has('emojis') && !needExpr && ePlan.create.includes(n));
}

const STICKER_FIELD = { name: 'Name', description: 'Beschreibung', tags: 'Tags' };

function stickerSteps(c) {
  const { api, guild, stickers, journal, save, step, has, tier } = c;
  const needExpr = has(PERM.MANAGE_GUILD_EXPRESSIONS) || has(PERM.CREATE_GUILD_EXPRESSIONS) ? null : 'Bot fehlt „Ausdrücke erstellen"';
  const stickerLimit = STICKER_SLOTS[tier] ?? STICKER_SLOTS[0];
  let slots = stickerLimit - stickers.length;
  for (const { s, have, jKey, diff } of stickerPlan(stickers, journal)) {
    if (have) {
      const rekey = jKey !== null && jKey !== s.name;
      if (!diff.length && !rekey) { step('stickers', `Sticker „${s.name}"`, null, 'existiert schon'); continue; }
      const label = have.name !== s.name ? `Sticker „${have.name}" → „${s.name}" umbenennen` : `Sticker „${s.name}" aktualisieren`;
      step('stickers', label, async () => {
        if (diff.length) await api('PATCH', `/guilds/${guild.id}/stickers/${have.id}`, { name: s.name, description: s.description, tags: s.tags });
        if (rekey) { delete journal.stickers[jKey]; journal.stickers[s.name] = have.id; }
        if (jKey !== null) await save();
      }, diff.length ? needExpr : null,
      diff.length ? `ändert: ${diff.map((k) => STICKER_FIELD[k]).join(', ')}; derselbe Sticker, keine Kopie` : 'nur Journal-Eintrag', !diff.length);
      continue;
    }
    const noSlot = slots <= 0;
    if (!noSlot) slots--;
    step('stickers', `Sticker „${s.name}" hochladen`, async () => {
      const form = () => {
        const f = new FormData();
        f.append('name', s.name);
        f.append('description', s.description);
        f.append('tags', s.tags);
        f.append('file', new Blob([readAsset(`stickers/${s.file}.png`)], { type: 'image/png' }), `${s.file}.png`);
        return f;
      };
      const created = await createOnce(
        () => api('POST', `/guilds/${guild.id}/stickers`, null, form()),
        async () => (await api('GET', `/guilds/${guild.id}/stickers`)).find((x) => x.name === s.name),
      );
      journal.stickers[s.name] = created.id;
      await save();
    }, needExpr ?? (noSlot ? `kein freier Platz (${stickers.length}/${stickerLimit})` : null));
  }
}

// Sets a role icon; the previous icon is saved to backup/ first, once.
function roleIconRun(c, role, file) {
  const { api, guild, journal, save, paths } = c;
  return async () => {
    if (!journal.roleIcons[role.id]) {
      const backup = role.icon ? await backupImage(`${CDN}/role-icons/${role.id}/${role.icon}.png?size=256`, `role_${role.id}.png`, paths.backup) : null;
      journal.roleIcons[role.id] = { name: role.name, oldHash: role.icon ?? null, oldUnicode: role.unicode_emoji ?? null, backup, set: false };
      await save();
    }
    await api('PATCH', `/guilds/${guild.id}/roles/${role.id}`, { icon: dataUri(readAsset(file)), unicode_emoji: null });
    journal.roleIcons[role.id].set = true;
    await save();
  };
}

// --- setup before the redesign (text posts, topics) ----------------------------------------

async function buildSetupSteps(c) {
  const { api, me, channels, roles, features, emojiMap, journal, save, step, has, botTop, args, ignore404 } = c;
  const contract = JSON.parse(readFileSync(CONTRACT, 'utf8'));
  const env = process.env;

  // Channels for posts and in-text references: chosen and shown before anything is written.
  const targets = {
    faq: resolveChannel(channels, { label: '#faq', envId: env.FAQ_CHANNEL_ID, exact: ['faq'], pattern: /faq/ }),
    regeln: resolveChannel(channels, { label: '#regeln', envId: env.RULES_CHANNEL_ID, exact: ['regeln', 'rules'], pattern: /regel|rules/ }),
    fehlercodes: resolveChannel(channels, { label: '#fehlercodes', envId: env.ERROR_CHANNEL_ID, exact: ['fehlercodes'], pattern: /fehlercode|error-?codes?/ }),
    tickets: resolveChannel(channels, { label: '#tickets', envId: env.TICKET_CHANNEL_ID, exact: ['tickets', 'ticket'], pattern: /ticket/ }),
  };
  const refs = {
    ...targets,
    download: resolveChannel(channels, { label: '#download', envId: env.DOWNLOAD_CHANNEL_ID, exact: ['download', 'downloads'], pattern: /download/ }),
  };
  console.log('Kanäle:');
  for (const [k, r] of Object.entries(refs)) console.log(`  ${k.padEnd(12)} ${r.channel ? '#' + r.channel.name + ' (' + r.channel.id + ')' : '—'}  [${r.how}]`);
  console.log('');
  const channelRef = (key) => (refs[key]?.channel ? `<#${refs[key].channel.id}>` : `#${key}`);

  if (args.cats.has('posts') && targets.tickets.channel) {
    const staff = ROLE_ICONS.filter((ri) => ri.label === 'Admin' || ri.label === 'Team').map((ri) => roles.find(ri.match));
    for (const w of ticketWarnings(has, staff)) console.log(`Warnung: ${w}\n`);
  }

  imageSteps(c);
  const willHave = emojiSteps(c, EMOJI_NAMES);
  stickerSteps(c);

  // Role icons.
  for (const ri of ROLE_ICONS) {
    const role = roles.find(ri.match);
    const skip = !role ? `Rolle ${ri.label} nicht gefunden`
      : !features.has('ROLE_ICONS') ? 'erst ab Boost-Stufe 2'
      : !has(PERM.MANAGE_ROLES) ? 'Bot fehlt „Rollen verwalten"'
      : role.position >= botTop ? `Bot-Rolle steht nicht über „${role.name}"`
      : null;
    step('roles', `Rollen-Icon ${ri.label}${role ? ` (${role.name})` : ''}`, role ? roleIconRun(c, role, `roles/${ri.file}.png`) : null, skip);
  }

  // Channel topics. Custom emojis cannot appear in channel names, so the topic carries them.
  const needCh = has(PERM.MANAGE_CHANNELS) ? null : 'Bot fehlt „Kanäle verwalten"';
  const unmatched = [];
  for (const ch of channels.filter((x) => [0, 5, 15].includes(x.type)).sort((a, b) => a.position - b.position)) {
    const name = emojiForChannel(ch);
    if (!name) { unmatched.push(`#${ch.name}`); continue; }
    const current = emojiTag(name, emojiMap);
    const skip = needCh
      ?? (!willHave(name) ? `Emoji ${name} fehlt` : null)
      ?? (current && topicWith(ch.topic, current) === ch.topic ? 'schon aktuell' : null);
    step('topics', `Thema #${ch.name} → ${name}`, async () => {
      const tag = emojiTag(name, emojiMap);
      if (!tag) return `Emoji ${name} fehlt`;
      const topic = topicWith(ch.topic, tag);
      if (topic === ch.topic) return 'schon aktuell';
      if (!journal.topics[ch.id]) { journal.topics[ch.id] = { name: ch.name, old: ch.topic ?? null }; await save(); }
      await api('PATCH', `/channels/${ch.id}`, { topic });
    }, skip);
  }
  if (unmatched.length && args.cats.has('topics')) step('topics', `Ohne Emoji (bewusst): ${unmatched.join(', ')}`, null, 'keine Zuordnung');

  // Posts: #faq, #regeln, #fehlercodes. Edited in place on later runs, first message pinned.
  const canPin = has(PERM.PIN_MESSAGES);
  // Preview uses the exact form the message will have; emojis not yet created get ID 0.
  const previewTag = (n) => emojiTag(n, emojiMap) ?? `<:${n}:0>`;
  const marked = (key, ctx) => markChunks(key, buildPost(key, contract, ctx));

  // Own messages of a post, found by their "-# key i/n" marker. Journal IDs win when the
  // journal belongs to this channel.
  async function existingIds(key, channel) {
    const rec = journal.posts[key];
    if (rec?.channelId === channel.id) return rec.messageIds;
    const msgs = await api('GET', `/channels/${channel.id}/messages?limit=100`);
    return findMarked(msgs, me.id, key);
  }

  for (const key of Object.keys(POSTS)) {
    const { channel, how } = targets[key];
    const preview = marked(key, { tag: previewTag, channel: channelRef });
    if (args.showContent) {
      console.log(`----- ${key} (${preview.length} Nachricht(en)) -----`);
      preview.forEach((p, i) => console.log(`[${i + 1}/${preview.length}, ${p.length} Zeichen]\n${p}\n`));
    }
    const missing = POSTS[key].needs.filter((n) => !willHave(n));
    const skip = !channel ? `Kanal ${how}`
      : !has(PERM.SEND_MESSAGES) ? 'Bot fehlt „Nachrichten senden"'
      : missing.length ? `Emoji ${missing.join(', ')} fehlt`
      : null;
    let note = null;
    if (!skip && args.cats.has('posts')) {
      const ids = await existingIds(key, channel).catch(() => null);
      const edit = ids ? preview.filter((_, i) => ids[i]).length : 0;
      const extra = ids ? ids.slice(preview.length).filter(Boolean).length : 0;
      note = ids === null ? 'Verlauf nicht lesbar'
        : `${preview.length} Nachricht(en): ${edit} bearbeiten, ${preview.length - edit} neu${extra ? `, ${extra} überzählige löschen` : ''}`
          + `${canPin ? ', erste anheften' : ', ohne Anheften (Recht fehlt)'}`;
    }
    step('posts', `Beitrag in #${channel?.name ?? key}`, async () => {
      const tag = (n) => emojiTag(n, emojiMap);
      const gone = POSTS[key].needs.filter((n) => !tag(n));
      if (gone.length) return `Emoji ${gone.join(', ')} fehlt`;
      const chunks = marked(key, { tag, channel: channelRef });
      if (journal.posts[key]?.channelId !== channel.id) {
        journal.posts[key] = { channelId: channel.id, messageIds: await existingIds(key, channel), pinned: null };
        await save();
      }
      const rec = journal.posts[key];
      // The button sits on the last message; earlier ones are cleared in case an edit shortens the post.
      const { button } = POSTS[key];
      const body = (content, i) => ({
        content,
        allowed_mentions: { parse: [] },
        ...(button ? { components: i === chunks.length - 1
          ? [{ type: 1, components: [{ type: 2, style: 1, custom_id: button.custom_id, label: button.label }] }]
          : [] } : {}),
      });
      // A lost response to a message POST is resolved by looking for the marker of that position.
      const findPosted = (i) => async () => {
        const msgs = await api('GET', `/channels/${channel.id}/messages?limit=100`);
        const id = findMarked(msgs, me.id, key)[i];
        return id && !rec.messageIds.includes(id) ? { id } : null;
      };
      for (let i = 0; i < chunks.length; i++) {
        if (rec.messageIds[i]) {
          try { await api('PATCH', `/channels/${channel.id}/messages/${rec.messageIds[i]}`, body(chunks[i], i)); continue; }
          catch (err) { if (err.status !== 404) throw err; }
        }
        rec.messageIds[i] = (await createOnce(() => api('POST', `/channels/${channel.id}/messages`, body(chunks[i], i)), findPosted(i))).id;
        await save();
      }
      while (rec.messageIds.length > chunks.length) {
        const id = rec.messageIds.at(-1);
        if (id) await ignore404(api('DELETE', `/channels/${channel.id}/messages/${id}`));
        rec.messageIds.pop();
        await save();
      }
      if (canPin && rec.pinned !== rec.messageIds[0]) {
        await api('PUT', pinPath(channel.id, rec.messageIds[0]));
        rec.pinned = rec.messageIds[0];
        await save();
      }
    }, skip, note);
  }
}

// --- redesign 2026-12 ---------------------------------------------------------------------

// #download needs the real download address and the setup file (size and SHA-256 come from it).
// Without them the post is refused; nothing else depends on it.
function downloadConfig(args, env, version) {
  const url = args.downloadUrl ?? env.DOWNLOAD_URL;
  const file = args.downloadFile ?? env.DOWNLOAD_FILE;
  const how = 'nachholen mit --download-url <https://…> --download-file <Setup-Datei> (siehe README)';
  if (!url) return { ok: false, reason: `Download-Adresse fehlt; ${how}` };
  if (!/^https:\/\/\S+$/.test(url)) return { ok: false, reason: `Download-Adresse „${url}" beginnt nicht mit https://` };
  if (!file) return { ok: false, reason: `Setup-Datei für Größe und SHA-256 fehlt; ${how}` };
  if (!existsSync(file)) return { ok: false, reason: `Setup-Datei ${file} nicht gefunden` };
  const buf = readFileSync(file);
  return {
    ok: true,
    values: {
      version, url,
      released: String(Math.floor(statSync(file).mtimeMs / 1000)),
      size: formatSize(buf.length),
      sha256: createHash('sha256').update(buf).digest('hex'),
    },
  };
}

// Footers of the German posts (before 2026-12-09) whose area changed; without a journal entry a
// post found by one of them is edited into English instead of posted a second time.
const OLD_FOOTERS = { willkommen: 'Nexus · Willkommen', regeln: 'Nexus · Regeln', fehlercodes: 'Nexus · Fehlercodes' };

const ROLE_FIELD = { name: 'Name', color: 'Farbe', hoist: 'getrennt anzeigen' };
const CH_FIELD = { name: 'Name', type: 'Typ', topic: 'Thema', parent_id: 'Kategorie', position: 'Position', permission_overwrites: 'Rechte' };

function changedFields(have, want) {
  return Object.keys(want).filter((k) => {
    if (k === 'permission_overwrites') return !sameOverwrites(have[k], want[k]);
    if (k === 'topic') return (have.topic ?? '') !== (want.topic ?? '');
    if (k === 'parent_id') return (have.parent_id ?? null) !== (want.parent_id ?? null);
    return have[k] !== want[k];
  });
}
const snapshot = (ch) => ({
  name: ch.name, type: ch.type, topic: ch.topic ?? null, parent_id: ch.parent_id ?? null,
  position: ch.position, permission_overwrites: ch.permission_overwrites ?? [],
});

async function buildRedesignSteps(c) {
  const { api, guild, me, channels, roles, features, tier, emojiMap, journal, save, step, section, info, has, perms, botTop, args, paths, ignore404 } = c;
  const env = process.env;
  const community = features.has('COMMUNITY');
  const news = features.has('NEWS');
  const botPerms = has(PERM.ADMINISTRATOR) ? null : perms;
  const byId = new Map(channels.map((ch) => [ch.id, ch]));
  const version = args.downloadVersion ?? env.DOWNLOAD_VERSION ?? JSON.parse(readFileSync(PACKAGE, 'utf8')).version;
  const dl = downloadConfig(args, env, version);
  const canPin = has(PERM.PIN_MESSAGES);
  const canCh = !has(PERM.MANAGE_CHANNELS) ? 'Bot fehlt „Kanäle verwalten"'
    : !has(PERM.MANAGE_ROLES) ? 'Bot fehlt „Rollen verwalten" (nötig für Kanalrechte)' : null;
  const canRoles = has(PERM.MANAGE_ROLES) ? null : 'Bot fehlt „Rollen verwalten"';
  const iconsOk = features.has('ROLE_ICONS');
  const warnings = [];

  // The worker's ticket channel (environment or worker/wrangler.toml [vars]) is adopted as
  // #tickets when it fits and is never deleted.
  const wranglerTickets = existsSync(WRANGLER) ? wranglerValues(readFileSync(WRANGLER, 'utf8'), 'TICKET_CHANNEL_ID') : [];
  const ticketIds = [...new Set([env.TICKET_CHANNEL_ID, ...wranglerTickets].filter(Boolean))];
  const matchEnv = { ...env, TICKET_CHANNEL_ID: env.TICKET_CHANNEL_ID || wranglerTickets[0] };

  // Reads for the delete plan: active threads, and channels onboarding and AutoMod point at.
  // Onboarding and AutoMod fail closed: if either cannot be read, nothing is deleted.
  let active = new Map();
  try {
    const list = await api('GET', `/guilds/${guild.id}/threads/active`);
    for (const t of list.threads ?? []) active.set(t.parent_id, (active.get(t.parent_id) ?? 0) + 1);
  } catch (err) {
    active = null;
    warnings.push(`Aktive Threads nicht lesbar (${err.message.slice(0, 80)}): Text-, Ankündigungs- und Forenkanäle werden nicht gelöscht.`);
  }
  const protect = new Map(ticketIds.map((id) => [id, 'TICKET_CHANNEL_ID des Workers (Ticket-Knopf und Ticket-Threads)']));
  const protectOnce = (id, why) => { if (id && !protect.has(id)) protect.set(id, why); };
  const readFailures = [];
  const onboardingIds = [];
  try {
    const ob = await api('GET', `/guilds/${guild.id}/onboarding`);
    // Onboarding channels are never deleted. They only have to stay visible to @everyone while
    // onboarding is on: a disabled onboarding still stores its channels, which may then be hidden.
    const live = ob.enabled !== false;
    const use = (id, why) => { protectOnce(id, why); if (live) onboardingIds.push(id); };
    for (const id of ob.default_channel_ids ?? []) use(id, 'Standardkanal im Onboarding');
    for (const p of ob.prompts ?? []) {
      for (const o of p.options ?? []) for (const id of o.channel_ids ?? []) use(id, `im Onboarding verwendet („${p.title}")`);
    }
  } catch (err) {
    readFailures.push(`Onboarding nicht lesbar (${err.message.slice(0, 80)}); Abhilfe: dem Bot „Server verwalten" geben`);
  }
  try {
    const rules = await api('GET', `/guilds/${guild.id}/auto-moderation/rules`);
    for (const r of rules) for (const a of r.actions ?? []) protectOnce(a.metadata?.channel_id, `AutoMod-Meldekanal der Regel „${r.name}"`);
  } catch (err) {
    readFailures.push(`AutoMod-Regeln nicht lesbar (${err.message.slice(0, 80)}); Abhilfe: dem Bot „Server verwalten" geben`);
  }
  for (const f of readFailures) warnings.push(`${f}. Bis dahin löscht --delete-old nichts.`);

  // A channel already opened to the Member role is not private: it may be adopted again without
  // a journal (after the redesign every member channel is hidden from @everyone).
  const memberRole = matchRole(roles, ROLES.find((r) => r.key === 'member'), journal);
  const match = matchStructure(channels, { journal, env: matchEnv, guild, community, news, noHide: onboardingIds, openTo: memberRole ? [memberRole.id] : [] });

  // Threads of every channel that could go: active, archived public and (text channels, needs
  // „Threads verwalten") archived private, e.g. closed ticket threads. Unreadable = protected.
  const THREAD_TYPES = [0, 5, 15, 16];
  const threadInfo = new Map();
  const threadErrors = new Map();
  for (const ch of channels.filter((x) => !match.used.has(x.id) && THREAD_TYPES.includes(x.type))) {
    const t = { active: active?.get(ch.id) ?? 0, pub: 0, priv: 0, more: false };
    threadInfo.set(ch.id, t);
    try {
      const pub = await api('GET', `/channels/${ch.id}/threads/archived/public?limit=100`);
      t.pub = pub.threads?.length ?? 0;
      t.more ||= !!pub.has_more;
      if (ch.type === 0) {
        if (!has(PERM.MANAGE_THREADS)) throw new Error('Bot fehlt „Threads verwalten" für archivierte private Threads');
        const priv = await api('GET', `/channels/${ch.id}/threads/archived/private?limit=100`);
        t.priv = priv.threads?.length ?? 0;
        t.more ||= !!priv.has_more;
      }
    } catch (err) {
      threadErrors.set(ch.id, `archivierte Threads nicht lesbar (${err.message.slice(0, 80)})`);
    }
  }
  const threads = active === null ? null : new Map([...threadInfo].map(([id, t]) => [id, t.active + t.pub + t.priv]));
  const old = planOld(channels, match, { guild, keep: args.keep, force: args.force, protect, threads, threadErrors });
  const ids = {
    channels: Object.fromEntries(STRUCTURE_CHANNELS.map((ch) => [ch.key, match.byKey[ch.key]?.id ?? null])),
    cats: Object.fromEntries(STRUCTURE.map((cat) => [catKey(cat), match.cats[catKey(cat)]?.id ?? null])),
    roles: Object.fromEntries(ROLES.map((r) => [r.key, matchRole(roles, r, journal)?.id ?? null])),
  };
  // In the plan, roles and categories this run creates have no ID yet: "neu" stands in, so the
  // plan shows those fields as changing.
  const audienceIds = (plan = false) => {
    const r = (k) => ids.roles[k] ?? (plan ? 'neu' : null);
    return { everyone: guild.id, member: r('member'), kunde: r('kunde'), team: r('team'), admin: r('admin'), bot: me.id };
  };
  // Overwrites as proposed; an adopted channel keeps those of roles and members the proposal
  // does not mention (merged, not replaced).
  const owFor = (access, existing, plan = false) => {
    const ours = overwritesFor(access, audienceIds(plan), botPerms).overwrites;
    return existing ? mergeOverwrites(existing.permission_overwrites, ours, Object.values(audienceIds(plan))) : { overwrites: ours, foreign: [] };
  };
  const owName = (o) => (o.type === 1 ? `Mitglied ${o.id}` : `Rolle „${roles.find((r) => r.id === o.id)?.name ?? o.id}"`);
  const foreignNote = (foreign) => (foreign.length ? `bleiben: Rechte für ${foreign.map(owName).join(', ')}` : null);
  const pinned = DESIGN_POSTS.filter((p) => p.kind === 'pinned');
  const above = (r) => r.position >= botTop;

  // Warnings: everything the bot cannot do, what a low boost level skips, what the server lacks.
  const missingPerm = [
    [PERM.MANAGE_CHANNELS, 'Kanäle verwalten', 'Kanäle und Kategorien werden weder angelegt, geändert noch gelöscht'],
    [PERM.MANAGE_ROLES, 'Rollen verwalten', 'Rollen, Rollen-Icons und Kanalrechte bleiben unverändert; ohne Rollen wird nichts gelöscht'],
    [PERM.MANAGE_GUILD, 'Server verwalten', 'Icon, Banner und Einladungs-Hintergrund bleiben'],
    [PERM.SEND_MESSAGES, 'Nachrichten senden', 'keine Beiträge'],
  ].filter(([bit]) => !has(bit));
  if (!has(PERM.MANAGE_GUILD_EXPRESSIONS) && !has(PERM.CREATE_GUILD_EXPRESSIONS)) missingPerm.push([0n, 'Ausdrücke verwalten', 'keine Emojis und Sticker; Beiträge, die neue Emojis brauchen, entfallen']);
  for (const [, name, effect] of missingPerm) warnings.push(`Bot fehlt „${name}": ${effect}.`);
  if (!canPin) warnings.push('Bot fehlt „Nachrichten anheften" (oder Administrator): Beiträge werden nicht angeheftet.');
  const dummy = { everyone: '1', member: '1', kunde: '1', team: '1', admin: '1', bot: '1' };
  const dropped = STRUCTURE_CHANNELS.reduce((d, ch) => d | overwritesFor(ch.access, dummy, botPerms).dropped, 0n);
  if (dropped) warnings.push(`Bot fehlt ${permNames(dropped).join(', ')}: Discord lässt nur Rechte vergeben, die der Bot selbst hat; diese fehlen in den Kanalrechten.`);
  const staff = ['team', 'admin'].map((k) => roles.find((r) => r.id === ids.roles[k]) ?? { name: ROLES.find((r) => r.key === k).name, mentionable: false });
  warnings.push(...ticketWarnings(has, staff));
  const lowBoost = [
    !features.has('BANNER') && 'Banner',
    !features.has('INVITE_SPLASH') && 'Einladungs-Hintergrund',
    !iconsOk && `Rollen-Icons (${ROLES.filter((r) => r.icon).map((r) => r.name).join(', ')})`,
  ].filter(Boolean);
  if (lowBoost.length) warnings.push(`Boost-Stufe ${tier}: übersprungen werden ${lowBoost.join(', ')}. Alles andere läuft; nach dem Boost denselben Befehl erneut ausführen.`);
  if (!news) warnings.push('Server ohne Ankündigungskanäle (Funktion NEWS fehlt): #ankündigungen und #changelog bleiben Textkanäle.');
  if (!community) warnings.push('Server ohne Community-Funktion: #vorschläge wird ein Textkanal statt Forum.');
  // Discord's role hierarchy holds for Administrator too: roles at or above the bot stay as they are.
  for (const def of ROLES) {
    const r = roles.find((x) => x.id === ids.roles[def.key]);
    if (r && above(r)) warnings.push(`Rolle „${r.name}" steht auf oder über der höchsten Bot-Rolle: wird nicht geändert, nicht umsortiert und bekommt kein Icon. Bot-Rolle in den Servereinstellungen darüber ziehen.`);
  }
  // Discord's own channels must stay visible: system messages, rules, updates.
  // (Community updates and safety alerts are for moderators and may be hidden.)
  for (const [id, what] of visibleSpecialChannels(guild)) {
    const ch = byId.get(id);
    if (!ch || ch.type === 4) continue;
    const target = STRUCTURE_CHANNELS.find((x) => match.byKey[x.key]?.id === id);
    const hiddenNow = (ch.permission_overwrites ?? []).some((o) => o.id === guild.id && (BigInt(o.deny ?? 0) & CH_PERM.VIEW_CHANNEL));
    if (target ? target.access.everyone === null : hiddenNow) {
      warnings.push(`#${ch.name} ist der ${what} und ${target ? 'würde' : 'ist'} für @everyone unsichtbar: Discord-Meldungen dort sieht kaum jemand. In den Servereinstellungen einen sichtbaren Kanal wählen.`);
    }
  }
  if (!dl.ok) warnings.push(`#download zeigt „bald verfügbar“ mit Preisen: ${dl.reason}. Mit Adresse und Datei wird derselbe Beitrag zum Download.`);
  for (const w of warnings) console.log(`Warnung: ${w}`);
  for (const n of match.notes) console.log(`Hinweis: ${n}`);

  // 1. Roles: create or update the proposal's roles. Other roles are listed and never deleted.
  // A new role is created without an icon; the icon is its own step, so a rejected icon never
  // costs the role.
  section('roles', 'Rollen:');
  for (const def of ROLES) {
    const role = roles.find((r) => r.id === ids.roles[def.key]);
    const iconNote = def.icon ? (iconsOk ? `Icon ${basename(def.icon)} im nächsten Schritt` : 'Icon erst ab Boost-Stufe 2') : null;
    if (!role) {
      step('roles', `Rolle ${def.name} anlegen`, async () => {
        const body = { name: def.name, color: colorInt(def.color), hoist: def.hoist, mentionable: false, permissions: '0' };
        const r = await createOnce(
          () => api('POST', `/guilds/${guild.id}/roles`, body),
          async () => (await api('GET', `/guilds/${guild.id}/roles`)).find((x) => x.name === def.name && !x.managed),
        );
        ids.roles[def.key] = r.id;
        journal.roles[def.key] = { id: r.id, name: def.name, created: true, old: null };
        await save();
      }, canRoles, [`Farbe ${def.color ?? 'keine'}`, def.hoist ? 'getrennt angezeigt' : null, iconNote].filter(Boolean).join(', '));
      if (def.icon) {
        step('roles', `Rollen-Icon ${def.name}`, async () => {
          const id = ids.roles[def.key] ?? thrower(`Rolle ${def.name} fehlt; das Icon folgt im nächsten Lauf`);
          if (journal.roleIcons[id]?.set) return 'schon gesetzt';
          await roleIconRun(c, { id, name: def.name, icon: null, unicode_emoji: null }, def.icon)();
          return undefined;
        }, !iconsOk ? 'erst ab Boost-Stufe 2' : canRoles);
      }
      continue;
    }
    // The name too: roles adopted under their German name (Kunde, Benachrichtigungen) are renamed.
    const want = { name: def.name, color: colorInt(def.color), hoist: def.hoist };
    const diff = Object.keys(want).filter((k) => role[k] !== want[k]);
    const high = above(role) ? `steht auf oder über der Bot-Rolle, bleibt unverändert` : null;
    const label = `Rolle ${def.name}${role.name !== def.name ? ` („${role.name}")` : ''}`;
    if (!diff.length) step('roles', label, null, 'behalten, schon aktuell');
    else {
      step('roles', `${label} ändern: ${diff.map((k) => ROLE_FIELD[k]).join(', ')}`, async () => {
        journal.roles[def.key] ??= { id: role.id, name: role.name, created: false, old: { name: role.name, color: role.color, hoist: role.hoist } };
        // Entries from before the rename lack the old name; rollback restores it.
        const rec = journal.roles[def.key];
        if (!rec.created && rec.old && !('name' in rec.old)) rec.old.name = role.name;
        await save();
        await api('PATCH', `/guilds/${guild.id}/roles/${role.id}`, want);
      }, high ?? canRoles);
    }
    if (def.icon) {
      const done = journal.roleIcons[role.id]?.set || (role.icon && journal.roles[def.key]?.created);
      step('roles', `Rollen-Icon ${def.name}`, roleIconRun(c, role, def.icon),
        !iconsOk ? 'erst ab Boost-Stufe 2' : done ? 'schon gesetzt' : high ?? canRoles);
    }
  }
  const highRoles = ROLES.map((d) => roles.find((r) => r.id === ids.roles[d.key])).filter((r) => r && above(r));
  step('roles', `Reihenfolge ${ROLES.map((r) => r.name).join(' > ')}`, async () => {
    const live = await api('GET', `/guilds/${guild.id}/roles`);
    // Only roles below the bot's highest role move: into a block of distinct positions starting at
    // the highest one they hold (new roles all start at 1, so reusing their slots moved nothing).
    const list = ROLES.map((d) => live.find((r) => r.id === ids.roles[d.key])).filter((r) => r && r.position < botTop);
    const top = Math.min(botTop - 1, Math.max(list.length, ...list.map((r) => r.position)));
    const slots = list.map((_, i) => Math.max(1, top - i));
    if (list.every((r, i) => r.position === slots[i])) return 'schon in dieser Reihenfolge';
    await api('PATCH', `/guilds/${guild.id}/roles`, list.map((r, i) => ({ id: r.id, position: slots[i] })));
    return undefined;
  }, canRoles, highRoles.length ? `ohne ${highRoles.map((r) => `„${r.name}"`).join(', ')} (über der Bot-Rolle)` : null);
  const ours = new Set(Object.values(ids.roles).filter(Boolean));
  for (const r of roles.filter((x) => x.id !== guild.id && !ours.has(x.id)).sort((a, b) => b.position - a.position)) {
    step('roles', `bleibt: Rolle ${r.name}`, null, r.managed ? 'Bot- oder Integrationsrolle' : 'nicht im Vorschlag, wird nie gelöscht');
  }

  // 2. Emojis (the ones posts and topics use first, in case slots run short) and stickers.
  section('emojis', 'Emojis:');
  const needed = [
    ...STRUCTURE_CHANNELS.flatMap((ch) => [...ch.topic.matchAll(/\{\{e:([a-z_]+)\}\}/g)].map((m) => m[1])),
    ...pinned.flatMap((p) => postNeeds(p.messages).emojis),
  ].filter((n) => EMOJI_NAMES.includes(n));
  const willHave = emojiSteps(c, [...new Set([...needed, ...EMOJI_NAMES])]);
  section('stickers', 'Sticker:');
  stickerSteps(c);

  // 3. Categories and channels: reuse what matches (keeps IDs, history and the worker's
  // TICKET_CHANNEL_ID), create the rest; topics, positions and permission overwrites as proposed.
  // The journal marks each one done; the delete step relies on that.
  section('channels', 'Kanäle und Kategorien:');
  const noOtherPh = { channel: () => thrower('Kanal im Thema'), role: () => thrower('Rolle im Thema'), channelUrl: () => thrower('Link im Thema'), asset: () => thrower('Bild im Thema'), var: () => thrower('Wert im Thema') };
  const topicFor = (ch) => resolveText(ch.topic, { ...noOtherPh, emoji: (n) => emojiTag(n, emojiMap) ?? '' }).trim();
  const previewTopic = (ch) => resolveText(ch.topic, { ...noOtherPh, emoji: (n) => emojiTag(n, emojiMap) ?? (willHave(n) ? `<:${n}:0>` : '') }).trim();

  async function upsert(key, existing, want, onId) {
    if (existing) {
      onId(existing.id);
      if (journal.channels[key]?.id !== existing.id) {
        journal.channels[key] = { id: existing.id, name: want.name, created: false, done: false, old: snapshot(existing) };
        await save();
      }
      const fields = changedFields(existing, want);
      if (fields.length) {
        const body = Object.fromEntries(fields.map((f) => [f, want[f]]));
        Object.assign(existing, (await api('PATCH', `/channels/${existing.id}`, body)) ?? body);
      }
      journal.channels[key].done = true;
      await save();
      return fields.length ? undefined : 'schon aktuell';
    }
    const created = await createOnce(
      () => api('POST', `/guilds/${guild.id}/channels`, want),
      async () => (await api('GET', `/guilds/${guild.id}/channels`))
        .find((x) => x.name === want.name && x.type === want.type && (x.parent_id ?? null) === (want.parent_id ?? null)),
    );
    onId(created.id);
    journal.channels[key] = { id: created.id, name: want.name, created: true, done: true, old: null };
    await save();
    return undefined;
  }
  const diffNote = (fields) => (fields.length ? `ändert: ${fields.map((f) => CH_FIELD[f]).join(', ')}` : null);
  const recorded = (key, ex) => journal.channels[key]?.done && journal.channels[key].id === ex.id;
  // An existing channel: a write step when something changes, otherwise "schon aktuell" (and a
  // journal-only step when the journal does not know it yet).
  const existingStep = (key, ex, label, run, fields, notes) => {
    const note = [diffNote(fields), ...notes].filter(Boolean).join(' · ');
    if (fields.length) step('channels', label, run, canCh, note);
    else if (recorded(key, ex)) step('channels', label, null, 'schon aktuell');
    else step('channels', label, run, null, `schon aktuell, wird im Journal vermerkt${note ? ` · ${note}` : ''}`, true);
  };

  STRUCTURE.forEach((cat, ci) => {
    const key = `cat:${catKey(cat)}`;
    const ex = match.cats[catKey(cat)];
    const access = categoryAccess(cat);
    const want = (plan = false) => ({ name: cat.name, type: 4, position: ci, permission_overwrites: owFor(access, ex, plan).overwrites });
    const rights = Object.keys(access).length ? accessSummary(access) : 'Rechte je Kanal';
    const run = () => upsert(key, ex, want(), (id) => { ids.cats[catKey(cat)] = id; });
    if (ex) {
      existingStep(key, ex, ex.name === cat.name ? `Kategorie ${cat.name}` : `Kategorie ${ex.name} → ${cat.name} übernehmen`, run,
        changedFields(ex, want(true)), [rights, foreignNote(owFor(access, ex, true).foreign)]);
    } else {
      step('channels', `Kategorie ${cat.name} anlegen`, run, canCh, rights);
    }
  });
  for (const ch of STRUCTURE_CHANNELS) {
    const ex = match.byKey[ch.key];
    const type = targetType(ch, { community, news });
    const want = (topic, plan = false) => {
      const parent = ids.cats[ch.category] ?? (plan ? 'neu' : null);
      if (!parent) throw new Error(`Kategorie ${ch.category} fehlt; sie wird im selben Lauf vorher angelegt`);
      // Voice channels have no topic.
      return { name: ch.name, type, ...(type === 2 ? {} : { topic }), parent_id: parent, position: ch.position, permission_overwrites: owFor(ch.access, ex, plan).overwrites };
    };
    const where = `${TYPE_LABEL[type]} in ${ch.categoryName}${type !== { text: 0, voice: 2, announcement: 5, forum: 15 }[ch.type] ? ` (Server ohne ${ch.type === 'forum' ? 'Community-Funktion' : 'Ankündigungskanäle'})` : ''}`;
    const run = () => upsert(ch.key, ex, want(topicFor(ch)), (id) => { ids.channels[ch.key] = id; });
    if (ex) {
      existingStep(ch.key, ex, ex.name === ch.name ? `Kanal ${ch.name}` : `Kanal #${ex.name} → ${ch.name} übernehmen`, run,
        changedFields(ex, want(previewTopic(ch), true)), [where, accessSummary(ch.access), foreignNote(owFor(ch.access, ex, true).foreign)]);
    } else {
      step('channels', `Kanal ${ch.name} anlegen`, run, canCh, `${where} · ${accessSummary(ch.access)}`);
    }
  }

  // 4. Server images (banner and splash only where the boost level allows).
  section('images', 'Server-Bilder:');
  imageSteps(c);

  // 5. Pinned posts as embeds, header images as attachments, edited in place on later runs.
  section('posts', 'Beiträge (angeheftet):');
  const form = ({ payload, files }) => {
    const f = new FormData();
    f.append('payload_json', JSON.stringify(payload));
    files.forEach((p, i) => f.append(`files[${i}]`, new Blob([readAsset(p)], { type: 'image/png' }), basename(p)));
    return f;
  };
  // Without a journal entry: own messages by footer and header image; otherwise the text post
  // of the same key from before the redesign (journal or "-# key i/n" marker), which is edited
  // into the new form instead of leaving a second post behind.
  async function existingPost(key, chId, footer, header, n) {
    const msgs = await api('GET', `/channels/${chId}/messages?limit=100`);
    for (const f of [footer, OLD_FOOTERS[key]].filter(Boolean)) {
      const found = findByFooter(msgs, me.id, f, header, n);
      if (found.length) return { messageIds: found, legacy: false };
    }
    const legacy = journal.posts[key]?.channelId === chId ? journal.posts[key].messageIds : findMarked(msgs, me.id, key);
    return { messageIds: [...legacy], legacy: legacy.some(Boolean) };
  }
  const postCtx = {
    guildId: guild.id,
    emoji: (n) => emojiMap.get(n) ?? thrower(`Emoji ${n} fehlt`),
    channel: (k) => ids.channels[k] ?? thrower(`Kanal ${k} fehlt`),
    role: (name) => ids.roles[ROLES.find((r) => r.name === name)?.key] ?? thrower(`Rolle ${name} fehlt`),
  };

  for (const post of pinned) {
    let messages = post.messages;
    let skip = null;
    if (post.key === 'download') {
      // Without a release the channel still gets a post ("bald verfügbar", prices); the release
      // later edits that same post (same footer area).
      messages = dl.ok ? TEMPLATES.download(dl.values) : TEMPLATES.downloadSoon();
    }
    if (post.key === 'status') messages = TEMPLATES.statusBoard({ checked: String(Math.floor(Date.now() / 1000)), version });
    const chDef = STRUCTURE_CHANNELS.find((x) => x.key === post.channel);
    const missing = postNeeds(messages).emojis.filter((n) => !willHave(n));
    skip ??= !has(PERM.SEND_MESSAGES) ? 'Bot fehlt „Nachrichten senden"' : missing.length ? `Emoji ${missing.join(', ')} fehlt` : null;
    const footer = footerText(messages);
    const header = basename(messages[0].files?.[0] ?? '');
    let note = null;
    if (!skip && args.cats.has('posts')) {
      const chId = ids.channels[post.channel];
      const rec = journal.embeds[post.key];
      const known = rec?.channelId === chId ? { messageIds: rec.messageIds, legacy: false }
        : chId ? await existingPost(post.key, chId, footer, header, messages.length).catch(() => null) : { messageIds: [], legacy: false };
      const edit = known ? messages.filter((_, i) => known.messageIds[i]).length : 0;
      const buttons = messages.flatMap((m) => (m.components ?? []).flatMap((r) => r.components.map((b) => b.custom_id ?? b.label)));
      note = known === null ? 'Verlauf nicht lesbar'
        : `${messages.length} Nachricht(en): ${edit} bearbeiten${known.legacy ? ' (alter Textbeitrag wird ersetzt)' : ''}, ${messages.length - edit} neu`
          + `${canPin ? ', erste anheften' : ', ohne Anheften (Recht fehlt)'}${buttons.length ? `, Knöpfe: ${buttons.join(', ')}` : ''}`;
    }
    if (args.showContent && !skip) {
      const preview = { ...postCtx, emoji: (n) => emojiMap.get(n) ?? '0', channel: (k) => ids.channels[k] ?? '0', role: (r) => ids.roles[ROLES.find((x) => x.name === r)?.key] ?? '0' };
      console.log(`----- ${post.key} -----\n${JSON.stringify(messages.map((m) => renderMessage(m, preview)), null, 2)}\n`);
    }
    step('posts', `Beitrag ${post.key} in ${chDef.name}`, async () => {
      const chId = ids.channels[post.channel] ?? thrower(`Kanal ${chDef.name} fehlt; erst --only channels ausführen`);
      // Everything is resolved before the first write: a missing emoji or channel changes nothing.
      const rendered = messages.map((m) => renderMessage(m, postCtx));
      let rec = journal.embeds[post.key];
      if (rec?.channelId !== chId) {
        rec = journal.embeds[post.key] = { channelId: chId, ...(await existingPost(post.key, chId, footer, header, messages.length)), pinned: null };
        await save();
      }
      const findPosted = (i) => async () => {
        const msgs = await api('GET', `/channels/${chId}/messages?limit=100`);
        const id = findByFooter(msgs, me.id, footer, header, messages.length)[i];
        return id && !rec.messageIds.includes(id) ? { id } : null;
      };
      for (let i = 0; i < rendered.length; i++) {
        if (rec.messageIds[i]) {
          try { await api('PATCH', `/channels/${chId}/messages/${rec.messageIds[i]}`, null, form(rendered[i])); continue; }
          catch (err) { if (err.status !== 404) throw err; }
        }
        rec.messageIds[i] = (await createOnce(() => api('POST', `/channels/${chId}/messages`, null, form(rendered[i])), findPosted(i))).id;
        await save();
      }
      // Only messages this tool posted (journal or marker) are ever deleted.
      while (rec.messageIds.length > rendered.length) {
        const id = rec.messageIds.at(-1);
        if (id) await ignore404(api('DELETE', `/channels/${chId}/messages/${id}`));
        rec.messageIds.pop();
        await save();
      }
      if (rec.legacy) { delete journal.posts[post.key]; rec.legacy = false; await save(); }
      if (canPin && rec.pinned !== rec.messageIds[0]) {
        await api('PUT', pinPath(chId, rec.messageIds[0]));
        rec.pinned = rec.messageIds[0];
        await save();
      }
    }, skip, note);
  }

  // 6. Old channels and categories, LAST: only after roles and every structure channel stand
  // (journal), so a failed run never leaves a server with neither the old nor the new channels.
  const VIEW_TEXT = [0, 2, 5, 13];
  function threadText(ch) {
    const t = threadInfo.get(ch.id);
    if (threadErrors.has(ch.id)) return ', Threads nicht vollständig lesbar';
    if (!t) return '';
    const parts = [[t.active, 'aktiv'], [t.pub, 'archiviert öffentlich'], [t.priv, 'archiviert privat']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
    return parts.length ? `, Threads: ${parts.join(', ')}${t.more ? ' (mindestens)' : ''}` : '';
  }
  async function contentOf(ch) {
    if ([15, 16].includes(ch.type)) {
      const t = threadInfo.get(ch.id);
      if (!t || threadErrors.has(ch.id)) return 'Inhalt nicht gezählt';
      const n = t.active + t.pub;
      return `${t.more ? `mindestens ${n}` : n} Beiträge (${t.active} aktiv)`;
    }
    try {
      if (VIEW_TEXT.includes(ch.type)) {
        const msgs = await api('GET', `/channels/${ch.id}/messages?limit=100`);
        return `${msgs.length >= 100 ? 'mindestens 100' : msgs.length} Nachrichten${threadText(ch)}`;
      }
    } catch { /* below */ }
    return `Inhalt nicht gezählt${threadText(ch)}`;
  }
  const content = new Map();
  for (const ch of [...old.remove, ...old.stay.map((s) => s.ch)].filter((x) => x.type !== 4)) content.set(ch.id, await contentOf(ch));
  const children = (ch) => channels.filter((x) => x.parent_id === ch.id).length;
  const describe = (ch) => (ch.type === 4
    ? `Kategorie ${ch.name} (${children(ch) === 1 ? '1 Kanal' : `${children(ch)} Kanäle`} darin)`
    : `#${ch.name} (${TYPE_LABEL[ch.type] ?? `Typ ${ch.type}`}, ${content.get(ch.id)}`
      + `${byId.get(ch.parent_id) ? `, in ${byId.get(ch.parent_id).name}` : ''})`);

  if (old.remove.length) {
    section('delete', `WIRD GELÖSCHT — ${old.remove.length} alte Kanäle und Kategorien, die im neuen Aufbau fehlen`
      + `${args.deleteOld ? '' : ' (nur mit --apply --delete-old; in diesem Lauf bleibt alles)'}:`);
    info('delete', 'Erst wenn alle Rollen, Kategorien und Kanäle des neuen Aufbaus stehen; sonst wird nichts gelöscht.');
    info('delete', `Vorher wird gesichert: Name, Typ, Thema, Kategorie, Position und Rechte nach ${join(paths.backup, 'deleted-channels-*.json')}.`);
    info('delete', 'Nachrichten und Threads lassen sich NICHT sichern und nach dem Löschen nicht wiederherstellen.');
  } else {
    section('delete', 'WIRD GELÖSCHT — nichts: jeder Kanal gehört zum neuen Aufbau oder bleibt aus einem der Gründe unten.');
  }
  // Roles, categories and channels that are not (yet) in place according to the journal.
  const notReady = () => [
    ...ROLES.filter((r) => !ids.roles[r.key]).map((r) => `Rolle ${r.name}`),
    ...STRUCTURE.filter((cat) => !(journal.channels[`cat:${catKey(cat)}`]?.done && journal.channels[`cat:${catKey(cat)}`].id === ids.cats[catKey(cat)])).map((cat) => `Kategorie ${cat.name}`),
    ...STRUCTURE_CHANNELS.filter((ch) => !(journal.channels[ch.key]?.done && journal.channels[ch.key].id === ids.channels[ch.key])).map((ch) => ch.name),
  ];
  let ready = false;
  let backupRel = null;
  if (!args.deleteOld) {
    for (const ch of old.remove) step('delete', describe(ch), null, 'bleibt: ohne --delete-old wird nichts gelöscht');
  } else if (old.remove.length) {
    const before = notReady();
    step('delete', 'Voraussetzung: alle Rollen, Kategorien und Kanäle des neuen Aufbaus stehen', async () => {
      if (readFailures.length) {
        throw new Error(`Löschen verweigert, nichts gelöscht. ${readFailures.join('; ')}. Danach denselben Befehl erneut ausführen.`);
      }
      const missing = notReady();
      if (missing.length) {
        throw new Error(`Löschen verweigert, nichts gelöscht. Noch nicht fertig: ${missing.join(', ')}. `
          + 'Erst Rollen und Kanäle fertigstellen (derselbe Befehl setzt fort), dann wird gelöscht.');
      }
      ready = true;
    }, null, readFailures.length ? `wird verweigert: ${readFailures.join('; ')}`
      : before.length ? `vor diesem Lauf fehlen ${before.length}; wird nach Rollen und Kanälen erneut geprüft` : 'erfüllt', true);
    step('delete', `Sicherung der Einstellungen von ${old.remove.length} Kanälen und Kategorien schreiben`, async () => {
      if (!ready) return 'nicht geschrieben: Voraussetzung fehlt';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const rel = `backup/deleted-channels-${stamp}.json`;
      await mkdir(paths.backup, { recursive: true });
      await writeFile(join(paths.dir, rel), JSON.stringify({
        guild: guild.id,
        writtenAt: new Date().toISOString(),
        hinweis: 'Nur Einstellungen. Nachrichten und Threads sind nicht gesichert und lassen sich nicht wiederherstellen.',
        channels: old.remove.map((ch) => ({ ...channelBackup(ch, byId), inhalt: content.get(ch.id) ?? null })),
      }, null, 2) + '\n');
      backupRel = rel;
      return undefined;
    }, has(PERM.MANAGE_CHANNELS) ? null : 'Bot fehlt „Kanäle verwalten"', null, true);
    for (const ch of old.remove) {
      step('delete', `löschen: ${describe(ch)}`, async () => {
        if (!ready || !backupRel) return 'nicht gelöscht: Voraussetzung oder Sicherung fehlt';
        await ignore404(api('DELETE', `/channels/${ch.id}`));
        journal.deleted.push({ id: ch.id, name: ch.name, type: ch.type, backup: backupRel, at: new Date().toISOString() });
        await save();
        return undefined;
      }, has(PERM.MANAGE_CHANNELS) ? null : 'Bot fehlt „Kanäle verwalten"');
    }
  }
  for (const { ch, why } of old.stay) step('delete', `bleibt: ${describe(ch)}`, null, why);

  // After an apply: the IDs the worker needs.
  return () => {
    const role = (k) => ids.roles[k] ?? '—';
    const tickets = ids.channels.tickets;
    console.log(`\nFür den Worker (worker/wrangler.toml, [vars]): TICKET_CHANNEL_ID = "${tickets ?? '—'}", TEAM_ROLE_ID = "${role('team')}", ADMIN_ROLE_ID = "${role('admin')}"`);
    for (const id of ticketIds) {
      if (tickets && id !== tickets) console.log(`Warnung: TICKET_CHANNEL_ID ${id} (Umgebung oder worker/wrangler.toml) ist nicht der #tickets-Kanal ${tickets}; im Worker anpassen.`);
    }
  };
}

// --- rollback ------------------------------------------------------------------------------

function buildRollbackSteps(c) {
  const { api, guild, channels, journal, save, step, ignore404, paths } = c;
  const hasBackup = (rel) => existsSync(join(paths.dir, rel));
  const readBackup = (rel) => dataUri(readFileSync(join(paths.dir, rel)));
  for (const d of journal.deleted ?? []) {
    step('delete', `#${d.name} (${TYPE_LABEL[d.type] ?? d.type}) wurde mit --delete-old gelöscht`, null,
      `nicht automatisch wiederherstellbar, Nachrichten sind verloren; Einstellungen in ${d.backup}`);
  }
  if (journalIsEmpty(journal)) {
    console.log('Nichts zurückzunehmen: applied.json fehlt oder ist leer.');
    return;
  }
  for (const [key, rec] of Object.entries(journal.embeds)) {
    step('posts', `Beitrag ${key} löschen (${rec.messageIds.filter(Boolean).length} Nachricht(en))`, async () => {
      while (rec.messageIds.length) {
        const id = rec.messageIds.at(-1);
        if (id) await ignore404(api('DELETE', `/channels/${rec.channelId}/messages/${id}`));
        rec.messageIds.pop();
        await save();
      }
      delete journal.embeds[key];
      await save();
    });
  }
  for (const [key, rec] of Object.entries(journal.posts)) {
    step('posts', `Beitrag ${key} löschen (${rec.messageIds.filter(Boolean).length} Nachricht(en))`, async () => {
      while (rec.messageIds.length) {
        const id = rec.messageIds.at(-1);
        if (id) await ignore404(api('DELETE', `/channels/${rec.channelId}/messages/${id}`));
        rec.messageIds.pop();
        await save();
      }
      delete journal.posts[key];
      await save();
    });
  }
  // Channels before categories: a reused channel goes back to its old category first.
  const live = new Set(channels.map((ch) => ch.id));
  const chEntries = Object.entries(journal.channels).sort(([a], [b]) => a.startsWith('cat:') - b.startsWith('cat:'));
  for (const [key, rec] of chEntries) {
    const what = key.startsWith('cat:') ? `Kategorie ${rec.name}` : `Kanal ${rec.name}`;
    if (rec.created) {
      step('channels', `${what} löschen`, async () => {
        await ignore404(api('DELETE', `/channels/${rec.id}`));
        live.delete(rec.id);
        delete journal.channels[key];
        await save();
      }, null, 'angelegt vom Neuaufbau; Nachrichten darin gehen verloren');
    } else {
      const o = rec.old;
      step('channels', `${what} zurücksetzen auf #${o.name}`, async () => {
        const cur = channels.find((x) => x.id === rec.id);
        const body = { name: o.name, position: o.position, permission_overwrites: o.permission_overwrites };
        if (o.type !== 4) Object.assign(body, { topic: o.topic, parent_id: o.parent_id && live.has(o.parent_id) ? o.parent_id : null });
        if (cur && cur.type !== o.type) body.type = o.type;
        await ignore404(api('PATCH', `/channels/${rec.id}`, body));
        delete journal.channels[key];
        await save();
      }, null, o.parent_id && !live.has(o.parent_id) ? 'alte Kategorie gibt es nicht mehr, Kanal kommt ohne Kategorie zurück' : null);
    }
  }
  for (const [key, rec] of Object.entries(journal.roles)) {
    if (rec.created) {
      step('roles', `Rolle ${rec.name} löschen`, async () => {
        await ignore404(api('DELETE', `/guilds/${guild.id}/roles/${rec.id}`));
        delete journal.roles[key];
        await save();
      }, null, 'angelegt vom Neuaufbau');
    } else {
      step('roles', `Rolle ${rec.name} zurücksetzen`, async () => {
        if (rec.old) await ignore404(api('PATCH', `/guilds/${guild.id}/roles/${rec.id}`, rec.old));
        delete journal.roles[key];
        await save();
      });
    }
  }
  for (const [id, t] of Object.entries(journal.topics)) {
    step('topics', `Thema #${t.name} zurücksetzen`, async () => {
      await ignore404(api('PATCH', `/channels/${id}`, { topic: t.old }));
      delete journal.topics[id];
      await save();
    }, null, t.old ? `alt: ${t.old.slice(0, 60)}` : 'alt: leer');
  }
  for (const [id, r] of Object.entries(journal.roleIcons)) {
    const note = !r.backup ? 'Icon wird entfernt' : hasBackup(r.backup) ? `aus ${r.backup}` : MISSING_BACKUP(r.backup);
    step('roles', `Rollen-Icon ${r.name} zurücksetzen`, async () => {
      if (r.set) {
        if (r.backup && !hasBackup(r.backup)) return MISSING_BACKUP(r.backup);
        await ignore404(api('PATCH', `/guilds/${guild.id}/roles/${id}`, { icon: r.backup ? readBackup(r.backup) : null, unicode_emoji: r.oldUnicode }));
      }
      delete journal.roleIcons[id];
      await save();
    }, null, note);
  }
  for (const [key, im] of Object.entries(journal.images)) {
    const note = !im.backup ? 'Bild wird entfernt' : hasBackup(im.backup) ? `aus ${im.backup}` : MISSING_BACKUP(im.backup);
    step('images', `${IMAGE_LABEL[key]} zurücksetzen`, async () => {
      if (im.set) {
        if (im.backup && !hasBackup(im.backup)) return MISSING_BACKUP(im.backup);
        await api('PATCH', `/guilds/${guild.id}`, { [key]: im.backup ? readBackup(im.backup) : null });
      }
      delete journal.images[key];
      await save();
    }, null, note);
  }
  for (const [name, id] of Object.entries(journal.stickers)) {
    step('stickers', `Sticker „${name}" löschen`, async () => {
      await ignore404(api('DELETE', `/guilds/${guild.id}/stickers/${id}`));
      delete journal.stickers[name];
      await save();
    });
  }
  for (const [name, id] of Object.entries(journal.emojis)) {
    step('emojis', `Emoji ${name} löschen`, async () => {
      await ignore404(api('DELETE', `/guilds/${guild.id}/emojis/${id}`));
      delete journal.emojis[name];
      await save();
    });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
