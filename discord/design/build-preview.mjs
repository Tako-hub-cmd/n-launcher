// Renders the proposed server as a Discord-like page: node discord/design/build-preview.mjs
// Writes discord/design/preview.html (open it in a browser; no server needed) and, with
// Playwright and Microsoft Edge available, screenshots of every view to discord/design/preview/.
// Pass --no-shots to skip the screenshots.
import { writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { POSTS, COLOR, resolvePost, TIERS } from './embeds.mjs';
import { CATEGORIES, CHANNELS, ROLES } from './structure.mjs';
import { EMOJI, EMBLEMS, LOGO_EMOJI } from '../assets/src/glyphs.mjs';
import { HEADERS } from '../assets/src/scenes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_HTML = join(HERE, 'preview.html');
const OUT_SHOTS = join(HERE, 'preview');
const A = '../assets/export/';
const NEW_EMOJI = new Set(['announce', 'cart', 'clock', 'lifetime', 'shield', 'new', 'fix', 'bell', 'lock', LOGO_EMOJI]);

// "Now" for the preview: 9 Dec 2026, 13:00 in Berlin.
const NOW = 1796817600;

// --- text rendering --------------------------------------------------------------------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = (n) => `#${n.toString(16).padStart(6, '0').toUpperCase()}`;
const roleColor = (name) => ROLES.find((r) => r.name === name)?.color ?? null;

// Placeholders become markers first, so HTML escaping and markdown cannot touch them.
const MK = (kind, value) => `\u0001${kind}${value}\u0002`;
const EXAMPLE_VARS = { user: MK('U', 'Max'), thread: MK('T', 'lizenz-max'), note: 'Ticket lizenz-max', expires: String(NOW + 23 * 86400), redeemed: String(NOW - 7 * 86400), now_iso: new Date(NOW * 1000).toISOString() };
const markerCtx = {
  emoji: (n) => MK('E', n),
  channel: (k) => MK('C', k),
  role: (r) => MK('R', r),
  channelUrl: (k) => `#${k}`,
  asset: (p) => A + p,
  var: (n) => EXAMPLE_VARS[n] ?? (n.startsWith('price_') ? MK('P', n.slice(6)) : MK('V', n)),
};

const fmtDate = (t) => new Date(t * 1000).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin' });
const fmtTime = (t) => new Date(t * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
function fmtRel(t) {
  const d = t - NOW, a = Math.abs(d);
  const [n, u] = a < 3600 ? [Math.round(a / 60), 'Minute'] : a < 86400 ? [Math.round(a / 3600), 'Stunde'] : [Math.round(a / 86400), 'Tag'];
  const unit = n === 1 ? u : u === 'Tag' ? (d < 0 ? 'Tagen' : 'Tagen') : `${u}n`;
  return d < 0 ? `vor ${n} ${unit}` : `in ${n} ${unit}`;
}
const TS = { D: fmtDate, t: fmtTime, R: fmtRel };

const tierLabel = (k) => TIERS.find((t) => t.key === k)?.label ?? k;
function unmark(html) {
  return html.replace(/\u0001([A-Z])([^\u0002]*)\u0002/g, (_, k, v) => {
    if (k === 'E') return `<img class="emoji" src="${A}emoji/${v}.png" alt=":${v}:" title=":${v}:">`;
    if (k === 'C') return `<a class="mention" href="#${v}">${chanIcon(CHANNELS[v], 'mi')}${esc(CHANNELS[v].name)}</a>`;
    if (k === 'R') { const c = roleColor(v); return `<span class="mention role"${c ? ` style="--rc:${c}"` : ''}>@${esc(v)}</span>`; }
    if (k === 'U') return `<span class="mention">@${esc(v)}</span>`;
    if (k === 'T') return `<span class="mention">${chanIcon({ type: 'thread' }, 'mi')}${esc(v)}</span>`;
    if (k === 'P') return `<span class="ph" title="Platzhalter: Preis eintragen">Preis ${esc(tierLabel(v))}</span>`;
    return `<span class="ph">${esc(v)}</span>`;
  });
}

// Discord markdown subset used by the posts: code blocks, inline code, bold, line breaks, timestamps.
function md(text) {
  const codes = [];
  let s = esc(text);
  s = s.replace(/```\n?([\s\S]*?)```/g, (_, c) => { codes.push(`<pre>${c.replace(/\n$/, '')}</pre>`); return `\u0003${codes.length - 1}\u0004`; });
  s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(`<code>${c}</code>`); return `\u0003${codes.length - 1}\u0004`; });
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/&lt;t:(\d+):([DtR])&gt;/g, (_, t, f) => `<span class="ts">${TS[f](Number(t))}</span>`);
  s = s.replace(/\n/g, '<br>');
  s = s.replace(/\u0003(\d+)\u0004/g, (_, i) => codes[i]);
  return unmark(s);
}

