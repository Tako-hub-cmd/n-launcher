// Proposed bot posts for the Nexus Discord (redesign 2026-12), as Discord message objects.
// Data only: nothing here talks to Discord. The setup script (discord/setup) or the Worker
// resolves the placeholders below and sends the messages.
//
// Placeholders (resolved by resolvePost with a ctx, see the test and the preview):
//   {{e:nx_name}}      server emoji -> <:nx_name:id>
//   {{#key}}           channel mention -> <#id>       (key from structure.mjs)
//   {{@Role}}          role mention -> <@&id>         (only in `content`: mentions in embeds never ping)
//   {{url:#key}}       channel link https://discord.com/channels/<guild>/<id> (link buttons)
//   {{asset:path}}     image, path relative to discord/assets/export
//                      (Discord: attachment://<file> or a hosted URL, see the proposal)
//   {{var:name}}       value filled when posting (version, prices, user, timestamps)
// Button emojis are { name } objects; the sender adds the id.
//
// Message shape: { content?, files?: [asset paths shown above the embeds], embeds, components? }
// Post shape:    { key, channel, kind, purpose, messages }
//   kind: 'pinned'   posted once by the setup script, edited in place, pinned
//         'template' posted again for each event (release, announcement, incident)
//         'reply'    sent by the Worker as an interaction response or in a ticket thread
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONTRACT = JSON.parse(readFileSync(join(HERE, '..', '..', 'loader', 'api', 'contract.json'), 'utf8'));

// --- visual system -----------------------------------------------------------------

export const COLOR = {
  accent: 0xE8202F,   // Markenrot: Einstieg, Kauf, Ankündigung, Ausfall, Fehlerantwort
  graphite: 0x4E5058, // Nachschlagen: Regeln, FAQ, Fehlercodes, Download, Changelog, Support
  white: 0xF2F2F4,    // Erfolg und „alles läuft"
  amber: 0xE5B800,    // Störung, Warnung (wie im Launcher)
  muted: 0x8A8A93,    // Wartung, geschlossen, erledigt
};

export const BRAND = {
  name: 'Nexus',
  footerIcon: '{{asset:brand/footer.png}}',
  thumb: '{{asset:brand/thumb.png}}',
};

export const footer = (area) => ({ text: `${BRAND.name} · ${area}`, icon_url: BRAND.footerIcon });
const author = (name = 'Nexus Launcher') => ({ name, icon_url: BRAND.footerIcon });

const e = (name) => `{{e:${name}}}`;
const ch = (key) => `{{#${key}}}`;
const v = (name) => `{{var:${name}}}`;
const lines = (...xs) => xs.filter(Boolean).join('\n');
const rec = (code) => CONTRACT.error_codes[code].recommendation;
const msg = (code) => CONTRACT.error_codes[code].message;

const linkButton = (label, url, emoji) => ({ type: 2, style: 5, label, url, ...(emoji && { emoji: { name: emoji } }) });
const button = (label, custom_id, style, emoji) => ({ type: 2, style, label, custom_id, ...(emoji && { emoji: { name: emoji } }) });
const row = (...components) => ({ type: 1, components });
// Discord button styles: 1 primary (blurple, unused: off-brand), 2 secondary, 4 danger (red, used for
// the one main action of a post), 5 link.
const STYLE = { main: 4, secondary: 2 };

export const TIERS = [
  { key: '1d', label: '1 Tag', span: '24 Stunden', emoji: 'nx_clock' },
  { key: '3d', label: '3 Tage', span: '72 Stunden', emoji: 'nx_clock' },
  { key: '1w', label: '1 Woche', span: '7 Tage', emoji: 'nx_clock' },
  { key: '1m', label: '1 Monat', span: '30 Tage', emoji: 'nx_clock' },
  { key: 'lifetime', label: 'Lifetime', span: 'unbegrenzt', emoji: 'nx_lifetime' },
];

// Prices set by the owner on 2026-12-09.
export const PRICES = { '1d': '3 €', '3d': '6 €', '1w': '10 €', '1m': '18 €', lifetime: '60 €' };

