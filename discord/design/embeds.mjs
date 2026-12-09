// Proposed bot posts for the Nexus Discord (redesign 2026-12), as Discord message objects.
// Data only: nothing here talks to Discord. The setup script (discord/setup) or the Worker
// resolves the placeholders below and sends the messages. Everything members see is English.
//
// Placeholders (resolved by resolvePost with a ctx, see the test and the preview):
//   {{e:nx_name}}      server emoji -> <:nx_name:id>
//   {{#key}}           channel mention -> <#id>       (key from structure.mjs)
//   {{@Role}}          role mention -> <@&id>         (role name from structure.mjs ROLES; only in
//                      `content`: mentions in embeds never ping)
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
import { ERRORS_EN } from './errors.en.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// The launcher's error codes. Their German texts stay with the launcher; Discord shows ERRORS_EN.
export const CONTRACT = JSON.parse(readFileSync(join(HERE, '..', '..', 'loader', 'api', 'contract.json'), 'utf8'));
export { ERRORS_EN };

// --- visual system -----------------------------------------------------------------

export const COLOR = {
  accent: 0xE8202F,   // brand red: getting started, buying, announcements, outages, error replies
  graphite: 0x4E5058, // reference: rules, FAQ, error codes, download, changelog, support
  white: 0xF2F2F4,    // success and "all systems running"
  amber: 0xE5B800,    // degraded, warning (as in the launcher)
  muted: 0x8A8A93,    // maintenance, closed, done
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
const errorText = (code, texts = ERRORS_EN) => texts[code] ?? (() => { throw new Error(`errors.en.mjs: no English text for ${code}`); })();
const rec = (code) => errorText(code).recommendation;
const msg = (code) => errorText(code).message;

const linkButton = (label, url, emoji) => ({ type: 2, style: 5, label, url, ...(emoji && { emoji: { name: emoji } }) });
const button = (label, custom_id, style, emoji) => ({ type: 2, style, label, custom_id, ...(emoji && { emoji: { name: emoji } }) });
const row = (...components) => ({ type: 1, components });
// Discord button styles: 1 primary (blurple, unused: off-brand), 2 secondary, 4 danger (red, used for
// the one main action of a post), 5 link.
const STYLE = { main: 4, secondary: 2 };

export const TIERS = [
  { key: '1d', label: '1 Day', span: '24 hours', emoji: 'nx_clock' },
  { key: '3d', label: '3 Days', span: '72 hours', emoji: 'nx_clock' },
  { key: '1w', label: '1 Week', span: '7 days', emoji: 'nx_clock' },
  { key: '1m', label: '1 Month', span: '30 days', emoji: 'nx_clock' },
  { key: 'lifetime', label: 'Lifetime', span: 'unlimited', emoji: 'nx_lifetime' },
];

// Prices set by the owner on 2026-12-09.
export const PRICES = { '1d': '€3', '3d': '€6', '1w': '€10', '1m': '€18', lifetime: '€60' };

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
    title: 'Welcome to Nexus',
    description: 'Nexus is the launcher for your DMA card. License, download and support all live here, in one place.',
    fields: [
      { name: 'Ready in four steps', value: lines(
        `${e('nx_one')} **Read the rules** · accept them in ${ch('regeln')} to unlock the server`,
        `${e('nx_two')} **Get the launcher** · ${ch('download')}`,
        `${e('nx_three')} **Buy a license** · open a ticket in ${ch('tickets')}`,
        `${e('nx_four')} **Redeem it** · sign in with Discord in the launcher, then **Redeem license**`,
      ) },
      { name: 'Good to know', value: lines(
        `${e('nx_info')} The launcher only starts while you are a member of this server.`,
        `${e('nx_warn')} The team never DMs you first. Messages like that are scams.`,
      ) },
      { name: 'Help', value: `${e('nx_support')} Check ${ch('faq')} and ${ch('fehlercodes')} first. Still stuck? Open a ticket in ${ch('tickets')}.` },
    ],
  }], {
    area: 'Welcome',
    files: ['headers/willkommen.png'],
    components: [row(
      linkButton('Rules', '{{url:#regeln}}', 'nx_rules'),
      linkButton('Download', '{{url:#download}}', 'nx_download'),
      linkButton('Buy license', '{{url:#tickets}}', 'nx_cart'),
    )],
  });
}

