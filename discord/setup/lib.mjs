// Pure helpers for setup.mjs. No network, no filesystem: everything here is unit-tested.

export const EXPECTED_GUILD_ID = '1560633581502599311';
export const ADMIN_ROLE_ID = '1570896411468243171';
export const RELEASE_CHANNEL_ID = '1570896476517699674';
export const DISCORD_INVITE = 'u9a7gHQYnH';

export const EMOJI_NAMES = [
  'ok', 'fail', 'warn', 'info', 'key', 'licence', 'device', 'firmware', 'dma',
  'loader', 'download', 'changelog', 'status', 'faq', 'rules', 'ticket', 'support', 'log',
  'esp', 'aimbot', 'radar', 'chest', 'patch', 'ban', 'unban', 'arrow',
  // Redesign 2026-12 (discord/design/).
  'nexus', 'announce', 'cart', 'clock', 'lifetime', 'shield', 'new', 'fix', 'bell', 'lock',
  // Redesign 2: community channels, prices, list styling, step badges.
  'chat', 'voice', 'idea', 'euro', 'star', 'user', 'calendar', 'dot', 'one', 'two', 'three', 'four',
].map((n) => `nx_${n}`);

// `old`: names before the English redesign (2026-12-09). A sticker under such a name is renamed
// in place (stickerPlan), never uploaded a second time.
export const STICKERS = [
  { file: 'logo',        name: 'Nexus',        tags: '🔴', description: 'Nexus logo' },
  { file: 'laeuft',      name: 'Running',      tags: '✅', description: 'All systems running', old: ['Läuft'] },
  { file: 'karte_fehlt', name: 'Card missing', tags: '❌', description: 'DMA card not found', old: ['Karte fehlt'] },
  { file: 'update',      name: 'Update',       tags: '🔄', description: 'New update available' },
  { file: 'support',     name: 'Support',      tags: '🎧', description: 'Contact support' },
];

// Which existing sticker stands for each entry of STICKERS: the journal (under the current or an
// earlier name), then the current name, then an earlier name. A sticker found by journal or by an
// earlier name is ours: `diff` lists what a PATCH brings up to date (same sticker, same ID).
// A foreign sticker that only shares the current name stays as it is.
export function stickerPlan(stickers, journal = {}) {
  const byId = new Map(stickers.map((x) => [x.id, x]));
  const taken = new Set();
  const free = (x) => !!x && !taken.has(x.id);
  return STICKERS.map((s) => {
    const names = [s.name, ...(s.old ?? [])];
    const jKey = names.find((n) => free(byId.get(journal.stickers?.[n]))) ?? null;
    const have = jKey ? byId.get(journal.stickers[jKey])
      : stickers.find((x) => free(x) && x.name === s.name) ?? stickers.find((x) => free(x) && (s.old ?? []).includes(x.name)) ?? null;
    if (have) taken.add(have.id);
    const ours = !!have && (jKey !== null || have.name !== s.name);
    const diff = ours ? ['name', 'description', 'tags'].filter((k) => (have[k] ?? '') !== s[k]) : [];
    return { s, have, jKey, diff };
  });
}

export const ROLE_ICONS = [
  { file: 'role_admin',  label: 'Admin',    match: (r) => r.id === ADMIN_ROLE_ID },
  { file: 'role_team',   label: 'Team',     match: (r) => /^team$/i.test(r.name) },
  { file: 'role_tester', label: 'Tester',   match: (r) => /tester/i.test(r.name) },
  { file: 'role_kunde',  label: 'Customer', match: (r) => /^(customer|kunde)$/i.test(r.name) },
];

export const IMAGES = [
  { key: 'icon',   file: 'server/icon.png',   cdn: 'icons',    feature: null },
  { key: 'banner', file: 'server/banner.png', cdn: 'banners',  feature: 'BANNER' },
  { key: 'splash', file: 'server/splash.png', cdn: 'splashes', feature: 'INVITE_SPLASH' },
];

export const CATEGORIES = ['images', 'emojis', 'stickers', 'roles', 'topics', 'posts'];

// --- asset checks -------------------------------------------------------------

