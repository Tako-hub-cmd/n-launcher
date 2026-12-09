// Nexus server setup via the Discord API. See discord/assets/README.md for usage.
//
//   node discord/setup/setup.mjs [--only images,emojis,stickers,roles,topics,posts] [--post]
//                                [--apply] [--rollback] [--show-content] [--force-guild]
//
// Without --apply nothing is changed. Every change is recorded in discord/setup/applied.json.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_GUILD_ID, EMOJI_NAMES, STICKERS, ROLE_ICONS, IMAGES, EMOJI_SLOTS, STICKER_SLOTS,
  validateAssets, AssetError, emojiForChannel, resolveChannel, emojiTag, topicWith,
  slotPlan, auditReason, isRetryableStatus, isIdempotent, createOnce, markChunks, findMarked, readDevVar, parseArgs,
} from './lib.mjs';
import { POSTS, buildPost } from './content.mjs';
import { emptyJournal, loadJournal, saveJournal, journalIsEmpty } from './journal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPORT = join(HERE, '..', 'assets', 'export');
const CONTRACT = join(HERE, '..', '..', 'loader', 'api', 'contract.json');
const STATE_DIR = process.env.NEXUS_SETUP_STATE_DIR ?? HERE;
const JOURNAL = join(STATE_DIR, 'applied.json');
const BACKUP = join(STATE_DIR, 'backup');
const API = 'https://discord.com/api/v10';
const CDN = 'https://cdn.discordapp.com';