const RULES_LICENCE = [
  ['Membership is required.', 'The launcher checks on every start that you are on this server. Without membership it does not start (`E_GUILD_MISSING`).'],
  ['One license, one device.', 'Your license is bound to your Discord account and your hardware ID (`E_HWID_MISMATCH`). Device changes only by ticket, at most 2 in 30 days (`E_HWID_QUOTA`).'],
  ['Never share or post your key.', 'A key works once. Whoever redeems it first binds it to their device; after that it is invalid for you (`E_LICENCE_INVALID`).'],
  ['Use the official launcher only.', `Download it only from ${ch('download')}. The launcher detects modified files on start (\`E_INTEGRITY\`) and broken downloads by their checksum (\`E_CHECKSUM\`).`],
  ['Purchases and support go through tickets.', `In ${ch('tickets')} the team sees error code, log and history together. Tokens and hardware ID are redacted in the log.`],
  ['Banned accounts are sorted out in a ticket.', `\`E_BANNED\`: ${msg('E_BANNED')} ${rec('E_BANNED')}`],
];
const RULES_CONDUCT = [
  ['No ads, no spam.', 'No invites to other servers, shop links or chain messages. Unsolicited DMs to members are almost always scams, even when they look like the team.'],
  ['One ticket per issue, no pings.', 'The team is mentioned in your ticket automatically. Pings and duplicate tickets do not speed anything up.'],
  ['No talk about other providers.', 'No links, comparisons or offers. Support here covers Nexus only.'],
  ['Report violations by ticket.', `Put a message link or screenshot in a ticket in ${ch('tickets')} instead of arguing it out in the channel.`],
];

// Rule text sits in the field name (plain text, no mentions or emojis there); the reason in the value.
// The red button starts the verification (worker: verify:start -> captcha page -> Member role).
function regeln() {
  let n = 0;
  const field = ([rule, why]) => ({ name: `${++n} · ${rule}`, value: `${e('nx_dot')} ${why}` });
  return pack([
    {
      color: COLOR.graphite,
      title: 'License and launcher',
      description: 'Short and binding. Breaking them can get you warned or removed from the server. Without membership the launcher does not start.',
      fields: RULES_LICENCE.map(field),
    },
    { color: COLOR.graphite, title: 'Community', fields: RULES_CONDUCT.map(field) },
    {
      color: COLOR.accent,
      title: 'Unlock the server',
      description: lines(
        `${e('nx_shield')} Press **Accept rules & verify** below. You get a private link to a short captcha.`,
        `${e('nx_ok')} Pass it and every channel opens up: download, FAQ, tickets and the community.`,
      ),
    },
  ], {
    area: 'Rules',
    files: ['headers/regeln.png'],
    components: [row(button('Accept rules & verify', 'verify:start', STYLE.main, 'nx_shield'))],
  });
}