const KB = 1024;
export const ASSET_LIMITS = {
  emoji:   { max: [128, 128], square: true, maxBytes: 256 * KB },
  sticker: { exact: [320, 320], maxBytes: 512 * KB },
  role:    { min: [64, 64], square: true, maxBytes: 256 * KB },
  icon:    { min: [512, 512], square: true, maxBytes: 10 * KB * KB },
  banner:  { min: [960, 540], ratio: 16 / 9, maxBytes: 10 * KB * KB },
  splash:  { min: [1920, 1080], ratio: 16 / 9, maxBytes: 10 * KB * KB },
  // Message attachments of the redesign posts (own limits, far below Discord's upload limit).
  header:  { exact: [1200, 300], maxBytes: 512 * KB },
  brand:   { min: [64, 64], square: true, maxBytes: 512 * KB },
};

export const HEADERS = ['willkommen', 'regeln', 'status', 'download', 'changelog', 'faq', 'fehlercodes', 'tickets'];

export function assetList() {
  return [
    ...IMAGES.map((i) => ({ file: i.file, kind: i.key })),
    ...EMOJI_NAMES.map((n) => ({ file: `emoji/${n}.png`, kind: 'emoji' })),
    ...STICKERS.map((s) => ({ file: `stickers/${s.file}.png`, kind: 'sticker' })),
    ...ROLE_ICONS.map((r) => ({ file: `roles/${r.file}.png`, kind: 'role' })),
    ...HEADERS.map((h) => ({ file: `headers/${h}.png`, kind: 'header' })),
    ...['footer', 'thumb'].map((b) => ({ file: `brand/${b}.png`, kind: 'brand' })),
  ];
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

export function readPngSize(buf) {
  if (buf.length < 24 || PNG_SIG.some((b, i) => buf[i] !== b) || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// Returns a list of problems; empty means the file meets Discord's limits.
export function checkAsset(buf, kind) {
  const rule = ASSET_LIMITS[kind];
  const size = readPngSize(buf);
  if (!size) return ['keine gültige PNG-Datei'];
  const { width: w, height: h } = size;
  const out = [];
  if (rule.exact && (w !== rule.exact[0] || h !== rule.exact[1])) out.push(`${w}×${h}, verlangt genau ${rule.exact.join('×')}`);
  if (rule.max && (w > rule.max[0] || h > rule.max[1])) out.push(`${w}×${h}, erlaubt höchstens ${rule.max.join('×')}`);
  if (rule.min && (w < rule.min[0] || h < rule.min[1])) out.push(`${w}×${h}, verlangt mindestens ${rule.min.join('×')}`);
  if (rule.square && w !== h) out.push(`${w}×${h} ist nicht quadratisch`);
  if (rule.ratio && Math.abs(w / h - rule.ratio) > 0.01) out.push(`${w}×${h} ist nicht 16:9`);
  if (buf.length > rule.maxBytes) out.push(`${(buf.length / KB).toFixed(1)} KB, erlaubt ${(rule.maxBytes / KB).toFixed(0)} KB`);
  return out;
}

export class AssetError extends Error {
  constructor(problems) {
    super('E_ASSET_SIZE\n' + problems.map((p) => `  ${p.file}: ${p.problems.join('; ')}`).join('\n'));
    this.code = 'E_ASSET_SIZE';
    this.problems = problems;
  }
}

// readFile: (relPath) => Buffer | null (null = missing). Throws AssetError on any problem.
export function validateAssets(readFile) {
  const problems = [];
  for (const a of assetList()) {
    const buf = readFile(a.file);
    const p = buf ? checkAsset(buf, a.kind) : ['Datei fehlt'];
    if (p.length) problems.push({ file: a.file, problems: p });
  }
  for (const n of EMOJI_NAMES) {
    if (!/^[a-z_]{2,32}$/.test(n)) problems.push({ file: `emoji/${n}.png`, problems: ['Name nicht 2–32 Zeichen a–z und _'] });
  }
  if (problems.length) throw new AssetError(problems);
}

// --- channels -----------------------------------------------------------------

// Channel name -> emoji. First match wins; unmatched channels stay without an emoji on purpose.
const CHANNEL_RULES = [
  [/regel|rules/, 'rules'],
  [/faq/, 'faq'],
  [/^(logs?|diagnose|error-?logs?|fehler-?logs?)$/, 'log'],
  [/fehlercode|error-?codes?/, 'fail'],
  [/status/, 'status'],
  [/changelog|release|updates?$/, 'changelog'],
  [/download/, 'download'],
  [/ticket/, 'ticket'],
  [/support|hilfe|help/, 'support'],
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

// Channel types that accept POST /channels/{id}/messages: text (0) and announcement (5).
// Category, voice, stage and forum do not.
export const TEXT_TYPES = [0, 5];
const TYPE_NAMES = { 2: 'Sprachkanal', 4: 'Kategorie', 13: 'Bühne', 15: 'Forum', 16: 'Medienkanal' };
const byPosition = (a, b) => a.position - b.position;

// Picks one channel: explicit ID first, then an exact name, then a pattern that must match
// exactly one channel. Never guesses between several candidates. All three paths accept
// only channels a bot can post into.
export function resolveChannel(channels, { label, envId, exact = [], pattern = null }) {
  if (envId) {
    const c = channels.find((x) => x.id === envId);
    if (!c) throw new Error(`${label}: Kanal-ID ${envId} gibt es auf diesem Server nicht`);
    if (!TEXT_TYPES.includes(c.type)) {
      throw new Error(`${label}: Kanal-ID ${envId} (#${c.name}) ist ${TYPE_NAMES[c.type] ?? `Typ ${c.type}`}, dort kann der Bot nicht posten`);
    }
    return { channel: c, how: 'per ID aus der Umgebung' };
  }
  const text = channels.filter((c) => TEXT_TYPES.includes(c.type)).sort(byPosition);
  for (const n of exact) {
    const c = text.find((x) => x.name.toLowerCase() === n);
    if (c) return { channel: c, how: `Name „${n}"` };
  }
  if (pattern) {
    const hits = text.filter((x) => pattern.test(x.name.toLowerCase()));
    if (hits.length === 1) return { channel: hits[0], how: 'Namensmuster' };
    if (hits.length > 1) return { channel: null, how: `mehrdeutig (${hits.map((h) => '#' + h.name).join(', ')}), ID setzen` };
  }
  return { channel: null, how: 'nicht gefunden' };
}

// --- emoji tags and topics ------------------------------------------------------

// Resolvable custom emoji tag, or null. Never falls back to a :shortcode:, which does not render.
export function emojiTag(name, map) {
  const id = map.get(name);
  return id ? `<:${name}:${id}>` : null;
}

// Topic keeps the existing text; a leading nx_ emoji is replaced, otherwise prepended.
export function topicWith(existing, tag) {
  const rest = (existing ?? '').replace(/^\s*(<:nx_[a-z_]+:\d+>|:nx_[a-z_]+:)\s*/, '').trim();
  return (rest ? `${tag} ${rest}` : tag).slice(0, 1024);
}

// --- messages -------------------------------------------------------------------

export const MESSAGE_LIMIT = 1900;

// Packs whole blocks into messages of at most `limit` characters. A block is never split.
export function chunkBlocks(header, blocks, { limit = MESSAGE_LIMIT, sep = '\n' } = {}) {
  const chunks = [];
  let cur = header;
  for (const b of blocks) {
    if (b.length > limit) throw new Error(`Block länger als ${limit} Zeichen: ${b.slice(0, 40)}…`);
    const next = cur ? `${cur}${sep}${b}` : b;
    if (next.length > limit) { chunks.push(cur); cur = b; } else cur = next;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

// Every posted message ends with a subtext marker "-# faq 1/2". Re-runs and rollback find
// their own messages by this marker, never by position, so another bot message in the
// channel is never adopted, overwritten or deleted.
const MARKER = /\n-# ([a-z]+) (\d+)\/(\d+)$/;

export function markChunks(key, chunks) {
  return chunks.map((c, i) => `${c}\n-# ${key} ${i + 1}/${chunks.length}`);
}

export function readMarker(content) {
  const m = MARKER.exec(content ?? '');
  return m ? { key: m[1], index: Number(m[2]) - 1, total: Number(m[3]) } : null;
}

// IDs of a post's messages by marker position. Holes stay undefined (to be posted);
// duplicates of one position keep the oldest. Messages by other authors are ignored.
export function findMarked(messages, authorId, key) {
  const ids = [];
  const sorted = [...messages].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  for (const m of sorted) {
    if (m.author?.id !== authorId) continue;
    const mk = readMarker(m.content);
    if (mk?.key === key && ids[mk.index] === undefined) ids[mk.index] = m.id;
  }
  return ids;
}

// --- slots ------------------------------------------------------------------------

export function slotPlan(wanted, existing, used, limit) {
  const exists = [], create = [], noSlot = [];
  let free = limit - used;
  for (const n of wanted) {
    if (existing.has(n)) exists.push(n);
    else if (free > 0) { create.push(n); free--; }
    else noSlot.push(n);
  }
  return { exists, create, noSlot };
}

export const EMOJI_SLOTS = [50, 100, 150, 250];
export const STICKER_SLOTS = [5, 15, 30, 60];

// --- http -------------------------------------------------------------------------

// One value from a wrangler .dev.vars file (KEY=value per line, optional quotes, # comments).
export function readDevVar(text, name) {
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0 || line.slice(0, eq).trim() !== name) continue;
    const v = line.slice(eq + 1).trim();
    return (/^(["']).*\1$/.test(v) ? v.slice(1, -1) : v) || null;
  }
  return null;
}

export const auditReason = (text) => encodeURIComponent(text);
export const isRetryableStatus = (status) => [500, 502, 503, 504].includes(status);

// POST creates something and is not idempotent: a 5xx or a lost response can mean it was
// created anyway. Such requests are never retried blindly; the caller looks first.
export const isIdempotent = (method) => method !== 'POST';

// Create with lookup: on an uncertain failure, ask `find` whether the object exists before
// posting again. `post` throws errors with .uncertain = true for that case.
export async function createOnce(post, find, { tries = 3 } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await post();
    } catch (err) {
      if (!err.uncertain) throw err;
      const found = await find();
      if (found) return found;
      if (i >= tries) throw err;
    }
  }
}

// Steps of the redesign (--redesign), in the order they run. `delete` only acts with --delete-old,
// and last: after roles and every structure channel are in place.
export const REDESIGN_CATEGORIES = ['roles', 'emojis', 'stickers', 'channels', 'images', 'posts', 'delete'];
const ALL_CATEGORIES = [...new Set([...CATEGORIES, ...REDESIGN_CATEGORIES])];
const VALUE_FLAGS = ['--only', '--keep', '--force-delete', '--download-url', '--download-file', '--download-version'];

export function parseArgs(argv) {
  const has = (f) => argv.includes(f);
  // "--flag value" or "--flag=value"; a value never starts with "--".
  const value = (flag) => {
    const i = argv.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
    if (i < 0) return undefined;
    const raw = argv[i].includes('=') ? argv[i].slice(argv[i].indexOf('=') + 1) : argv[i + 1];
    if (raw === undefined || raw.startsWith('--')) throw new Error(`${flag} braucht einen Wert`);
    return raw;
  };
  const list = (raw) => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = argv.filter((a, i) => a.startsWith('--') && !VALUE_FLAGS.includes(a.split('=')[0])
    && !['--apply', '--rollback', '--force-guild', '--show-content', '--post', '--redesign', '--delete-old'].includes(a)
    && !(i > 0 && VALUE_FLAGS.includes(argv[i - 1])));
  if (unknown.length) throw new Error(`Unbekannter Schalter: ${unknown.join(' ')}`);

  const redesign = has('--redesign');
  const rollback = has('--rollback');
  const valid = rollback ? ALL_CATEGORIES : redesign ? REDESIGN_CATEGORIES : CATEGORIES;
  let only = null;
  const onlyRaw = value('--only');
  if (onlyRaw !== undefined) {
    only = list(onlyRaw);
    const bad = only.filter((c) => !valid.includes(c));
    if (!only.length || bad.length) throw new Error(`--only erwartet ${valid.join('|')}, bekam „${onlyRaw}"`);
  }
  // Legacy mode: posts only on request. Redesign: everything. Rollback: everything unless narrowed.
  const cats = only ?? (rollback ? ALL_CATEGORIES : redesign ? REDESIGN_CATEGORIES
    : CATEGORIES.filter((c) => c !== 'posts' || has('--post')));
  const deleteOld = has('--delete-old');
  if (deleteOld && !redesign) throw new Error('--delete-old gibt es nur zusammen mit --redesign');
  const force = list(value('--force-delete'));
  if (force.length && !deleteOld) throw new Error('--force-delete gibt es nur zusammen mit --delete-old');
  return {
    apply: has('--apply'),
    rollback,
    redesign,
    deleteOld,
    forceGuild: has('--force-guild'),
    showContent: has('--show-content'),
    keep: list(value('--keep')),
    force,
    downloadUrl: value('--download-url'),
    downloadFile: value('--download-file'),
    downloadVersion: value('--download-version'),
    cats: new Set(cats),
  };
}