const PERM = {
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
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

async function backupImage(url, name) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Sicherung von ${url} fehlgeschlagen: ${res.status}`);
  await mkdir(BACKUP, { recursive: true });
  await writeFile(join(BACKUP, name), Buffer.from(await res.arrayBuffer()));
  return `backup/${name}`;
}

const backupPath = (rel) => join(STATE_DIR, rel);
const hasBackup = (rel) => existsSync(backupPath(rel));
const readBackup = (rel) => dataUri(readFileSync(backupPath(rel)));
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

  const guild = await api('GET', `/guilds/${guildId}`);
  if (guild.id !== EXPECTED_GUILD_ID && !args.forceGuild) fail(`Guild ${guild.id} (${guild.name}) ist nicht der Nexus-Server. Abbruch.`);

  let journal = await loadJournal(JOURNAL);
  if (journal && journal.guild !== guild.id) fail(`applied.json gehört zu Guild ${journal.guild}, nicht zu ${guild.id}. Abbruch.`);
  journal ??= emptyJournal(guild.id);
  const save = () => saveJournal(JOURNAL, journal);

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
    + `Anheften ${yn(has(PERM.PIN_MESSAGES) || has(PERM.MANAGE_MESSAGES))}`);
  console.log('(Rechte aus den Rollen berechnet; Kanal-Überschreibungen sind nicht berücksichtigt.)');
  console.log(`Kategorien: ${[...args.cats].join(', ')}`);
  console.log(`Modus: ${args.rollback ? 'RÜCKNAHME' : 'EINRICHTUNG'}, ${args.apply ? 'WIRD AUSGEFÜHRT' : 'NUR PLAN (--apply zum Ausführen)'}\n`);

  const steps = [];
  const step = (cat, label, run, skip = null, note = null) => steps.push({ cat, label, run, skip, note });
  const ignore404 = (p) => p.catch((err) => { if (err.status !== 404) throw err; });

  if (args.rollback) {
    buildRollbackSteps({ api, guild, journal, save, step, ignore404 });
  } else {
    await buildSetupSteps({ api, guild, me, channels, emojis, stickers, roles, features, tier, emojiMap, journal, save, step, has, botTop, args, ignore404 });
  }

  let failed = 0;
  for (const s of steps) {
    if (!args.cats.has(s.cat)) continue;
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
  if (args.apply) console.log(`\nJournal: ${JOURNAL}`);
  if (failed) { console.log(`\n${failed} Schritt(e) fehlgeschlagen. Wiederholen mit --only <kategorie>.`); process.exit(1); }
}

async function buildSetupSteps(c) {
  const { api, guild, me, channels, emojis, stickers, roles, features, tier, emojiMap, journal, save, step, has, botTop, args, ignore404 } = c;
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

  // Ticket threads: warnings only, the post is still set. Role permissions only (has());
  // channel overrides on #tickets are not evaluated, as for every other check here.
  if (args.cats.has('posts') && targets.tickets.channel) {
    const threadPerms = [
      [PERM.CREATE_PRIVATE_THREADS, 'Private Threads erstellen'],
      [PERM.SEND_MESSAGES_IN_THREADS, 'In Threads senden'],
      [PERM.MANAGE_THREADS, 'Threads verwalten'],
    ].filter(([bit]) => !has(bit)).map(([, name]) => `„${name}"`);
    if (threadPerms.length) console.log(`Warnung: Bot fehlt ${threadPerms.join(', ')}: Ticket-Threads lassen sich nicht (vollständig) anlegen oder führen.\n`);
    // A private thread only pulls in a role through a mention, which needs a mentionable role
    // or the bot's „Alle Rollen erwähnen". Admin and Team are the roles setup knows by name.
    const unmentionable = ROLE_ICONS.filter((ri) => ri.label === 'Admin' || ri.label === 'Team')
      .map((ri) => roles.find(ri.match)).filter((r) => r && !r.mentionable).map((r) => `„${r.name}"`);
    if (unmentionable.length && !has(PERM.MENTION_EVERYONE)) {
      console.log(`Warnung: Rolle ${unmentionable.join(', ')} ist nicht erwähnbar und dem Bot fehlt „Alle Rollen erwähnen": Tickets holen diese Rolle nicht in den Thread.\n`);
    }
  }

  // Images.
  const needGuild = has(PERM.MANAGE_GUILD) ? null : 'Bot fehlt „Server verwalten"';
  for (const img of IMAGES) {
    const skip = needGuild ?? (img.feature && !features.has(img.feature) ? `erst ab Boost-Stufe ${IMAGE_TIER[img.key]}` : null);
    step('images', `${IMAGE_LABEL[img.key]} setzen`, async () => {
      if (!journal.images[img.key]) {
        const oldHash = guild[img.key] ?? null;
        const backup = oldHash ? await backupImage(`${CDN}/${img.cdn}/${guild.id}/${oldHash}.png?size=4096`, `${img.key}.png`) : null;
        journal.images[img.key] = { oldHash, backup, set: false };
        await save();
      }
      await api('PATCH', `/guilds/${guild.id}`, { [img.key]: dataUri(readAsset(img.file)) });
      journal.images[img.key].set = true;
      await save();
    }, skip, guild[img.key] && !journal.images[img.key] ? 'bisheriges Bild wird nach backup/ gesichert' : null);
  }

  // Emojis.
  const needExpr = has(PERM.MANAGE_GUILD_EXPRESSIONS) || has(PERM.CREATE_GUILD_EXPRESSIONS) ? null : 'Bot fehlt „Ausdrücke erstellen"';
  const staticCount = emojis.filter((e) => !e.animated).length;
  const emojiLimit = EMOJI_SLOTS[tier];
  const ePlan = slotPlan(EMOJI_NAMES, new Set(emojiMap.keys()), staticCount, emojiLimit);
  for (const n of EMOJI_NAMES) {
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
  const willHave = (n) => emojiMap.has(n) || (args.cats.has('emojis') && !needExpr && ePlan.create.includes(n));

  // Stickers.
  const stickerLimit = STICKER_SLOTS[tier];
  const sPlan = slotPlan(STICKERS.map((s) => s.name), new Set(stickers.map((s) => s.name)), stickers.length, stickerLimit);
  for (const s of STICKERS) {
    if (sPlan.exists.includes(s.name)) { step('stickers', `Sticker „${s.name}"`, null, 'existiert schon'); continue; }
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
    }, needExpr ?? (sPlan.noSlot.includes(s.name) ? `kein freier Platz (${stickers.length}/${stickerLimit})` : null));
  }

  // Role icons.
  for (const ri of ROLE_ICONS) {
    const role = roles.find(ri.match);
    const skip = !role ? `Rolle ${ri.label} nicht gefunden`
      : !features.has('ROLE_ICONS') ? 'erst ab Boost-Stufe 2'
      : !has(PERM.MANAGE_ROLES) ? 'Bot fehlt „Rollen verwalten"'
      : role.position >= botTop ? `Bot-Rolle steht nicht über „${role.name}"`
      : null;
    step('roles', `Rollen-Icon ${ri.label}${role ? ` (${role.name})` : ''}`, async () => {
      if (!journal.roleIcons[role.id]) {
        const backup = role.icon ? await backupImage(`${CDN}/role-icons/${role.id}/${role.icon}.png?size=256`, `role_${role.id}.png`) : null;
        journal.roleIcons[role.id] = { name: role.name, oldHash: role.icon ?? null, oldUnicode: role.unicode_emoji ?? null, backup, set: false };
        await save();
      }
      await api('PATCH', `/guilds/${guild.id}/roles/${role.id}`, { icon: dataUri(readAsset(`roles/${ri.file}.png`)), unicode_emoji: null });
      journal.roleIcons[role.id].set = true;
      await save();
    }, skip);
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
  const canPin = has(PERM.PIN_MESSAGES) || has(PERM.MANAGE_MESSAGES);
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
        await api('PUT', `/channels/${channel.id}/pins/${rec.messageIds[0]}`);
        rec.pinned = rec.messageIds[0];
        await save();
      }
    }, skip, note);
  }
}

function buildRollbackSteps({ api, guild, journal, save, step, ignore404 }) {
  if (journalIsEmpty(journal)) {
    console.log('Nichts zurückzunehmen: applied.json fehlt oder ist leer.');
    return;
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