function faq() {
  const q = (name, cause, todo) => ({ name, value: `${cause}\n${e('nx_arrow')} ${todo}` });
  return pack([
    {
      color: COLOR.graphite,
      title: 'Buying and licenses',
      description: `The most common questions, answered briefly. Every error code is listed in ${ch('fehlercodes')}.`,
      fields: [
        q('How do I buy a license?',
          `Open a ticket in ${ch('tickets')} and pick **Buy license**. The team sorts out payment there and sends your key into the ticket.`,
          `Durations and prices are listed in ${ch('tickets')}.`),
        q('Which durations are there?',
          '1 day, 3 days, 1 week, 1 month (30 days) and lifetime. The clock starts when you redeem, not when you buy.',
          'Another key extends a running license.'),
        q('How do I redeem my key?',
          'In the launcher under **Redeem license**, format `XXXX-XXXX-XXXX`. The license is bound to your Discord account and your device.',
          'A key works exactly once. Do not share it.'),
        q('My key is rejected.',
          '`E_LICENCE_INVALID`: invalid or already redeemed. `E_LICENCE_EXPIRED`: the license ran out. `E_LICENCE_REVOKED`: the license was revoked.',
          `${rec('E_LICENCE_INVALID')} If it expired: ${rec('E_LICENCE_EXPIRED')}`),
        q('License bound to another device.',
          'The license works on the device you redeemed it on. Only a SHA-256 hash of the hardware ID leaves your device (`E_HWID_MISMATCH`).',
          `Device changes by ticket in ${ch('tickets')}, at most 2 in 30 days.`),
      ],
    },
    {
      color: COLOR.graphite,
      title: 'Sign-in',
      fields: [
        q('"Not a member of the Discord server"',
          'The launcher checks your membership on start, then every 5 seconds for up to 5 minutes (`E_GUILD_MISSING`, `E_GUILD_TIMEOUT`).',
          'Join the server and keep the launcher open. After 5 minutes, restart it.'),
        q('Sign-in stops halfway.',
          'The sign-in in your browser has to finish within 120 seconds (`E_AUTH_TIMEOUT`). `E_AUTH_STATE` means the reply did not belong to your attempt.',
          rec('E_AUTH_STATE')),
        q('I keep getting signed out.',
          'A session lasts 15 minutes from its last renewal (`E_TOKEN_EXPIRED`).',
          rec('E_TOKEN_EXPIRED')),
      ],
    },
    {
      color: COLOR.graphite,
      title: 'Hardware and files',
      fields: [
        q('Which DMA card do I need?',
          'Any card that passes the launcher\'s pre-check: FTDI driver, LeechCore, FPGA and the expected firmware.',
          'Ask in a ticket before you buy, with your card model.'),
        q('The pre-check fails.',
          '`E_DMA_NOT_FOUND`: card not found. `E_FPGA_INIT`: the FPGA does not start. The pre-check names the first step that fails.',
          rec('E_FPGA_INIT')),
        q('Firmware version does not match.',
          '`E_FW_MISMATCH`: the firmware is not the expected version. `E_FW_FLASH`: updating it failed.',
          rec('E_FW_MISMATCH')),
        q('Download or start fails a check.',
          '`E_CHECKSUM`: the download is broken. `E_INTEGRITY`: launcher files were modified.',
          `${rec('E_CHECKSUM')} For \`E_INTEGRITY\`: ${rec('E_INTEGRITY')}`),
      ],
    },
    {
      color: COLOR.graphite,
      title: 'Support',
      fields: [
        q('How do I reach the team?',
          'By ticket only: there the team sees error code, log and history together.',
          `Open a ticket in ${ch('tickets')}, pick **Support** and attach the code and your log.`),
      ],
    },
  ], { area: 'FAQ', files: ['headers/faq.png'] });
}

export const ERROR_GROUPS = [
  ['Sign-in', /^E_(AUTH_|TOKEN_|GUILD_)/],
  ['License and device', /^E_(LICENCE_|HWID_|BANNED)/],
  ['Hardware', /^E_(DMA_|FPGA_|FW_)/],
  ['Download and files', /^E_(CHECKSUM|INTEGRITY)/],
  ['General', /./],
];
export const HIDDEN_CODES = new Set(['E_NOT_IMPLEMENTED']);

// The codes come from loader/api/contract.json, the English texts from errors.en.mjs.
function fehlercodes(contract = CONTRACT, texts = ERRORS_EN) {
  const codes = Object.keys(contract.error_codes).filter((code) => !HIDDEN_CODES.has(code)).map((code) => [code, errorText(code, texts)]);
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
        `${e('nx_fail')} Every launcher error has a code. Find yours here; the next step is right below it.`,
        `${e('nx_ticket')} Still stuck? Open a ticket in ${ch('tickets')} with the code and your log.`,
      ),
    },
    ...groups,
  ], { area: 'Error codes', files: ['headers/fehlercodes.png'] });
}

function tickets() {
  return pack([{
    color: COLOR.accent,
    title: 'Buy a license or get help',
    description: 'Press **Open ticket** and pick what it is about. You get a private thread that only you and the team can see. One ticket per type can be open at a time.',
    fields: [
      ...TIERS.map((t) => ({ name: t.label, value: `${e(t.emoji)} ${t.span}\n${e('nx_euro')} **${PRICES[t.key]}**`, inline: true })),
      { name: 'Extend', value: `${e('nx_licence')} another key\n${e('nx_star')} remaining time is kept`, inline: true },
      { name: 'How buying works', value: lines(
        `${e('nx_one')} Open a ticket, pick **Buy license**, name the duration`,
        `${e('nx_two')} Sort out payment with the team in the ticket`,
        `${e('nx_three')} Your key arrives in the ticket`,
        `${e('nx_four')} Redeem it in the launcher; only then does the clock start`,
      ) },
      { name: 'Support', value: `${e('nx_support')} Pick **Support**, give the error code and attach your log. All codes are listed in ${ch('fehlercodes')}.` },
    ],
  }], {
    area: 'Tickets',
    files: ['headers/tickets.png'],
    components: [row(button('Open ticket', 'ticket:open', STYLE.main, 'nx_ticket'))],
  });
}