// --- Discord pieces ------------------------------------------------------------------------

function chanIcon(ch, cls = 'ci') {
  const t = ch?.type ?? 'text';
  const paths = {
    text: 'M10 3 7.5 21M16.5 3 14 21M4 8.5h17M3 15.5h17',
    announcement: 'M4 10v4h3l6 4V6L7 10H4ZM16 9a4 4 0 0 1 0 6',
    forum: 'M4 5h13v9H9l-4 3v-3H4ZM19 9h1v9h-1v3l-3-3h-6',
    thread: 'M6 4v8a4 4 0 0 0 4 4h8M14 12l4 4-4 4',
  };
  return `<svg class="${cls}" viewBox="0 0 24 24"><path d="${paths[t] ?? paths.text}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function button(b) {
  const cls = { 1: 'b-primary', 2: 'b-secondary', 3: 'b-success', 4: 'b-danger', 5: 'b-secondary' }[b.style];
  const emoji = b.emoji ? `<img class="emoji" src="${A}emoji/${b.emoji.name}.png" alt="">` : '';
  const ext = b.style === 5 ? '<svg class="ext" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' : '';
  const tip = b.style === 5 ? `Link: ${b.url}` : `custom_id: ${b.custom_id}`;
  const tag = b.style === 5 && b.url.startsWith('#') ? `a href="${b.url}"` : 'span';
  return `<${tag} class="btn ${cls}" title="${esc(tip)}">${emoji}<span>${esc(b.label)}</span>${ext}</${tag.split(' ')[0]}>`;
}

function embed(em) {
  const timestamp = em.timestamp ? ` • Heute um ${fmtTime(NOW)}` : '';
  const fields = (em.fields ?? []).map((f) => `<div class="field${f.inline ? ' inline' : ''}"><div class="fn">${md(f.name)}</div><div class="fv">${md(f.value)}</div></div>`).join('');
  return `<div class="embed${em.thumbnail ? ' has-thumb' : ''}" style="--bar:${hex(em.color)}">
    ${em.author ? `<div class="author"><img src="${em.author.icon_url}" alt="">${esc(em.author.name)}</div>` : ''}
    ${em.title ? `<div class="title">${md(em.title)}</div>` : ''}
    ${em.description ? `<div class="desc">${md(em.description)}</div>` : ''}
    ${fields ? `<div class="fields">${fields}</div>` : ''}
    ${em.image ? `<img class="eimg" src="${em.image.url}" alt="">` : ''}
    ${em.thumbnail ? `<img class="thumb" src="${em.thumbnail.url}" alt="">` : ''}
    ${em.footer ? `<div class="footer"><img src="${em.footer.icon_url}" alt="">${esc(em.footer.text)}${timestamp}</div>` : ''}
  </div>`;
}

const BOT = { name: 'Nexus', avatar: `${A}brand/footer.png`, app: true };
const PEOPLE = {
  Betreiber: { role: 'Admin', initials: 'B' },
  Mika: { role: 'Team', initials: 'M' },
  Sven: { role: 'Team', initials: 'S' },
  Lena: { role: 'Kunde', initials: 'L' },
  Jonas: { role: 'Kunde', initials: 'J' },
  Ayla: { role: 'Kunde', initials: 'A' },
  Max: { role: null, initials: 'M' },
  Tom: { role: null, initials: 'T' },
};
const EMBLEM_OF = { Admin: 'admin', Team: 'team', Kunde: 'kunde', Tester: 'tester' };

function avatar(who) {
  if (who === BOT) return `<img class="avatar" src="${BOT.avatar}" alt="">`;
  const c = roleColor(who.role) ?? '#80848E';
  return `<div class="avatar ini" style="--ac:${c}">${who.initials}</div>`;
}
function nameTag(name, who) {
  if (who === BOT) return `<span class="uname">${BOT.name}</span><span class="apptag">APP</span>`;
  const c = roleColor(who.role);
  const em = EMBLEM_OF[who.role] ? `<img class="ricon" src="${A}roles/role_${EMBLEM_OF[who.role]}.png" alt="${who.role}" title="${who.role}">` : '';
  return `<span class="uname"${c ? ` style="color:${c}"` : ''}>${esc(name)}</span>${em}`;
}

// One message group. opts: { who, name, time, ephemeral, reply, pinned, kind, purpose, text }
function message(m, opts) {
  const who = opts.who ?? BOT;
  const files = (m.files ?? []).map((f) => `<img class="attach" src="${A}${f}" alt="">`).join('');
  const rows = (m.components ?? []).map((r) => `<div class="row">${r.components.map(button).join('')}</div>`).join('');
  return `<div class="msg${opts.ephemeral ? ' eph' : ''}">
    ${opts.note ? `<div class="note"><span class="kind k-${opts.kind}">${esc(opts.kindLabel)}</span>${esc(opts.note)}</div>` : ''}
    ${opts.reply ? `<div class="reply"><span class="rl"></span>${opts.reply}</div>` : ''}
    <div class="mrow">${avatar(who)}<div class="mbody">
      <div class="mhead">${nameTag(opts.name, who)}<span class="time">${opts.time ?? `Heute um ${fmtTime(NOW - 3600)}`}</span>${opts.pinned ? '<span class="pin" title="angeheftet">📌</span>' : ''}</div>
      ${m.content ? `<div class="content">${md(m.content)}</div>` : ''}
      ${opts.text ? `<div class="content">${md(opts.text)}</div>` : ''}
      ${files}
      ${(m.embeds ?? []).map(embed).join('')}
      ${rows}
      ${opts.ephemeral ? '<div class="ephnote"><svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>Nur du kannst das sehen · <u>Nachricht verwerfen</u></div>' : ''}
    </div></div>
  </div>`;
}

const KIND = { pinned: 'Angeheftet, vom Setup-Skript', template: 'Vorlage, je Ereignis', reply: 'Antwort des Workers' };
const post = (key) => POSTS.find((p) => p.key === key);
function postMessages(key, extra = {}) {
  const p = post(key);
  const resolved = resolvePost(p.messages, markerCtx);
  return resolved.map((m, i) => message(m, {
    ...extra,
    note: i === 0 ? p.purpose : null,
    kind: p.kind,
    kindLabel: KIND[p.kind],
    pinned: p.kind === 'pinned',
  })).join('');
}

// --- views ---------------------------------------------------------------------------------

const userMsg = (name, text, extra = {}) => message({}, { who: PEOPLE[name], name, text, ...extra });
const usedCmd = (name, cmd) => `<span class="avatar ini xs" style="--ac:${roleColor(PEOPLE[name].role) ?? '#80848E'}">${PEOPLE[name].initials}</span> <strong>${esc(name)}</strong> hat <span class="cmd">${esc(cmd)}</span> benutzt`;

function emptyState(ch, text) {
  return `<div class="empty"><div class="eicon">${chanIcon(ch, 'big')}</div><h2>Willkommen in ${esc(ch.name)}!</h2><p>${esc(text)}</p></div>`;
}

const VIEWS = {
  willkommen: () => postMessages('willkommen'),
  regeln: () => postMessages('regeln'),
  ankuendigungen: () => postMessages('ankuendigung', { time: `Heute um ${fmtTime(NOW - 600)}` }),
  status: () => postMessages('status') + postMessages('status-stoerung', { time: `Heute um ${fmtTime(NOW - 3000)}` }),
  download: () => postMessages('download'),
  changelog: () => postMessages('changelog'),
  faq: () => postMessages('faq'),
  fehlercodes: () => postMessages('fehlercodes'),
  tickets: () => postMessages('tickets')
    + postMessages('ticket-art', { ephemeral: true, reply: usedCmd('Max', 'Ticket öffnen'), time: `Heute um ${fmtTime(NOW - 120)}` })
    + postMessages('ticket-offen', { ephemeral: true, reply: usedCmd('Max', 'Lizenz kaufen'), time: `Heute um ${fmtTime(NOW - 60)}` }),
  'thread-lizenz': () => postMessages('ticket-lizenz', { time: `Heute um ${fmtTime(NOW - 110)}` })
    + userMsg('Max', 'Hi, ich hätte gern 1 Monat.', { time: `Heute um ${fmtTime(NOW - 90)}` })
    + userMsg('Mika', 'Alles klar, 1 Monat. Die Zahlungsdaten schreibe ich dir gleich hier ins Ticket.', { time: `Heute um ${fmtTime(NOW - 60)}` })
    + postMessages('ticket-geschlossen', { time: `Heute um ${fmtTime(NOW - 10)}` }),
  'thread-support': () => postMessages('ticket-support', { time: `Heute um ${fmtTime(NOW - 300)}` })
    + userMsg('Lena', 'Vorprüfung bricht bei FPGA ab: `E_FPGA_INIT`. Log hängt an.', { time: `Heute um ${fmtTime(NOW - 240)}` }),
  chat: () => emptyState(CHANNELS.chat, 'Nur für Kunden. Kein Bot-Beitrag: Der Kanal gehört den Mitgliedern. Support läuft weiter über Tickets.'),
  vorschlaege: () => emptyState(CHANNELS.vorschlaege, 'Forum, nur für Kunden. Ein Beitrag pro Idee; Tags „Eingeplant", „Erledigt", „Abgelehnt" setzt das Team.'),
  team: () => postMessages('key-erstellt', { ephemeral: true, who: BOT, reply: usedCmd('Betreiber', '/key erstellen'), time: `Heute um ${fmtTime(NOW - 240)}` })
    + postMessages('lizenz-info', { ephemeral: true, reply: usedCmd('Betreiber', '/lizenz info'), time: `Heute um ${fmtTime(NOW - 180)}` })
    + postMessages('geraet-kontingent', { ephemeral: true, reply: usedCmd('Betreiber', '/lizenz geraet-zuruecksetzen'), time: `Heute um ${fmtTime(NOW - 120)}` })
    + postMessages('keine-berechtigung', { ephemeral: true, reply: usedCmd('Mika', '/key erstellen'), time: `Heute um ${fmtTime(NOW - 60)}` }),
  log: () => emptyState(CHANNELS.log, 'Ziel für AutoMod-Meldungen (Einladungslinks, Erwähnungs-Spam). Später kann der Worker hier Schlüssel-Erzeugung und Gerätewechsel protokollieren, ohne Klartext-Schlüssel.'),
};

const THREADS = { tickets: [['thread-lizenz', 'lizenz-max'], ['thread-support', 'support-lena']] };
const THREAD_TITLE = { 'thread-lizenz': 'lizenz-max', 'thread-support': 'support-lena' };

// --- design system view ------------------------------------------------------------------------

function designView() {
  const sw = (name, n, use) => `<div class="sw"><span style="background:${hex(n)}"></span><b>${name}</b><code>${hex(n)}</code><em>${esc(use)}</em></div>`;
  const allEmoji = [LOGO_EMOJI, ...EMOJI];
  const emojiGrid = allEmoji.map((n) => `<div class="eg${NEW_EMOJI.has(n) ? ' new' : ''}"><img src="${A}emoji/nx_${n}.png" width="32" height="32" alt=""><img src="${A}emoji/nx_${n}.png" width="22" height="22" alt=""><code>nx_${n}</code></div>`).join('');
  const roleRow = ROLES.map((r) => `<tr><td>${r.icon ? `<img src="${A}${r.icon}" width="16"> <img src="${A}${r.icon}" width="20"> <img src="${A}${r.icon}" width="32">` : '—'}</td>
    <td><span style="color:${r.color ?? '#DBDEE1'};font-weight:600">${esc(r.name)}</span></td><td><code>${r.color ?? 'keine'}</code></td><td>${r.hoist ? 'ja' : 'nein'}</td><td>${esc(r.purpose)}</td></tr>`).join('');
  const AUD = ['everyone', 'kunde', 'team', 'admin'];
  const cell = (x) => `<td class="acc a-${x ?? 'none'}">${x ?? '—'}</td>`;
  const matrix = CATEGORIES.map((c) => `<tr class="cat"><td colspan="6">${esc(c.name)}</td></tr>`
    + c.channels.map((ch) => `<tr><td>${esc(ch.name)}</td><td>${{ text: 'Text', announcement: 'Ankündigung', forum: 'Forum' }[ch.type]}</td>${AUD.map((a) => cell(ch.access[a])).join('')}</tr>`).join('')).join('');
  const headers = Object.keys(HEADERS).map((k) => `<img src="${A}headers/${k}.png" width="300" alt="${k}">`).join('');
  return `<div class="design">
    <h1><img src="${A}emoji/nx_nexus.png" width="28"> Design-System</h1>
    <p class="lead">Vorschlag für den Neuaufbau. Alles hier ist aus <code>discord/assets</code> und <code>discord/design</code> erzeugt; nichts davon ist schon auf dem Server.</p>
    <h2>Farben</h2><div class="sws">
      ${sw('Akzent', COLOR.accent, 'Einstieg, Kauf, Ankündigung, Ausfall, Fehlerantwort, Admin')}
      ${sw('Graphit', COLOR.graphite, 'Nachschlagen: Regeln, FAQ, Fehlercodes, Download, Changelog')}
      ${sw('Weiß', COLOR.white, 'Erfolg, „alles läuft", Kunde')}
      ${sw('Bernstein', COLOR.amber, 'Störung, Warnung')}
      ${sw('Grau', COLOR.muted, 'Wartung, geschlossen')}
      ${sw('Grund', 0x05060A, 'Bildgrund: Icon, Banner, Kopfbilder')}
    </div>
    <h2>Server-Bilder</h2>
    <div class="imgs"><div><img src="${A}server/icon.png" width="96" style="border-radius:50%"><img src="${A}server/icon.png" width="48" style="border-radius:50%"><img src="${A}server/icon.png" width="32" style="border-radius:50%"><p>Server-Icon 512×512</p></div>
      <div><img src="${A}server/banner.png" width="384"><p>Banner 960×540, neu mit Zeile „Launcher"</p></div>
      <div><img src="${A}server/splash.png" width="384"><p>Einladungs-Hintergrund 1920×1080</p></div></div>
    <h2>Rollen und Embleme</h2><table class="tbl"><tr><th>Emblem 16 / 20 / 32 px</th><th>Rolle</th><th>Farbe</th><th>getrennt</th><th>Zweck</th></tr>${roleRow}</table>
    <h2>Emojis <small>${allEmoji.length} von 50 freien Plätzen · rot umrandet = neu</small></h2><div class="egrid">${emojiGrid}</div>
    <h2>Embed-Bausteine</h2>
    <div class="imgs"><div><img src="${A}brand/footer.png" width="20" style="border-radius:50%"> <img src="${A}brand/footer.png" width="64" style="border-radius:50%"><p>Footer-Icon (20 px rund)</p></div>
      <div><img src="${A}brand/thumb.png" width="80" style="border-radius:8px"><p>Thumbnail (80 px)</p></div></div>
    <div class="heads">${headers}</div>
    <h2>Kanäle und Rechte</h2><table class="tbl acc-t"><tr><th>Kanal</th><th>Typ</th><th>@everyone</th><th>Kunde</th><th>Team</th><th>Admin</th></tr>${matrix}</table>
  </div>`;
}

// --- page ------------------------------------------------------------------------------------

function sidebar() {
  const cats = CATEGORIES.map((c) => `<div class="cat"><svg viewBox="0 0 24 24"><path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>${esc(c.name)}</div>`
    + c.channels.map((ch) => `<a class="ch" href="#${ch.key}" data-v="${ch.key}">${chanIcon(ch)}<span>${esc(ch.name)}</span>${['team', 'log'].includes(ch.key) || ch.access.everyone == null ? '<svg class="lock" viewBox="0 0 24 24"><rect x="6" y="11" width="12" height="9" rx="2" fill="currentColor"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>' : ''}</a>`
      + (THREADS[ch.key] ?? []).map(([v, n]) => `<a class="ch th" href="#${v}" data-v="${v}"><span class="branch"></span><span>${esc(n)}</span></a>`).join('')).join('')).join('');
  return `<nav class="side"><div class="side-in">
    <div class="sbanner"><img src="${A}server/banner.png" alt=""><div class="sname">Nexus<svg viewBox="0 0 24 24"><path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></div></div>
    <div class="chans"><a class="ch design-link" href="#design" data-v="design"><img class="emoji" src="${A}emoji/nx_nexus.png" alt=""><span>Design-System</span></a>${cats}</div>
    <div class="me"><div class="avatar ini" style="--ac:#E8202F">B</div><div><b>Betreiber</b><small>Online</small></div></div>
  </div></nav>`;
}

function memberList() {
  const groups = [['Admin', ['Betreiber']], ['Team', ['Mika', 'Sven']], ['Kunde', ['Lena', 'Jonas', 'Ayla']], ['Online', ['Nexus', 'Max', 'Tom']]];
  return `<aside class="members">${groups.map(([g, list]) => `<div class="mg">${esc(g)} — ${list.length}</div>`
    + list.map((n) => {
      const who = n === 'Nexus' ? BOT : PEOPLE[n];
      const c = who === BOT ? null : roleColor(who.role);
      return `<div class="mem">${avatar(who)}<span style="${c ? `color:${c}` : ''}">${esc(n)}</span>${who === BOT ? '<span class="apptag">APP</span>' : ''}</div>`;
    }).join('')).join('')}</aside>`;
}

function topic(ch) {
  return ch ? unmark(esc(resolvePost(ch.topic, markerCtx))) : '';
}

function page() {
  const views = Object.entries(VIEWS).map(([k, fn]) => {
    const ch = CHANNELS[k];
    const title = ch ? `${chanIcon(ch)}<b>${esc(ch.name)}</b><span class="div"></span><span class="topic">${topic(ch)}</span>`
      : `${chanIcon({ type: 'thread' })}<b>${esc(THREAD_TITLE[k])}</b><span class="div"></span><span class="topic">Privater Thread in ${esc(CHANNELS.tickets.name)}. Sichtbar für Ersteller, Team und Admin.</span>`;
    return `<section class="view" id="v-${k}"><header class="chead">${title}</header><div class="msgs">${fn()}</div></section>`;
  }).join('') + `<section class="view" id="v-design"><header class="chead"><b>Design-System</b><span class="div"></span><span class="topic">Farben, Bilder, Rollen, Emojis und Rechte im Überblick</span></header><div class="msgs">${designView()}</div></section>`;
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Nexus – Discord-Redesign (Vorschau)</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style></head><body>
<div class="app">
  <div class="rail"><div class="home"><svg viewBox="0 0 24 24"><path d="M5 9l7-5 7 5v10H5Z" fill="currentColor"/></svg></div><div class="sep"></div>
    <div class="srv active"><span class="pill"></span><img src="${A}server/icon.png" alt="Nexus"></div></div>
  ${sidebar()}
  <main class="main">${views}</main>
  ${memberList()}
</div>
<script>
function show(){var k=(location.hash||'#willkommen').slice(1);if(!document.getElementById('v-'+k))k='willkommen';
document.querySelectorAll('.view').forEach(function(v){v.style.display=v.id==='v-'+k?'flex':'none'});
document.querySelectorAll('.ch').forEach(function(a){a.classList.toggle('sel',a.dataset.v===k)});window.scrollTo(0,0);}
addEventListener('hashchange',show);show();
</script></body></html>`;
}