// Worst-case length of a text once its placeholders are resolved (20-digit IDs). pack() measures
// with this, so a post split here still fits after the sender fills in real IDs and values.
const PLACEHOLDER = /\{\{(e:([a-z_]+)|#([a-z_]+)|@([^}]+)|url:#([a-z_]+)|asset:([^}]+)|var:([a-z_0-9]+))\}\}/g;
const WORST_ID = '9'.repeat(20);
const worstText = (text) => (typeof text === 'string' ? text.replace(PLACEHOLDER, (_, __, em, chan, role, url, asset) =>
  em ? `<:${em}:${WORST_ID}>` : chan ? `<#${WORST_ID}>` : role ? `<@&${WORST_ID}>`
    : url ? `https://discord.com/channels/${WORST_ID}/${WORST_ID}` : asset ? `attachment://${asset}` : 'v'.repeat(120)) : text);
const worstEmbed = (em) => ({
  ...em,
  title: worstText(em.title),
  description: worstText(em.description),
  fields: em.fields?.map((f) => ({ name: worstText(f.name), value: worstText(f.value) })),
  author: em.author && { name: worstText(em.author.name) },
});

// Splits embeds into messages within Discord's limits (10 embeds, 6000 characters per message).
// The footer goes on the last embed of each message; header files only on the first message.
export function pack(embeds, { files, area, content, components } = {}) {
  const messages = [];
  let cur = [];
  let size = 0;
  for (const em of embeds) {
    const n = embedChars(worstEmbed({ ...em, footer: footer(area) }));
    if (cur.length && (cur.length === 10 || size + n > 6000)) { messages.push(cur); cur = []; size = 0; }
    cur.push(em); size += n;
  }
  if (cur.length) messages.push(cur);
  return messages.map((list, i) => ({
    ...(i === 0 && content ? { content } : {}),
    ...(i === 0 && files ? { files } : {}),
    embeds: list.map((em, j) => (j === list.length - 1 ? { ...em, footer: footer(area) } : em)),
    ...(i === messages.length - 1 && components ? { components } : {}),
  }));
}

// Characters Discord counts towards the 6000 limit.
export function embedChars(em) {
  return (em.title ?? '').length + (em.description ?? '').length
    + (em.fields ?? []).reduce((s, f) => s + f.name.length + f.value.length, 0)
    + (em.footer?.text ?? '').length + (em.author?.name ?? '').length;
}

// --- pinned posts ----------------------------------------------------------------------

function willkommen() {
  return pack([{
    color: COLOR.accent,
    title: 'Willkommen bei Nexus',
    description: 'Nexus ist der Launcher für deine DMA-Karte. Lizenz, Download und Support findest du hier, alles an einem Ort.',
    fields: [
      { name: 'In vier Schritten startklar', value: lines(
        `${e('nx_one')} **Regeln lesen** · ${ch('regeln')}`,
        `${e('nx_two')} **Launcher laden** · ${ch('download')}`,
        `${e('nx_three')} **Lizenz kaufen** · per Ticket in ${ch('tickets')}`,
        `${e('nx_four')} **Einlösen** · im Launcher mit Discord anmelden, dann **Lizenz einlösen**`,
      ) },
      { name: 'Gut zu wissen', value: lines(
        `${e('nx_info')} Der Launcher startet nur, solange du auf diesem Server bist.`,
        `${e('nx_warn')} Das Team schreibt dir nie zuerst per DM. Solche Nachrichten sind Betrug.`,
      ) },
      { name: 'Hilfe', value: `${e('nx_support')} Erst ${ch('faq')} und ${ch('fehlercodes')} ansehen. Hilft das nicht, öffne ein Ticket in ${ch('tickets')}.` },
    ],
  }], {
    area: 'Willkommen',
    files: ['headers/willkommen.png'],
    components: [row(
      linkButton('Regeln', '{{url:#regeln}}', 'nx_rules'),
      linkButton('Download', '{{url:#download}}', 'nx_download'),
      linkButton('Lizenz kaufen', '{{url:#tickets}}', 'nx_cart'),
    )],
  });
}

const RULES_LICENCE = [
  ['Mitgliedschaft ist Voraussetzung.', 'Der Launcher prüft bei jedem Start, ob du auf diesem Server bist. Ohne Mitgliedschaft startet er nicht (`E_GUILD_MISSING`).'],
  ['Eine Lizenz, ein Gerät.', 'Die Lizenz ist an dein Discord-Konto und die Hardware-ID gebunden (`E_HWID_MISMATCH`). Gerätewechsel nur über ein Ticket, höchstens 2 in 30 Tagen (`E_HWID_QUOTA`).'],
  ['Schlüssel nie teilen oder öffentlich posten.', 'Ein Schlüssel gilt einmal. Wer ihn zuerst einlöst, bindet ihn an sein Gerät; für dich ist er danach ungültig (`E_LICENCE_INVALID`).'],
  ['Nur den offiziellen Launcher verwenden.', `Nur aus ${ch('download')} laden. Veränderte Dateien erkennt der Launcher beim Start (\`E_INTEGRITY\`), beschädigte Downloads an der Prüfsumme (\`E_CHECKSUM\`).`],
  ['Kauf und Support laufen über Tickets.', `In ${ch('tickets')} sieht das Team Fehlercode, Log und Verlauf zusammen. Tokens und Hardware-ID sind im Log geschwärzt.`],
  ['Gesperrte Konten klären das im Ticket.', `\`E_BANNED\`: ${msg('E_BANNED')} ${rec('E_BANNED')}`],
];
const RULES_CONDUCT = [
  ['Keine Werbung, kein Spam.', 'Keine fremden Einladungen, Shop-Links oder Kettennachrichten. Ungefragte DMs an Mitglieder sind meist Betrug, auch wenn sie nach Team aussehen.'],
  ['Ein Ticket pro Anliegen, ohne Pings.', 'Das Team wird im Ticket automatisch erwähnt. Pings und doppelte Tickets beschleunigen nichts.'],
  ['Keine Diskussion fremder Anbieter.', 'Keine Links, Vergleiche oder Angebote. Support gibt es hier nur für Nexus.'],
  ['Verstöße per Ticket melden.', `Link zur Nachricht oder Screenshot in ein Ticket in ${ch('tickets')}, nicht im Kanal austragen.`],
];

// Rule text sits in the field name (plain text, no mentions or emojis there); the reason in the value.
function regeln() {
  let n = 0;
  const field = ([rule, why]) => ({ name: `${++n} · ${rule}`, value: `${e('nx_dot')} ${why}` });
  return pack([
    {
      color: COLOR.graphite,
      title: 'Lizenz und Launcher',
      description: 'Kurz und verbindlich. Wer dagegen verstößt, kann verwarnt oder vom Server ausgeschlossen werden. Ohne Mitgliedschaft startet der Launcher nicht.',
      fields: RULES_LICENCE.map(field),
    },
    { color: COLOR.graphite, title: 'Miteinander', fields: RULES_CONDUCT.map(field) },
  ], { area: 'Regeln', files: ['headers/regeln.png'] });
}

function faq() {
  const q = (name, cause, todo) => ({ name, value: `${cause}\n${e('nx_arrow')} ${todo}` });
  return pack([
    {
      color: COLOR.graphite,
      title: 'Kauf und Lizenz',
      description: `Die häufigsten Fragen, kurz beantwortet. Fehlercodes stehen gesammelt in ${ch('fehlercodes')}.`,
      fields: [
        q('Wie kaufe ich eine Lizenz?',
          `Öffne in ${ch('tickets')} ein Ticket und wähle **Lizenz kaufen**. Das Team klärt dort die Bezahlung und schickt dir den Schlüssel ins Ticket.`,
          `Laufzeiten und Preise stehen in ${ch('tickets')}.`),
        q('Welche Laufzeiten gibt es?',
          '1 Tag, 3 Tage, 1 Woche, 1 Monat (30 Tage) und Lifetime. Die Laufzeit beginnt beim Einlösen, nicht beim Kauf.',
          'Ein weiterer Schlüssel verlängert eine laufende Lizenz.'),
        q('Wie löse ich meinen Schlüssel ein?',
          'Im Launcher unter **Lizenz einlösen**, Format `XXXX-XXXX-XXXX`. Die Lizenz wird an dein Discord-Konto und dein Gerät gebunden.',
          'Ein Schlüssel gilt genau einmal. Teile ihn nicht.'),
        q('Mein Schlüssel wird abgelehnt.',
          '`E_LICENCE_INVALID`: ungültig oder schon eingelöst. `E_LICENCE_EXPIRED`: Laufzeit vorbei. `E_LICENCE_REVOKED`: Lizenz gesperrt.',
          `${rec('E_LICENCE_INVALID')} Bei abgelaufener Lizenz: ${rec('E_LICENCE_EXPIRED')}`),
        q('Lizenz an anderes Gerät gebunden.',
          'Die Lizenz gilt auf dem Gerät, auf dem du sie eingelöst hast. Nur ein SHA-256-Hash der Hardware-ID verlässt dein Gerät (`E_HWID_MISMATCH`).',
          `Gerätewechsel per Ticket in ${ch('tickets')}, höchstens 2 in 30 Tagen.`),
      ],
    },
    {
      color: COLOR.graphite,
      title: 'Anmeldung',
      fields: [
        q('„Kein Mitglied des Discord-Servers"',
          'Der Launcher prüft beim Start deine Mitgliedschaft, danach alle 5 Sekunden für höchstens 5 Minuten (`E_GUILD_MISSING`, `E_GUILD_TIMEOUT`).',
          'Server beitreten und den Launcher offen lassen. Nach 5 Minuten neu starten.'),
        q('Die Anmeldung bricht ab.',
          'Die Anmeldung im Browser muss in 120 Sekunden fertig sein (`E_AUTH_TIMEOUT`). `E_AUTH_STATE` heißt, die Antwort gehörte nicht zu deinem Versuch.',
          rec('E_AUTH_STATE')),
        q('Ich werde abgemeldet.',
          'Eine Sitzung gilt 15 Minuten ab der letzten Verlängerung (`E_TOKEN_EXPIRED`).',
          rec('E_TOKEN_EXPIRED')),
      ],
    },
    {
      color: COLOR.graphite,
      title: 'Hardware und Dateien',
      fields: [
        q('Welche DMA-Karte brauche ich?',
          'Jede Karte, die die Vorprüfung des Launchers besteht: FTDI-Treiber, LeechCore, FPGA und die erwartete Firmware.',
          `Vor dem Kauf im Ticket nachfragen, mit Modell der Karte.`),
        q('Die Vorprüfung schlägt fehl.',
          '`E_DMA_NOT_FOUND`: Karte nicht gefunden. `E_FPGA_INIT`: FPGA startet nicht. Die Vorprüfung nennt den ersten Schritt, der scheitert.',
          rec('E_FPGA_INIT')),
        q('Firmware-Version stimmt nicht überein.',
          '`E_FW_MISMATCH`: Die Firmware passt nicht zur erwarteten Version. `E_FW_FLASH`: Aktualisieren fehlgeschlagen.',
          rec('E_FW_MISMATCH')),
        q('Download oder Start bricht mit Prüffehler ab.',
          '`E_CHECKSUM`: Download beschädigt. `E_INTEGRITY`: Dateien des Launchers wurden verändert.',
          `${rec('E_CHECKSUM')} Bei \`E_INTEGRITY\`: ${rec('E_INTEGRITY')}`),
      ],
    },
    {
      color: COLOR.graphite,
      title: 'Support',
      fields: [
        q('Wie erreiche ich das Team?',
          'Nur per Ticket: Dort sieht das Team Fehlercode, Log und Verlauf zusammen.',
          `Ticket in ${ch('tickets')} öffnen, **Support** wählen, Code und Log anhängen.`),
      ],
    },
  ], { area: 'FAQ', files: ['headers/faq.png'] });
}

export const ERROR_GROUPS = [
  ['Anmeldung', /^E_(AUTH_|TOKEN_|GUILD_)/],
  ['Lizenz und Gerät', /^E_(LICENCE_|HWID_|BANNED)/],
  ['Hardware', /^E_(DMA_|FPGA_|FW_)/],
  ['Download und Dateien', /^E_(CHECKSUM|INTEGRITY)/],
  ['Allgemein', /./],
];
export const HIDDEN_CODES = new Set(['E_NOT_IMPLEMENTED']);

// Generated from loader/api/contract.json, like the current #fehlercodes post.
function fehlercodes(contract = CONTRACT) {
  const codes = Object.entries(contract.error_codes).filter(([code]) => !HIDDEN_CODES.has(code));
  const taken = new Set();
  const groups = [];
  for (const [title, re] of ERROR_GROUPS) {
    const list = codes.filter(([code]) => re.test(code) && !taken.has(code));
    list.forEach(([code]) => taken.add(code));
    if (list.length) {
      groups.push({
        color: COLOR.graphite,
        title,
        description: list.map(([code, x]) => `\`${code}\`  ${x.message}\n${e('nx_arrow')} ${x.recommendation}`).join('\n\n'),
      });
    }
  }
  return pack([
    {
      color: COLOR.graphite,
      description: lines(
        `${e('nx_fail')} Jeder Fehler im Launcher hat einen Code. Such ihn hier, darunter steht der nächste Schritt.`,
        `${e('nx_ticket')} Hilft das nicht: Ticket in ${ch('tickets')}, mit Code und Log.`,
      ),
    },
    ...groups,
  ], { area: 'Fehlercodes', files: ['headers/fehlercodes.png'] });
}

function tickets() {
  return pack([{
    color: COLOR.accent,
    title: 'Lizenz kaufen oder Hilfe bekommen',
    description: 'Drück auf **Ticket öffnen** und wähle, worum es geht. Es entsteht ein privater Thread, den nur du und das Team sehen. Pro Art ist ein Ticket gleichzeitig offen.',
    fields: [
      ...TIERS.map((t) => ({ name: t.label, value: `${e(t.emoji)} ${t.span}\n${e('nx_euro')} **${PRICES[t.key]}**`, inline: true })),
      { name: 'Verlängern', value: `${e('nx_licence')} weiterer Schlüssel\n${e('nx_star')} Restzeit bleibt`, inline: true },
      { name: 'So läuft der Kauf', value: lines(
        `${e('nx_one')} Ticket öffnen, **Lizenz kaufen** wählen, Laufzeit nennen`,
        `${e('nx_two')} Bezahlung mit dem Team im Ticket klären`,
        `${e('nx_three')} Dein Schlüssel kommt ins Ticket`,
        `${e('nx_four')} Im Launcher einlösen, erst dann startet die Laufzeit`,
      ) },
      { name: 'Support', value: `${e('nx_support')} Wähle **Support**, nenne den Fehlercode und häng dein Log an. Die Codes stehen in ${ch('fehlercodes')}.` },
    ],
  }], {
    area: 'Tickets',
    files: ['headers/tickets.png'],
    components: [row(button('Ticket öffnen', 'ticket:open', STYLE.main, 'nx_ticket'))],
  });
}

function download({ version = v('version'), released = v('released'), size = v('size'), sha256 = v('sha256'), url = v('download_url'), prices = PRICES } = {}) {
  const price = (k) => prices[k] ?? v(`price_${k}`);
  return pack([
    {
      color: COLOR.graphite,
      title: `Nexus Launcher ${version}`,
      description: 'Lade den Launcher nur hier. Er prüft beim Start seine Dateien (`E_INTEGRITY`) und jeden Download (`E_CHECKSUM`).',
      fields: [
        { name: 'Version', value: version, inline: true },
        { name: 'Veröffentlicht', value: `<t:${released}:D>`, inline: true },
        { name: 'Größe', value: size, inline: true },
        { name: 'SHA-256', value: `\`${sha256}\`` },
        { name: 'Voraussetzungen', value: lines(
          `${e('nx_device')} Windows 10 oder 11, 64 Bit`,
          `${e('nx_dma')} DMA-Karte, die die Vorprüfung besteht (${ch('faq')})`,
          `${e('nx_key')} Lizenzschlüssel aus ${ch('tickets')}`,
        ) },
      ],
    },
    {
      color: COLOR.accent,
      title: 'Lizenzen und Preise',
      description: `Die Laufzeit startet beim Einlösen. Kauf per Ticket in ${ch('tickets')}.`,
      fields: [
        ...TIERS.map((t) => ({ name: t.label, value: `${e('nx_euro')} **${price(t.key)}**`, inline: true })),
        { name: 'Verlängern', value: `${e('nx_licence')} weiterer Schlüssel`, inline: true },
      ],
    },
  ], {
    area: 'Download',
    files: ['headers/download.png'],
    components: [row(
      linkButton('Herunterladen', url, 'nx_download'),
      linkButton('Lizenz kaufen', '{{url:#tickets}}', 'nx_cart'),
    )],
  });
}

// #download before the first release: no version, size or checksum yet, so no download button.
// Same footer area as download(), so the release later edits this post in place.
function downloadSoon({ prices = PRICES } = {}) {
  return pack([
    {
      color: COLOR.graphite,
      title: 'Nexus Launcher · bald verfügbar',
      description: lines(
        'Der Launcher erscheint hier, mit Version, Prüfsumme und Download-Knopf. Lade ihn später nur aus diesem Kanal.',
        '',
        `${e('nx_bell')} Wähle im Onboarding **Benachrichtige mich**, dann erfährst du es zuerst.`,
      ),
      fields: [
        { name: 'Voraussetzungen', value: lines(
          `${e('nx_device')} Windows 10 oder 11, 64 Bit`,
          `${e('nx_dma')} DMA-Karte, die die Vorprüfung besteht (${ch('faq')})`,
          `${e('nx_key')} Lizenzschlüssel aus ${ch('tickets')}`,
        ) },
      ],
    },
    {
      color: COLOR.accent,
      title: 'Lizenzen und Preise',
      description: `Die Laufzeit startet beim Einlösen. Kauf per Ticket in ${ch('tickets')}.`,
      fields: [
        ...TIERS.map((t) => ({ name: t.label, value: `${e('nx_euro')} **${prices[t.key]}**`, inline: true })),
        { name: 'Verlängern', value: `${e('nx_licence')} weiterer Schlüssel`, inline: true },
      ],
    },
  ], {
    area: 'Download',
    files: ['headers/download.png'],
    components: [row(linkButton('Lizenz kaufen', '{{url:#tickets}}', 'nx_cart'))],
  });
}

// --- status: one pinned board (edited in place) and an incident template -----------

export const STATE = {
  ok:     { emoji: 'nx_ok',   label: 'läuft',        color: COLOR.white },
  warn:   { emoji: 'nx_warn', label: 'gestört',      color: COLOR.amber },
  down:   { emoji: 'nx_fail', label: 'ausgefallen',  color: COLOR.accent },
  maint:  { emoji: 'nx_fix',  label: 'Wartung',      color: COLOR.muted },
  patch:  { emoji: 'nx_patch', label: 'Spiel-Update wird geprüft', color: COLOR.amber },
};
const RANK = ['ok', 'maint', 'patch', 'warn', 'down'];

export const STATUS_COMPONENTS = [
  ['login', 'Anmeldung'],
  ['licence', 'Lizenzserver'],
  ['download', 'Download'],
  ['game', 'Spiel-Version'],
];

function statusBoard({ states = {}, checked = v('checked'), note = null, version = v('version'), maintenance = 'keine geplant' } = {}) {
  const st = (k) => (k === 'game' && (states[k] ?? 'ok') === 'ok' ? { ...STATE.ok, label: 'freigegeben' } : STATE[states[k] ?? 'ok']);
  const worst = STATUS_COMPONENTS.map(([k]) => states[k] ?? 'ok').sort((a, b) => RANK.indexOf(b) - RANK.indexOf(a))[0];
  const title = worst === 'ok' ? 'Alle Dienste laufen' : worst === 'maint' ? 'Wartung' : 'Eingeschränkt';
  return pack([{
    color: STATE[worst].color,
    title,
    description: lines(note, `Stand: <t:${checked}:R>. Störungen und Spiel-Updates melden wir hier und in ${ch('ankuendigungen')}.`),
    fields: [
      ...STATUS_COMPONENTS.map(([k, name]) => ({ name, value: `${e(st(k).emoji)} ${st(k).label}`, inline: true })),
      { name: 'Launcher', value: `${e('nx_loader')} ${version}`, inline: true },
      { name: 'Wartung', value: `${e('nx_fix')} ${maintenance}`, inline: true },
    ],
  }], { area: 'Status', files: ['headers/status.png'] });
}

function incident({ state = 'warn', component = 'Anmeldung', since = v('since'), next = v('next_update'), text, todo } = {}) {
  const s = STATE[state];
  return pack([{
    color: s.color,
    author: author('Nexus Status'),
    title: `${s.label[0].toUpperCase()}${s.label.slice(1)}: ${component}`,
    description: text,
    fields: [
      { name: 'Seit', value: `<t:${since}:t>`, inline: true },
      { name: 'Nächstes Update', value: `<t:${next}:R>`, inline: true },
      { name: 'Was du tun kannst', value: `${e('nx_arrow')} ${todo}` },
    ],
    timestamp: v('now_iso'),
  }], { area: 'Status', content: '{{@Benachrichtigungen}}' });
}

// --- recurring templates ------------------------------------------------------------

function changelog({ version = v('version'), date = v('released'), summary, added = [], changed = [], fixed = [] } = {}) {
  const section = (emoji, title, items) => (items.length ? `${e(emoji)} **${title}**\n${items.map((x) => `${e('nx_arrow')} ${x}`).join('\n')}` : null);
  return pack([{
    color: COLOR.graphite,
    author: author(),
    title: `Version ${version}`,
    description: [
      `${summary}\nVeröffentlicht <t:${date}:D>.`,
      section('nx_new', 'Neu', added),
      section('nx_changelog', 'Geändert', changed),
      section('nx_fix', 'Behoben', fixed),
    ].filter(Boolean).join('\n\n'),
    timestamp: v('now_iso'),
  }], {
    area: 'Changelog',
    content: '{{@Benachrichtigungen}}',
    components: [row(linkButton('Zum Download', '{{url:#download}}', 'nx_download'))],
  });
}

function ankuendigung({ title, text, fields = [], button: btn = null } = {}) {
  return pack([{
    color: COLOR.accent,
    author: author(),
    title,
    description: text,
    fields,
    thumbnail: { url: BRAND.thumb },
    timestamp: v('now_iso'),
  }], {
    area: 'Ankündigung',
    content: '{{@Benachrichtigungen}}',
    ...(btn && { components: [row(btn)] }),
  });
}

// --- Worker replies and ticket threads --------------------------------------------------

function ticketKind() {
  return pack([{
    color: COLOR.graphite,
    title: 'Worum geht es?',
    description: 'Wähle die Art. Pro Art ist ein Ticket gleichzeitig offen; ein bestehendes Ticket öffnen wir dir statt eines neuen.',
  }], {
    area: 'Tickets',
    components: [row(
      button('Lizenz kaufen', 'ticket:kind:lizenz', STYLE.main, 'nx_cart'),
      button('Support', 'ticket:kind:support', STYLE.secondary, 'nx_support'),
    )],
  });
}

const closeRow = () => [row(button('Ticket schließen', 'ticket:close', STYLE.secondary, 'nx_lock'))];

function ticketLizenz() {
  return pack([{
    color: COLOR.accent,
    title: 'Lizenz-Ticket',
    description: `Hallo ${v('user')}, danke für dein Interesse. Das Team meldet sich hier im Ticket.`,
    thumbnail: { url: BRAND.thumb },
    fields: [
      { name: 'Bitte nennen', value: `${e('nx_clock')} Gewünschte Laufzeit: 1 Tag, 3 Tage, 1 Woche, 1 Monat oder Lifetime` },
      { name: 'Danach', value: lines(
        `${e('nx_arrow')} Das Team klärt mit dir die Bezahlung.`,
        `${e('nx_key')} Dein Schlüssel kommt hier ins Ticket. Einlösen im Launcher unter **Lizenz einlösen**.`,
      ) },
    ],
  }], { area: 'Lizenz-Ticket', content: '{{@Team}} {{@Admin}}', components: closeRow() });
}

function ticketSupport() {
  return pack([{
    color: COLOR.graphite,
    title: 'Support-Ticket',
    description: `Hallo ${v('user')}, beschreib kurz, was passiert. Damit es schnell geht, häng bitte an:`,
    fields: [
      { name: 'Für die Diagnose', value: lines(
        `${e('nx_fail')} Fehlercode aus dem Launcher, z. B. \`E_FPGA_INIT\``,
        `${e('nx_log')} Log-Datei des Launchers. Tokens und Hardware-ID sind darin geschwärzt.`,
        `${e('nx_device')} Was du zuletzt geändert hast: Gerät, Firmware, Windows-Update`,
      ) },
    ],
  }], { area: 'Support-Ticket', content: '{{@Team}}', components: closeRow() });
}

function ticketClosed() {
  return pack([{
    color: COLOR.muted,
    title: 'Ticket geschlossen',
    description: `Geschlossen von ${v('user')}. Der Thread ist archiviert. Neues Anliegen: ${ch('tickets')}.`,
  }], { area: 'Tickets' });
}

function ticketExists() {
  return pack([{
    color: COLOR.graphite,
    description: `${e('nx_info')} Du hast schon ein offenes Ticket dieser Art: ${v('thread')}`,
  }], { area: 'Tickets' });
}

function keyCreated({ tier = '1 Monat', keys = ['ABCD-2345-EFGH', 'JKLM-6789-NPQR', 'STUV-WXYZ-2345'], note = v('note') } = {}) {
  return pack([{
    color: COLOR.white,
    title: keys.length === 1 ? 'Schlüssel erstellt' : `${keys.length} Schlüssel erstellt`,
    description: lines(
      `${e('nx_ok')} Stufe **${tier}**. Nur jetzt im Klartext sichtbar, gespeichert ist nur ein Hash.`,
      '```',
      ...keys,
      '```',
    ),
    fields: [{ name: 'Notiz', value: note }],
  }], { area: 'Lizenzverwaltung' });
}

function licenceInfo() {
  return pack([{
    color: COLOR.graphite,
    title: 'Lizenz',
    description: `${e('nx_licence')} Konto ${v('user')}`,
    fields: [
      { name: 'Stufe', value: '1 Monat', inline: true },
      { name: 'Läuft ab', value: `<t:${v('expires')}:R>`, inline: true },
      { name: 'Status', value: `${e('nx_ok')} aktiv`, inline: true },
      { name: 'Gerät', value: `${e('nx_device')} gebunden`, inline: true },
      { name: 'Gerätewechsel', value: '1 von 2 in 30 Tagen', inline: true },
      { name: 'Eingelöst', value: `<t:${v('redeemed')}:D>`, inline: true },
    ],
  }], { area: 'Lizenzverwaltung' });
}

function noPermission() {
  return pack([{
    color: COLOR.accent,
    description: `${e('nx_fail')} Keine Berechtigung. Dieser Befehl ist der Admin-Rolle vorbehalten.`,
  }], { area: 'Lizenzverwaltung' });
}

function hwidQuota() {
  return pack([{
    color: COLOR.amber,
    title: 'Gerätewechsel nicht möglich',
    description: lines(
      `${e('nx_warn')} \`E_HWID_QUOTA\`: ${msg('E_HWID_QUOTA')} Dieses Konto hatte schon 2 Wechsel in 30 Tagen.`,
      `${e('nx_arrow')} Mit \`erzwingen:ja\` setzt du trotzdem zurück; das wird als erzwungen gezählt.`,
    ),
  }], { area: 'Lizenzverwaltung' });
}

// --- all posts ----------------------------------------------------------------------------

// Example data for the templates, so the preview and the limit tests see realistic sizes.
const EXAMPLE = {
  download: {
    version: '1.1.0', released: '1796774400', size: '84,2 MB',
    sha256: '3f9a1c0e7b2d4f6a8c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a6c8e0b1d3f5a',
    url: 'https://example.invalid/nexus-launcher-1.1.0.exe',
  },
  changelog: {
    version: '1.1.0', date: '1796774400',
    summary: 'Lizenzen laufen jetzt über echte Schlüssel und Tickets.',
    added: ['Lizenz direkt aus dem Launcher anfragen: öffnet ein Ticket in Discord', 'Restlaufzeit auf dem Startbildschirm, Lifetime als „unbegrenzt"'],
    changed: ['Wer eine laufende Lizenz hat, überspringt den Schlüssel-Bildschirm'],
    fixed: ['Abgelaufene Lizenz wird klar gemeldet statt als ungültiger Schlüssel'],
  },
  incident: {
    state: 'warn', component: 'Anmeldung',
    text: 'Anmeldungen über Discord schlagen teilweise fehl (`E_AUTH_CODE`). Bereits angemeldete Nutzer sind nicht betroffen. Wir sind dran.',
    todo: 'Launcher offen lassen und in 10 Minuten erneut anmelden.',
  },
  ankuendigung: {
    title: 'Lizenzen jetzt per Ticket',
    text: 'Ab sofort kaufst du Lizenzen direkt hier auf dem Server. Ein Klick in #tickets öffnet ein privates Ticket, das Team schickt dir den Schlüssel dorthin.'
      .replace('#tickets', ch('tickets')),
    fields: [
      { name: 'Laufzeiten', value: TIERS.map((t) => t.label).join(' · ') },
      { name: 'Aus dem Launcher', value: `${e('nx_loader')} Ohne Schlüssel führt dich der Launcher mit einem Klick zu deinem Ticket.` },
    ],
    button: linkButton('Zu den Tickets', '{{url:#tickets}}', 'nx_ticket'),
  },
};

export const POSTS = [
  { key: 'willkommen', channel: 'willkommen', kind: 'pinned', purpose: 'Erster Kanal: was Nexus ist und die vier Schritte bis zum Start.', messages: willkommen() },
  { key: 'regeln', channel: 'regeln', kind: 'pinned', purpose: 'Verbindliche Regeln, je mit Grund und Fehlercode.', messages: regeln() },
  { key: 'tickets', channel: 'tickets', kind: 'pinned', purpose: 'Verkauf und Support: Laufzeiten, Ablauf, Knopf „Ticket öffnen" (ticket:open).', messages: tickets() },
  { key: 'download', channel: 'download', kind: 'pinned', purpose: 'Aktuelle Version mit Prüfsumme und die Preise (Preise nur hier).', messages: download({ ...EXAMPLE.download }) },
  { key: 'faq', channel: 'faq', kind: 'pinned', purpose: 'Häufige Fragen nach Thema, Ursache und nächster Schritt.', messages: faq() },
  { key: 'fehlercodes', channel: 'fehlercodes', kind: 'pinned', purpose: 'Alle Codes aus loader/api/contract.json mit Empfehlung, gruppiert.', messages: fehlercodes() },
  { key: 'status', channel: 'status', kind: 'pinned', purpose: 'Statustafel, wird bei jeder Änderung bearbeitet statt neu gepostet.', messages: statusBoard({ checked: '1796817480', version: '1.1.0' }) },
  { key: 'status-stoerung', channel: 'status', kind: 'template', purpose: 'Störungsmeldung, eine pro Vorfall, mit Ping an Benachrichtigungen.', messages: incident({ ...EXAMPLE.incident, since: '1796814000', next: '1796819400' }) },
  { key: 'changelog', channel: 'changelog', kind: 'template', purpose: 'Release-Notiz je Version: Neu, Geändert, Behoben.', messages: changelog(EXAMPLE.changelog) },
  { key: 'ankuendigung', channel: 'ankuendigungen', kind: 'template', purpose: 'Ankündigung mit Ping an Benachrichtigungen.', messages: ankuendigung(EXAMPLE.ankuendigung) },
  { key: 'ticket-art', channel: 'tickets', kind: 'reply', purpose: 'Ephemere Antwort auf ticket:open: Lizenz kaufen oder Support.', messages: ticketKind() },
  { key: 'ticket-lizenz', channel: 'tickets', kind: 'reply', purpose: 'Erste Nachricht im Lizenz-Thread, erwähnt Team und Admin.', messages: ticketLizenz() },
  { key: 'ticket-support', channel: 'tickets', kind: 'reply', purpose: 'Erste Nachricht im Support-Thread, erwähnt Team.', messages: ticketSupport() },
  { key: 'ticket-offen', channel: 'tickets', kind: 'reply', purpose: 'Ephemer: Es gibt schon ein offenes Ticket dieser Art.', messages: ticketExists() },
  { key: 'ticket-geschlossen', channel: 'tickets', kind: 'reply', purpose: 'Letzte Nachricht im Thread nach ticket:close.', messages: ticketClosed() },
  { key: 'key-erstellt', channel: 'team', kind: 'reply', purpose: 'Ephemer: Antwort auf /key erstellen.', messages: keyCreated() },
  { key: 'lizenz-info', channel: 'team', kind: 'reply', purpose: 'Ephemer: Antwort auf /lizenz info.', messages: licenceInfo() },
  { key: 'geraet-kontingent', channel: 'team', kind: 'reply', purpose: 'Ephemer: /lizenz geraet-zuruecksetzen über der Grenze.', messages: hwidQuota() },
  { key: 'keine-berechtigung', channel: 'team', kind: 'reply', purpose: 'Ephemer: Befehl ohne Admin-Rolle.', messages: noPermission() },
];

// Template builders, for the setup script and the Worker.
export const TEMPLATES = { download, downloadSoon, statusBoard, incident, changelog, ankuendigung, fehlercodes, keyCreated };

// --- placeholder resolution ------------------------------------------------------------

// ctx: { emoji(name), channel(key), role(name), channelUrl(key), asset(path), var(name) } -> string
export function resolveText(text, ctx) {
  return text.replace(PLACEHOLDER, (_, __, em, chan, role, url, asset, variable) =>
    em ? ctx.emoji(em) : chan ? ctx.channel(chan) : role ? ctx.role(role) : url ? ctx.channelUrl(url)
      : asset ? ctx.asset(asset) : ctx.var(variable));
}

export function resolvePost(value, ctx) {
  if (typeof value === 'string') return resolveText(value, ctx);
  if (Array.isArray(value)) return value.map((x) => resolvePost(x, ctx));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, resolvePost(x, ctx)]));
  return value;
}

// Every placeholder used anywhere in a value, grouped by kind.
export function placeholders(value) {
  const out = { emoji: new Set(), channel: new Set(), role: new Set(), url: new Set(), asset: new Set(), var: new Set() };
  const walk = (x) => {
    if (typeof x === 'string') {
      for (const m of x.matchAll(PLACEHOLDER)) {
        if (m[2]) out.emoji.add(m[2]); else if (m[3]) out.channel.add(m[3]); else if (m[4]) out.role.add(m[4]);
        else if (m[5]) out.url.add(m[5]); else if (m[6]) out.asset.add(m[6]); else out.var.add(m[7]);
      }
    } else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  walk(value);
  return out;
}