const REQUIREMENTS = () => lines(
  `${e('nx_device')} Windows 10 or 11, 64-bit`,
  `${e('nx_dma')} A DMA card that passes the pre-check (${ch('faq')})`,
  `${e('nx_key')} A license key from ${ch('tickets')}`,
);

function download({ version = v('version'), released = v('released'), size = v('size'), sha256 = v('sha256'), url = v('download_url'), prices = PRICES } = {}) {
  const price = (k) => prices[k] ?? v(`price_${k}`);
  return pack([
    {
      color: COLOR.graphite,
      title: `Nexus Launcher ${version}`,
      description: 'Only download the launcher here. On start it checks its own files (`E_INTEGRITY`) and every download (`E_CHECKSUM`).',
      fields: [
        { name: 'Version', value: version, inline: true },
        { name: 'Released', value: `<t:${released}:D>`, inline: true },
        { name: 'Size', value: size, inline: true },
        { name: 'SHA-256', value: `\`${sha256}\`` },
        { name: 'Requirements', value: REQUIREMENTS() },
      ],
    },
    {
      color: COLOR.accent,
      title: 'Licenses and prices',
      description: `The clock starts when you redeem. Buy by ticket in ${ch('tickets')}.`,
      fields: [
        ...TIERS.map((t) => ({ name: t.label, value: `${e('nx_euro')} **${price(t.key)}**`, inline: true })),
        { name: 'Extend', value: `${e('nx_licence')} another key`, inline: true },
      ],
    },
  ], {
    area: 'Download',
    files: ['headers/download.png'],
    components: [row(
      linkButton('Download', url, 'nx_download'),
      linkButton('Buy license', '{{url:#tickets}}', 'nx_cart'),
    )],
  });
}

// #download before the first release: no version, size or checksum yet, so no download button.
// Same footer area as download(), so the release later edits this post in place.
function downloadSoon({ prices = PRICES } = {}) {
  return pack([
    {
      color: COLOR.graphite,
      title: 'Nexus Launcher · coming soon',
      description: lines(
        'The launcher will appear here, with version, checksum and a download button. Only ever download it from this channel.',
        '',
        `${e('nx_bell')} Pick **Notify me** in onboarding and you will be the first to know.`,
      ),
      fields: [
        { name: 'Requirements', value: REQUIREMENTS() },
      ],
    },
    {
      color: COLOR.accent,
      title: 'Licenses and prices',
      description: `The clock starts when you redeem. Buy by ticket in ${ch('tickets')}.`,
      fields: [
        ...TIERS.map((t) => ({ name: t.label, value: `${e('nx_euro')} **${prices[t.key]}**`, inline: true })),
        { name: 'Extend', value: `${e('nx_licence')} another key`, inline: true },
      ],
    },
  ], {
    area: 'Download',
    files: ['headers/download.png'],
    components: [row(linkButton('Buy license', '{{url:#tickets}}', 'nx_cart'))],
  });
}

// --- status: one pinned board (edited in place) and an incident template -----------

export const STATE = {
  ok:     { emoji: 'nx_ok',   label: 'running',     color: COLOR.white },
  warn:   { emoji: 'nx_warn', label: 'degraded',    color: COLOR.amber },
  down:   { emoji: 'nx_fail', label: 'down',        color: COLOR.accent },
  maint:  { emoji: 'nx_fix',  label: 'maintenance', color: COLOR.muted },
  patch:  { emoji: 'nx_patch', label: 'checking game update', color: COLOR.amber },
};
const RANK = ['ok', 'maint', 'patch', 'warn', 'down'];