const CSS = `
*{box-sizing:border-box}html,body{margin:0;background:#313338}
body{font:16px/1.375 'gg sans','Segoe UI','Noto Sans',system-ui,sans-serif;color:#DBDEE1;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
.app{display:flex;min-height:100vh}
.rail{width:72px;background:#1E1F22;flex:none;display:flex;flex-direction:column;align-items:center;padding-top:12px;gap:8px}
.home{width:48px;height:48px;border-radius:50%;background:#313338;display:grid;place-items:center;color:#DBDEE1}.home svg{width:24px}
.sep{width:32px;height:2px;background:#35363C;border-radius:1px}
.srv{position:relative;width:48px;height:48px}.srv img{width:48px;height:48px;border-radius:16px}
.srv .pill{position:absolute;left:-16px;top:4px;width:8px;height:40px;border-radius:0 4px 4px 0;background:#F2F3F5}
.side{width:240px;flex:none;background:#2B2D31}.side-in{display:flex;flex-direction:column;position:sticky;top:0;height:100vh}
.sbanner{position:relative;height:135px;flex:none;overflow:hidden}.sbanner img{width:240px;display:block}
.sbanner .sname{position:absolute;inset:0 0 auto 0;height:48px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;font-weight:600;color:#F2F3F5;background:linear-gradient(rgba(0,0,0,.55),transparent)}
.sname svg,.cat svg{width:16px}
.chans{flex:1;overflow:auto;padding:8px 8px 16px}
.cat{display:flex;align-items:center;gap:2px;margin:18px 0 4px;font-size:12px;font-weight:600;letter-spacing:.02em;color:#949BA4;text-transform:uppercase}
.ch{display:flex;align-items:center;gap:6px;height:34px;padding:0 8px;margin:1px 0;border-radius:4px;color:#949BA4;font-weight:500}
.ch:hover{background:#35373C;color:#DBDEE1}.ch.sel{background:#404249;color:#F2F3F5}
.ch .ci{width:20px;height:20px;flex:none;color:#80848E}.ch span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch .lock{width:12px;margin-left:auto;color:#80848E}
.ch.th{height:28px;padding-left:32px;font-size:15px;position:relative}.branch{position:absolute;left:16px;top:-6px;width:12px;height:20px;border-left:1.5px solid #4E5058;border-bottom:1.5px solid #4E5058;border-bottom-left-radius:8px}
.design-link{color:#F2F3F5;background:rgba(232,32,47,.12)}
.me{height:52px;background:#232428;display:flex;align-items:center;gap:8px;padding:0 8px;font-size:14px}.me small{display:block;color:#949BA4;font-size:12px}
.main{flex:1;min-width:0;display:flex}
.view{flex:1;flex-direction:column;min-width:0}
.chead{height:48px;display:flex;align-items:center;gap:8px;padding:0 16px;border-bottom:1px solid #26272B;box-shadow:0 1px 0 rgba(0,0,0,.2);position:sticky;top:0;background:#313338;z-index:2}
.chead b{color:#F2F3F5;white-space:nowrap}.chead .ci{width:24px;color:#80848E;flex:none}
.chead .div{width:1px;height:24px;background:#3F4147;flex:none}.topic{font-size:14px;color:#949BA4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.msgs{padding:16px 0 32px}
.msg{padding:2px 48px 6px 16px;margin-top:14px}.msg:hover{background:#2E3035}
.msg.eph{background:rgba(88,101,242,.05)}
.note{margin:0 0 8px 56px;font-size:12px;color:#949BA4;display:flex;gap:8px;align-items:center}
.kind{padding:1px 6px;border-radius:4px;font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.03em}
.k-pinned{background:rgba(232,32,47,.16);color:#FF8A92}.k-template{background:rgba(229,184,0,.14);color:#E5B800}.k-reply{background:rgba(148,155,164,.16);color:#B5BAC1}
.reply{margin:0 0 4px 56px;font-size:14px;color:#B5BAC1;display:flex;align-items:center;gap:4px;position:relative}
.rl{position:absolute;left:-36px;top:9px;width:30px;height:12px;border-left:2px solid #4E5058;border-top:2px solid #4E5058;border-top-left-radius:6px}
.cmd{color:#C9CDFB;background:rgba(88,101,242,.3);border-radius:3px;padding:0 2px}
.mrow{display:flex;gap:16px}.avatar{width:40px;height:40px;border-radius:50%;flex:none}
.avatar.ini{display:grid;place-items:center;font-weight:600;color:#fff;background:color-mix(in srgb,var(--ac) 55%,#2B2D31)}
.avatar.xs{width:16px;height:16px;font-size:9px;display:inline-grid}
.mbody{min-width:0;flex:1}
.mhead{display:flex;align-items:center;gap:6px;height:22px}
.uname{color:#F2F3F5;font-weight:500}.ricon{width:20px;height:20px}
.apptag{background:#5865F2;color:#fff;font-size:10px;font-weight:600;border-radius:3px;padding:0 4px;height:15px;line-height:15px}
.time{font-size:12px;color:#949BA4;margin-left:2px}.pin{font-size:12px}
.content{margin:2px 0}
.attach{display:block;width:520px;max-width:100%;border-radius:8px;margin:6px 0 2px}
.embed{position:relative;max-width:520px;margin-top:6px;background:#2B2D31;border-left:4px solid var(--bar);border-radius:4px;padding:8px 16px 16px 12px;display:flex;flex-direction:column}
.embed.has-thumb{padding-right:112px}
.thumb{position:absolute;right:16px;top:16px;width:80px;height:80px;border-radius:8px;object-fit:cover}
.author{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:14px;font-weight:600;color:#F2F3F5}.author img{width:24px;height:24px;border-radius:50%}
.title{margin-top:8px;font-size:16px;font-weight:600;color:#F2F3F5}
.desc{margin-top:8px;font-size:14px;line-height:1.375}
.fields{display:grid;grid-template-columns:repeat(3,1fr);gap:8px 16px;margin-top:8px}
.field{grid-column:1/-1;font-size:14px}.field.inline{grid-column:auto}
.fn{font-weight:600;color:#F2F3F5;margin-bottom:2px}
.footer{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;color:#B5BAC1;font-weight:500}.footer img{width:20px;height:20px;border-radius:50%}
.eimg{margin-top:16px;max-width:100%;border-radius:4px}
code{font:13px/1.3 Consolas,'Cascadia Mono',monospace;background:#1E1F22;border:1px solid #1A1B1E;border-radius:4px;padding:1px 4px;color:#DBDEE1}
pre{font:13px/1.45 Consolas,'Cascadia Mono',monospace;background:#1E1F22;border:1px solid #1A1B1E;border-radius:4px;padding:8px;margin:6px 0 0;color:#DBDEE1;white-space:pre-wrap}
.emoji{width:22px;height:22px;vertical-align:-6px;object-fit:contain}.emoji.sm{width:16px;height:16px;vertical-align:-3px;border-radius:50%}
.desc .emoji,.fv .emoji{width:20px;height:20px;vertical-align:-5px}
.mention{background:rgba(88,101,242,.3);color:#C9CDFB;border-radius:3px;padding:0 2px;font-weight:500;white-space:nowrap}
.mention .mi{width:14px;height:14px;vertical-align:-2px;margin-right:1px}
.mention.role{background:color-mix(in srgb,var(--rc,#5865F2) 20%,transparent);color:var(--rc,#C9CDFB)}
.ts{background:rgba(255,255,255,.06);border-radius:3px;padding:0 2px}
.ph{background:rgba(229,184,0,.14);color:#E5B800;border:1px dashed rgba(229,184,0,.6);border-radius:3px;padding:0 3px;font-size:13px}
.row{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:2px 16px;border-radius:8px;font-size:14px;font-weight:500;color:#fff;cursor:pointer}
.btn .emoji{width:18px;height:18px;vertical-align:0}.btn .ext{width:14px}
.b-secondary{background:#4E5058}.b-danger{background:#DA373C}.b-primary{background:#5865F2}.b-success{background:#248046}
.ephnote{display:flex;align-items:center;gap:4px;font-size:12px;color:#949BA4;margin-top:4px}.ephnote svg{width:16px}.ephnote u{color:#00A8FC;text-decoration:none}
.empty{padding:32px 16px}.empty .eicon{width:68px;height:68px;border-radius:50%;background:#41434A;display:grid;place-items:center}.empty .big{width:40px;color:#F2F3F5}
.empty h2{color:#F2F3F5;font-size:28px;margin:8px 0}.empty p{color:#B5BAC1;max-width:620px}
.members{width:240px;flex:none;background:#2B2D31;padding:8px 8px 24px}
.mg{margin:20px 8px 4px;font-size:12px;font-weight:600;color:#949BA4;text-transform:uppercase}
.mem{display:flex;align-items:center;gap:10px;height:42px;padding:0 8px;border-radius:4px;font-weight:500;color:#949BA4}.mem .avatar{width:32px;height:32px;font-size:14px}
.design{padding:0 24px;max-width:1100px}.design h1{color:#F2F3F5;font-size:24px;display:flex;gap:10px;align-items:center}
.design h2{color:#F2F3F5;font-size:16px;margin:28px 0 10px;padding-top:12px;border-top:1px solid #3F4147}.design h2 small{color:#949BA4;font-weight:400;margin-left:8px}
.lead{color:#B5BAC1}
.sws{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.sw{display:grid;grid-template-columns:40px 1fr;grid-template-rows:auto auto auto;column-gap:10px;background:#2B2D31;border-radius:8px;padding:10px;font-size:13px}
.sw span{grid-row:1/4;width:40px;height:40px;border-radius:8px;border:1px solid #3F4147}.sw b{color:#F2F3F5}.sw code{justify-self:start}.sw em{color:#949BA4;font-style:normal;font-size:12px}
.imgs{display:flex;gap:18px;align-items:flex-end;flex-wrap:wrap}.imgs>div{display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap}.imgs p{width:100%;margin:4px 0 0;font-size:12px;color:#949BA4}
.tbl{border-collapse:collapse;font-size:13px;width:100%}.tbl th{text-align:left;color:#949BA4;font-weight:600;padding:6px 8px;border-bottom:1px solid #3F4147}
.tbl td{padding:6px 8px;border-bottom:1px solid #2B2D31;vertical-align:middle}.tbl img{vertical-align:middle;margin-right:4px}
.tbl tr.cat td{color:#949BA4;font-weight:600;font-size:12px;padding-top:12px}
.acc{font-weight:500}.a-none{color:#5C5E66}.a-lesen{color:#B5BAC1}.a-schreiben{color:#F2F3F5}.a-threads{color:#E5B800}.a-verwalten{color:#FF8A92}
.egrid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}.eg{display:flex;align-items:center;gap:8px;background:#2B2D31;border-radius:6px;padding:6px 8px;font-size:12px;border:1px solid transparent}
.eg.new{border-color:rgba(232,32,47,.55)}.eg code{background:none;border:0;padding:0;font-size:11.5px;color:#B5BAC1}
.heads{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.heads img{border-radius:6px}
`;

// --- write ------------------------------------------------------------------------------------

await writeFile(OUT_HTML, page());
console.log(`ok   ${OUT_HTML}`);

if (!process.argv.includes('--no-shots')) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { console.log('Playwright nicht gefunden: keine Screenshots.'); process.exit(0); }
  const browser = await chromium.launch({ channel: 'msedge' }).catch(() => chromium.launch());
  const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await mkdir(OUT_SHOTS, { recursive: true });
  for (const f of await readdir(OUT_SHOTS)) if (f.endsWith('.png')) await unlink(join(OUT_SHOTS, f));
  const order = ['design', ...Object.keys(VIEWS)];
  const url = pathToFileURL(OUT_HTML).href;
  for (const [i, k] of order.entries()) {
    await page2.goto(`${url}#${k}`);
    await page2.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((im) => im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; }))); });
    const file = join(OUT_SHOTS, `${String(i).padStart(2, '0')}-${k}.png`);
    await page2.screenshot({ path: file, fullPage: true });
    console.log(`ok   ${file}`);
  }
  await browser.close();
}