export const STATUS_COMPONENTS = [
  ['login', 'Sign-in'],
  ['licence', 'License server'],
  ['download', 'Download'],
  ['game', 'Game version'],
];

function statusBoard({ states = {}, checked = v('checked'), note = null, version = v('version'), maintenance = 'none planned' } = {}) {
  const st = (k) => (k === 'game' && (states[k] ?? 'ok') === 'ok' ? { ...STATE.ok, label: 'approved' } : STATE[states[k] ?? 'ok']);
  const worst = STATUS_COMPONENTS.map(([k]) => states[k] ?? 'ok').sort((a, b) => RANK.indexOf(b) - RANK.indexOf(a))[0];
  const title = worst === 'ok' ? 'All systems running' : worst === 'maint' ? 'Maintenance' : 'Limited service';
  return pack([{
    color: STATE[worst].color,
    title,
    description: lines(note, `Checked <t:${checked}:R>. We post outages and game updates here and in ${ch('ankuendigungen')}.`),
    fields: [
      ...STATUS_COMPONENTS.map(([k, name]) => ({ name, value: `${e(st(k).emoji)} ${st(k).label}`, inline: true })),
      { name: 'Launcher', value: `${e('nx_loader')} ${version}`, inline: true },
      { name: 'Maintenance', value: `${e('nx_fix')} ${maintenance}`, inline: true },
    ],
  }], { area: 'Status', files: ['headers/status.png'] });
}

function incident({ state = 'warn', component = 'Sign-in', since = v('since'), next = v('next_update'), text, todo } = {}) {
  const s = STATE[state];
  return pack([{
    color: s.color,
    author: author('Nexus Status'),
    title: `${s.label[0].toUpperCase()}${s.label.slice(1)}: ${component}`,
    description: text,
    fields: [
      { name: 'Since', value: `<t:${since}:t>`, inline: true },
      { name: 'Next update', value: `<t:${next}:R>`, inline: true },
      { name: 'What you can do', value: `${e('nx_arrow')} ${todo}` },
    ],
    timestamp: v('now_iso'),
  }], { area: 'Status', content: '{{@Notifications}}' });
}

// --- recurring templates ------------------------------------------------------------

function changelog({ version = v('version'), date = v('released'), summary, added = [], changed = [], fixed = [] } = {}) {
  const section = (emoji, title, items) => (items.length ? `${e(emoji)} **${title}**\n${items.map((x) => `${e('nx_arrow')} ${x}`).join('\n')}` : null);
  return pack([{
    color: COLOR.graphite,
    author: author(),
    title: `Version ${version}`,
    description: [
      `${summary}\nReleased <t:${date}:D>.`,
      section('nx_new', 'New', added),
      section('nx_changelog', 'Changed', changed),
      section('nx_fix', 'Fixed', fixed),
    ].filter(Boolean).join('\n\n'),
    timestamp: v('now_iso'),
  }], {
    area: 'Changelog',
    content: '{{@Notifications}}',
    components: [row(linkButton('Go to download', '{{url:#download}}', 'nx_download'))],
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
    area: 'Announcement',
    content: '{{@Notifications}}',
    ...(btn && { components: [row(btn)] }),
  });
}

// --- Worker replies and ticket threads --------------------------------------------------

function ticketKind() {
  return pack([{
    color: COLOR.graphite,
    title: 'What is it about?',
    description: 'Pick the type. One ticket per type can be open at a time; if you already have one, we open that one instead of a new one.',
  }], {
    area: 'Tickets',
    components: [row(
      button('Buy license', 'ticket:kind:lizenz', STYLE.main, 'nx_cart'),
      button('Support', 'ticket:kind:support', STYLE.secondary, 'nx_support'),
    )],
  });
}

const closeRow = () => [row(button('Close ticket', 'ticket:close', STYLE.secondary, 'nx_lock'))];

function ticketLizenz() {
  return pack([{
    color: COLOR.accent,
    title: 'License ticket',
    description: `Hi ${v('user')}, thanks for your interest. The team will reply here in this ticket.`,
    thumbnail: { url: BRAND.thumb },
    fields: [
      { name: 'Please tell us', value: `${e('nx_clock')} The duration you want: ${TIERS.map((t) => t.label.toLowerCase()).join(', ').replace(/, ([^,]+)$/, ' or $1')}` },
      { name: 'What happens next', value: lines(
        `${e('nx_arrow')} The team sorts out payment with you.`,
        `${e('nx_key')} Your key arrives here in the ticket. Redeem it in the launcher under **Redeem license**.`,
      ) },
    ],
  }], { area: 'License ticket', content: '{{@Team}} {{@Admin}}', components: closeRow() });
}

function ticketSupport() {
  return pack([{
    color: COLOR.graphite,
    title: 'Support ticket',
    description: `Hi ${v('user')}, tell us briefly what happens. To speed things up, please attach:`,
    fields: [
      { name: 'For the diagnosis', value: lines(
        `${e('nx_fail')} The error code from the launcher, e.g. \`E_FPGA_INIT\``,
        `${e('nx_log')} The launcher's log file. Tokens and hardware ID are redacted in it.`,
        `${e('nx_device')} What you changed last: device, firmware, Windows update`,
      ) },
    ],
  }], { area: 'Support ticket', content: '{{@Team}}', components: closeRow() });
}

function ticketClosed() {
  return pack([{
    color: COLOR.muted,
    title: 'Ticket closed',
    description: `Closed by ${v('user')}. The thread is archived. Something new? ${ch('tickets')}.`,
  }], { area: 'Tickets' });
}

function ticketExists() {
  return pack([{
    color: COLOR.graphite,
    description: `${e('nx_info')} You already have an open ticket of this type: ${v('thread')}`,
  }], { area: 'Tickets' });
}

function keyCreated({ tier = '1 Month', keys = ['ABCD-2345-EFGH', 'JKLM-6789-NPQR', 'STUV-WXYZ-2345'], note = v('note') } = {}) {
  return pack([{
    color: COLOR.white,
    title: keys.length === 1 ? 'Key created' : `${keys.length} keys created`,
    description: lines(
      `${e('nx_ok')} Tier **${tier}**. Shown in plain text only now; only a hash is stored.`,
      '```',
      ...keys,
      '```',
    ),
    fields: [{ name: 'Note', value: note }],
  }], { area: 'License admin' });
}

function licenceInfo() {
  return pack([{
    color: COLOR.graphite,
    title: 'License',
    description: `${e('nx_licence')} Account ${v('user')}`,
    fields: [
      { name: 'Tier', value: '1 Month', inline: true },
      { name: 'Expires', value: `<t:${v('expires')}:R>`, inline: true },
      { name: 'Status', value: `${e('nx_ok')} active`, inline: true },
      { name: 'Device', value: `${e('nx_device')} bound`, inline: true },
      { name: 'Device changes', value: '1 of 2 in 30 days', inline: true },
      { name: 'Redeemed', value: `<t:${v('redeemed')}:D>`, inline: true },
    ],
  }], { area: 'License admin' });
}

function noPermission() {
  return pack([{
    color: COLOR.accent,
    description: `${e('nx_fail')} No permission. This command is reserved for the Admin role.`,
  }], { area: 'License admin' });
}

function hwidQuota() {
  return pack([{
    color: COLOR.amber,
    title: 'Device change not possible',
    description: lines(
      `${e('nx_warn')} \`E_HWID_QUOTA\`: ${msg('E_HWID_QUOTA')} This account already had 2 changes in 30 days.`,
      `${e('nx_arrow')} With \`force: True\` you reset anyway; it is counted as forced.`,
    ),
  }], { area: 'License admin' });
}

// --- all posts ----------------------------------------------------------------------------

// Example data for the templates, so the preview and the limit tests see realistic sizes.
const EXAMPLE = {
  download: {
    version: '1.1.0', released: '1796774400', size: '84.2 MB',
    sha256: '3f9a1c0e7b2d4f6a8c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a6c8e0b1d3f5a',
    url: 'https://example.invalid/nexus-launcher-1.1.0.exe',
  },
  changelog: {
    version: '1.1.0', date: '1796774400',
    summary: 'Licenses now run on real keys and tickets.',
    added: ['Request a license straight from the launcher: it opens a ticket in Discord', 'Remaining time on the start screen, lifetime shown as "unlimited"'],
    changed: ['With a running license you skip the key screen'],
    fixed: ['An expired license is now reported as expired instead of as an invalid key'],
  },
  incident: {
    state: 'warn', component: 'Sign-in',
    text: 'Some Discord sign-ins fail (`E_AUTH_CODE`). Users who are already signed in are not affected. We are on it.',
    todo: 'Keep the launcher open and sign in again in 10 minutes.',
  },
  ankuendigung: {
    title: 'Licenses now by ticket',
    text: 'From now on you buy licenses right here on the server. One click in #tickets opens a private ticket, and the team sends your key there.'
      .replace('#tickets', ch('tickets')),
    fields: [
      { name: 'Durations', value: TIERS.map((t) => t.label).join(' · ') },
      { name: 'From the launcher', value: `${e('nx_loader')} Without a key, the launcher takes you to your ticket in one click.` },
    ],
    button: linkButton('Go to tickets', '{{url:#tickets}}', 'nx_ticket'),
  },
};

export const POSTS = [
  { key: 'willkommen', channel: 'willkommen', kind: 'pinned', purpose: 'First channel: what Nexus is and the four steps to get started.', messages: willkommen() },
  { key: 'regeln', channel: 'regeln', kind: 'pinned', purpose: 'Binding rules, each with its reason and error code; button "Accept rules & verify" (verify:start).', messages: regeln() },
  { key: 'tickets', channel: 'tickets', kind: 'pinned', purpose: 'Sales and support: durations, steps, button "Open ticket" (ticket:open).', messages: tickets() },
  { key: 'download', channel: 'download', kind: 'pinned', purpose: 'Current version with checksum, and the prices (prices only here).', messages: download({ ...EXAMPLE.download }) },
  { key: 'faq', channel: 'faq', kind: 'pinned', purpose: 'Common questions by topic, cause and next step.', messages: faq() },
  { key: 'fehlercodes', channel: 'fehlercodes', kind: 'pinned', purpose: 'Every code from loader/api/contract.json with its English text (errors.en.mjs), grouped.', messages: fehlercodes() },
  { key: 'status', channel: 'status', kind: 'pinned', purpose: 'Status board, edited on every change instead of posted again.', messages: statusBoard({ checked: '1796817480', version: '1.1.0' }) },
  { key: 'status-stoerung', channel: 'status', kind: 'template', purpose: 'Incident report, one per incident, pings Notifications.', messages: incident({ ...EXAMPLE.incident, since: '1796814000', next: '1796819400' }) },
  { key: 'changelog', channel: 'changelog', kind: 'template', purpose: 'Release note per version: new, changed, fixed.', messages: changelog(EXAMPLE.changelog) },
  { key: 'ankuendigung', channel: 'ankuendigungen', kind: 'template', purpose: 'Announcement, pings Notifications.', messages: ankuendigung(EXAMPLE.ankuendigung) },
  { key: 'ticket-art', channel: 'tickets', kind: 'reply', purpose: 'Ephemeral reply to ticket:open: buy a license or support.', messages: ticketKind() },
  { key: 'ticket-lizenz', channel: 'tickets', kind: 'reply', purpose: 'First message in a license thread, mentions Team and Admin.', messages: ticketLizenz() },
  { key: 'ticket-support', channel: 'tickets', kind: 'reply', purpose: 'First message in a support thread, mentions Team.', messages: ticketSupport() },
  { key: 'ticket-offen', channel: 'tickets', kind: 'reply', purpose: 'Ephemeral: an open ticket of this type already exists.', messages: ticketExists() },
  { key: 'ticket-geschlossen', channel: 'tickets', kind: 'reply', purpose: 'Last message in the thread after ticket:close.', messages: ticketClosed() },
  { key: 'key-erstellt', channel: 'team', kind: 'reply', purpose: 'Ephemeral: reply to /key create.', messages: keyCreated() },
  { key: 'lizenz-info', channel: 'team', kind: 'reply', purpose: 'Ephemeral: reply to /license info.', messages: licenceInfo() },
  { key: 'geraet-kontingent', channel: 'team', kind: 'reply', purpose: 'Ephemeral: /license reset-device over the limit.', messages: hwidQuota() },
  { key: 'keine-berechtigung', channel: 'team', kind: 'reply', purpose: 'Ephemeral: command without the Admin role.', messages: noPermission() },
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
