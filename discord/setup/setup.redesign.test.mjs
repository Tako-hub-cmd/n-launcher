// setup.mjs --redesign against an in-memory Discord: plan, apply, re-apply, --delete-old,
// low boost, 429 and a failed step. No network. node --test discord/setup/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeDiscord, harness, GUILD } from './fake-discord.mjs';
import { STRUCTURE_CHANNELS, STRUCTURE, overwritesFor, plainName, matchStructure, planOld, findByFooter, P, mergeOverwrites, wranglerValues } from './redesign.mjs';
import { KUNDE_AUTO } from '../design/structure.mjs';
import { parseArgs, RELEASE_CHANNEL_ID, EMOJI_NAMES } from './lib.mjs';
import { statePaths } from './setup.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'nexus-redesign-'));
const channelRe = /^(GET|POST|PATCH|DELETE|PUT) \/channels\/\d+$/;
const writes = (calls) => calls.filter((c) => !c.startsWith('GET'));

// The server as it is before the redesign: an INFO category with the old text channels,
// Discord's community channels, and channels the new structure does not have.
function oldServer(extra = {}) {
  const fake = fakeDiscord({
    guild: { rules_channel_id: '402', public_updates_channel_id: '406', system_channel_id: '411', ...extra.guild },
    channels: [
      { id: '401', name: 'INFO', type: 4, position: 0 },
      { id: '402', name: 'regeln', type: 0, position: 0, parent_id: '401', topic: 'Bitte lesen' },
      { id: '403', name: 'faq', type: 0, position: 1, parent_id: '401' },
      { id: '404', name: 'tickets', type: 0, position: 2, parent_id: '401' },
      { id: '411', name: 'begruessung', type: 0, position: 3, parent_id: '401' },
      { id: '405', name: 'general', type: 0, position: 4 },
      { id: '406', name: 'moderator-only', type: 0, position: 5 },
      { id: '407', name: 'offtopic', type: 0, position: 6, topic: 'Alles andere',
        permission_overwrites: [{ id: GUILD, type: 0, allow: '0', deny: '2048' }] },
      { id: '408', name: 'VOICE', type: 4, position: 1 },
      { id: '409', name: 'Musik', type: 2, position: 0, parent_id: '408', bitrate: 64000, user_limit: 0 },
      { id: '410', name: 'memes', type: 0, position: 7 },
    ],
    ...extra,
  });
  // The old text FAQ by the bot (marker), a member's message next to it, chatter in #offtopic.
  fake.s.messages['403'] = [
    { id: '9001', author: { id: 'bot' }, content: 'Häufige Fragen …\n-# faq 1/1', embeds: [], attachments: [] },
    { id: '9002', author: { id: 'user' }, content: 'Danke!', embeds: [], attachments: [] },
  ];
  fake.s.messages['407'] = ['9101', '9102', '9103'].map((id) => ({ id, author: { id: 'user' }, content: 'hi', embeds: [], attachments: [] }));
  return fake;
}

const byName = (s, name) => s.channels.filter((c) => c.name === name);
const role = (s, name) => s.guild.roles.find((r) => r.name === name);
const allMessages = (s) => Object.values(s.messages).flat();
const posted = (s, name) => s.messages[byName(s, name)[0]?.id] ?? [];

// --- pure helpers ---------------------------------------------------------------------

test('parseArgs: --redesign categories, values, --delete-old only with --redesign', () => {
  const a = parseArgs(['--redesign', '--keep', 'memes,410', '--download-url=https://x.example/a.exe', '--apply']);
  assert.deepEqual([...a.cats], ['roles', 'emojis', 'stickers', 'channels', 'images', 'posts', 'delete'], 'delete runs last');
  assert.deepEqual(a.keep, ['memes', '410']);
  assert.equal(a.downloadUrl, 'https://x.example/a.exe');
  assert.equal(a.deleteOld, false);
  assert.deepEqual([...parseArgs(['--redesign', '--only', 'channels,posts']).cats], ['channels', 'posts']);
  assert.throws(() => parseArgs(['--redesign', '--only', 'topics']), /--only erwartet/);
  assert.throws(() => parseArgs(['--delete-old', '--apply']), /nur zusammen mit --redesign/);
  assert.throws(() => parseArgs(['--redesign', '--download-url']), /braucht einen Wert/);
  assert.throws(() => parseArgs(['--redesign', '--delete-olds']), /Unbekannter Schalter/);
  assert.ok(parseArgs(['--rollback']).cats.has('channels'));
  assert.deepEqual(parseArgs(['--redesign', '--delete-old', '--force-delete', 'offtopic,410']).force, ['offtopic', '410']);
  assert.throws(() => parseArgs(['--redesign', '--force-delete', 'x']), /nur zusammen mit --delete-old/);
});

test('plainName strips emoji prefixes and umlauts', () => {
  assert.equal(plainName('📣・ankündigungen'), 'ankuendigungen');
  assert.equal(plainName('📮・vorschläge'), 'vorschlaege');
  assert.equal(plainName('┃faq'), 'faq');
  assert.equal(plainName('--regeln--'), 'regeln');
  assert.equal(plainName('Mod Log'), 'mod-log');
  assert.equal(plainName('💬·chat'), 'chat');
  assert.equal(plainName('🛡️│team'), 'team');
  assert.equal(plainName('01・regeln'), 'regeln');
  // A separator after letters belongs to the name: no false match with #regeln.
  assert.equal(plainName('alt | regeln'), 'alt-regeln');
  assert.equal(plainName('alt·regeln'), 'alt-regeln');
  assert.equal(plainName('faq ┃ 📌'), 'faq');
});

test('overwrites: read-only for @everyone, threads in #tickets, hidden community, bot always allowed', () => {
  const ids = { everyone: 'E', kunde: 'K', team: 'T', admin: 'A', bot: 'B' };
  const get = (list, id) => list.find((o) => o.id === id);
  const bits = (o, k) => BigInt(o?.[k] ?? 0);
  const tickets = overwritesFor(STRUCTURE_CHANNELS.find((c) => c.key === 'tickets').access, ids).overwrites;
  assert.ok(bits(get(tickets, 'E'), 'deny') & P.SEND_MESSAGES);
  assert.ok(bits(get(tickets, 'E'), 'deny') & P.CREATE_PRIVATE_THREADS);
  assert.ok(bits(get(tickets, 'E'), 'allow') & P.SEND_MESSAGES_IN_THREADS);
  assert.ok(bits(get(tickets, 'T'), 'allow') & P.MANAGE_THREADS);
  assert.equal(get(tickets, 'B').type, 1);
  assert.ok(bits(get(tickets, 'B'), 'allow') & P.CREATE_PRIVATE_THREADS);
  const chat = overwritesFor(STRUCTURE_CHANNELS.find((c) => c.key === 'chat').access, ids).overwrites;
  // Owner decision 3: Kunde by hand, so #chat is open to every member; Kunde keeps its read right.
  assert.equal(KUNDE_AUTO, false);
  assert.ok(!(bits(get(chat, 'E'), 'deny') & P.VIEW_CHANNEL));
  assert.ok(bits(get(chat, 'E'), 'allow') & P.SEND_MESSAGES);
  assert.equal(bits(get(chat, 'K'), 'allow'), P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY);
  const vorschlaege = STRUCTURE_CHANNELS.find((c) => c.key === 'vorschlaege').access;
  assert.deepEqual(vorschlaege, STRUCTURE_CHANNELS.find((c) => c.key === 'chat').access, 'one switch for both channels');
  // Adopted channels keep overwrites of roles and members the proposal does not manage.
  const merged = mergeOverwrites(
    [{ id: 'E', type: 0, allow: '0', deny: '1024' }, { id: 'M', type: 0, allow: '2048', deny: '0' }, { id: '77', type: 1, allow: '1024', deny: '0' }],
    [{ id: 'E', type: 0, allow: '1024', deny: '0' }], ['E', 'K', 'T', 'A', 'B']);
  assert.deepEqual(merged.overwrites.map((o) => [o.id, o.allow, o.deny]), [['77', '1024', '0'], ['E', '1024', '0'], ['M', '2048', '0']]);
  assert.deepEqual(merged.foreign.map((o) => o.id), ['77', 'M']);
  const team = overwritesFor(STRUCTURE_CHANNELS.find((c) => c.key === 'team').access, ids).overwrites;
  assert.equal(get(team, 'K'), undefined, 'hidden from @everyone already, no extra deny for Kunde');
  // A bot without "Pin messages" cannot grant it: the bit is dropped and reported.
  const limited = overwritesFor(STRUCTURE_CHANNELS.find((c) => c.key === 'faq').access, ids, ~P.PIN_MESSAGES & ((1n << 52n) - 1n));
  assert.equal(limited.dropped, P.PIN_MESSAGES);
  assert.ok(!(bits(get(limited.overwrites, 'A'), 'allow') & P.PIN_MESSAGES));
  assert.throws(() => overwritesFor({ everyone: 'lesen', kunde: 'lesen' }, { everyone: 'E' }), /Rolle Kunde fehlt/);
});

test('matching: names, aliases, env IDs, never two candidates, required channels protected', () => {
  const chans = [
    { id: '1', name: 'regeln', type: 0, position: 0 },
    { id: '2', name: 'chat', type: 0, position: 1 },
    { id: '3', name: 'general', type: 0, position: 2 },
    { id: '4', name: 'tickets', type: 15, position: 3 },
    { id: '5', name: 'support-tickets', type: 0, position: 4 },
    { id: '6', name: 'mod-updates', type: 0, position: 5 },
    { id: '7', name: 'welcome', type: 0, position: 6 },
    { id: '8', name: 'Info', type: 4, position: 0 },
  ];
  const guild = { rules_channel_id: '1', public_updates_channel_id: '6', system_channel_id: '7' };
  const m = matchStructure(chans, { guild, community: true, env: { TICKET_CHANNEL_ID: '5' } });
  assert.equal(m.byKey.regeln.id, '1');
  assert.equal(m.byKey.chat.id, '2', 'exact name beats alias');
  assert.equal(m.byKey.tickets.id, '5', 'ID from the environment');
  assert.equal(m.byKey.log, null, 'the community-updates channel is never hidden inside #log');
  assert.equal(m.byKey.willkommen.id, '7', 'the system channel may become the visible #willkommen');
  const old = planOld(chans, m, { guild, keep: ['general'] });
  assert.deepEqual(old.remove.map((c) => c.id), ['4', '8'], 'forum #tickets cannot become a text channel; category last');
  assert.deepEqual(old.stay.map((x) => [x.ch.id, x.why]), [['3', '--keep'], ['6', 'Community-Updates-Kanal, von Discord benötigt']]);
  // Two equally good candidates: none is taken, and neither is ever deleted.
  const twoChans = [{ id: '1', name: 'faq', type: 0, position: 0 }, { id: '2', name: '❓・faq', type: 0, position: 1 }];
  const two = matchStructure(twoChans, {});
  assert.equal(two.byKey.faq, null);
  assert.match(two.notes.join(), /mehrere Kandidaten.*keiner davon wird gelöscht/);
  const twoOld = planOld(twoChans, two, { force: ['faq', '❓・faq'] });
  assert.deepEqual(twoOld.remove, []);
  assert.deepEqual(twoOld.stay.map((x) => x.why), ['einer von mehreren Kandidaten für ❓・faq, wird nie gelöscht', 'einer von mehreren Kandidaten für ❓・faq, wird nie gelöscht']);
  // Ticket channels by name pattern, as the setup before the redesign found them.
  assert.equal(matchStructure([{ id: '1', name: '🎫┃support-tickets', type: 0 }], {}).byKey.tickets.id, '1');
  const twoTickets = matchStructure([{ id: '1', name: 'support-tickets', type: 0 }, { id: '2', name: 'ticket-archiv', type: 0 }], {});
  assert.equal(twoTickets.byKey.tickets, null);
  assert.deepEqual([...twoTickets.ambiguous.keys()], ['1', '2']);
  // Required channels are never on the delete list, even unmatched; nor is the AFK channel.
  const req = planOld([{ id: '9', name: 'x-rules', type: 0, position: 0 }, { id: '10', name: 'afk', type: 2, position: 1 }],
    { used: new Set() }, { guild: { rules_channel_id: '9', afk_channel_id: '10' } });
  assert.deepEqual([req.remove.length, req.stay.map((x) => x.why)], [0, ['Regelkanal der Community, von Discord benötigt', 'AFK-Kanal, von Discord benötigt']]);
  // Active threads keep a channel unless --force-delete names it; unknown threads keep text channels.
  const thr = [{ id: '20', name: 'offtopic', type: 0, position: 0 }, { id: '21', name: 'memes', type: 0, position: 1 }, { id: '22', name: 'Lounge', type: 2, position: 2 }];
  const none = { used: new Set() };
  const counted = planOld(thr, none, { threads: new Map([['20', 2]]) });
  assert.deepEqual(counted.stay.map((x) => [x.ch.id, x.why]), [['20', '2 Thread(s), aktiv oder archiviert; löschen nur mit --force-delete offtopic']]);
  assert.deepEqual(planOld(thr, none, { threads: new Map([['20', 2]]), force: ['offtopic'] }).remove.map((c) => c.id), ['20', '21', '22']);
  // Fail closed: unreadable threads keep the channel, even with --force-delete.
  assert.deepEqual(planOld(thr, none, { threads: null, force: ['offtopic', 'memes'] }).remove.map((c) => c.id), ['22'], 'threads unreadable: only the voice channel goes');
  const errs = planOld(thr, none, { threadErrors: new Map([['21', 'archivierte Threads nicht lesbar (403)']]), force: ['memes'] });
  assert.deepEqual(errs.stay.map((x) => [x.ch.id, x.why]), [['21', 'archivierte Threads nicht lesbar (403); bleibt, auch mit --force-delete']]);
});

test('wrangler.toml: TICKET_CHANNEL_ID from [vars] and [env.prod.vars]; the repo file names one channel', () => {
  const sample = '[vars]\nTICKET_CHANNEL_ID  = "111"\nTEAM_ROLE_ID = ""\n[env.prod.vars]\nTICKET_CHANNEL_ID = "222"\n# TICKET_CHANNEL_ID = "333"\n';
  assert.deepEqual(wranglerValues(sample, 'TICKET_CHANNEL_ID'), ['111', '222']);
  assert.deepEqual(wranglerValues(sample, 'TEAM_ROLE_ID'), []);
  const real = readFileSync(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');
  const ids = wranglerValues(real, 'TICKET_CHANNEL_ID');
  assert.ok(ids.every((v) => /^\d{17,20}$/.test(v)), 'only snowflake IDs');
  assert.ok(new Set(ids).size <= 1, 'staging and prod use the same #tickets channel');
});

test('state directory: outside the repository by default, overridable, in-repo state ignored by git', () => {
  assert.equal(statePaths({ USERPROFILE: 'C:\\Users\\owner' }).dir, join('C:\\Users\\owner', 'nexus-discord-state'));
  assert.equal(statePaths({ USERPROFILE: 'C:\\Users\\owner' }).journal, join('C:\\Users\\owner', 'nexus-discord-state', 'applied.json'));
  assert.equal(statePaths({ USERPROFILE: 'C:\\U', NEXUS_SETUP_STATE_DIR: 'D:\\state' }).backup, join('D:\\state', 'backup'));
  const ignore = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8').split(/\r?\n/);
  for (const line of ['discord/setup/applied.json', 'discord/setup/applied.json.tmp', 'discord/setup/backup/', 'nexus-discord-state/']) assert.ok(ignore.includes(line), line);
});

test('findByFooter starts at the header image and never takes more than the post has', () => {
  const msg = (id, footer, files = [], author = 'bot') => ({ id, author: { id: author }, embeds: [{ footer: { text: footer } }], attachments: files.map((filename) => ({ filename })) });
  const list = [msg('10', 'Nexus · Status', ['status.png', 'footer.png']), msg('11', 'Nexus · Status'), msg('12', 'Nexus · Status', ['status.png'], 'user')];
  assert.deepEqual(findByFooter(list, 'bot', 'Nexus · Status', 'status.png', 1), ['10'], 'a later incident is not taken');
  assert.deepEqual(findByFooter(list, 'bot', 'Nexus · FAQ', 'faq.png', 1), []);
});

// --- full runs against the fake server -----------------------------------------------

test('dry run never writes and lists what would be deleted', async () => {
  const fake = oldServer();
  const dir = tmp();
  const run = await harness(fake, dir);
  const plan = await run('--redesign');
  assert.deepEqual(writes(fake.s.calls), [], 'plan must only read');
  assert.ok(!existsSync(join(dir, 'applied.json')), 'no journal written');
  assert.ok(plan.includes(`Journal und Sicherungen: ${dir}\n`), 'the plan names the state directory');
  assert.match(plan, /Mit --apply schreibende Schritte \(höchstens\): Rollen \d+, Emojis 48, Sticker 5, Kanäle 19, Bilder 3, Beiträge 7\n/);
  assert.match(plan, /WIRD GELÖSCHT — 4 alte Kanäle und Kategorien.*nur mit --apply --delete-old/);
  assert.ok(plan.indexOf('WIRD GELÖSCHT') > plan.indexOf('Beiträge (angeheftet)'), 'deletion is the last section');
  assert.match(plan, /Nachrichten und Threads lassen sich NICHT sichern/);
  assert.match(plan, /–\s+#offtopic \(Text, 3 Nachrichten\)\s+\(bleibt: ohne --delete-old wird nichts gelöscht\)/);
  assert.match(plan, /–\s+#Musik \(Sprachkanal, 0 Nachrichten, in VOICE\)/);
  assert.match(plan, /–\s+Kategorie VOICE/);
  assert.match(plan, /bleibt: #begruessung .*Systemnachrichten-Kanal, von Discord benötigt/);
  assert.match(plan, /bleibt: Kategorie INFO .*enthält #begruessung/);
  assert.match(plan, /bleibt: #moderator-only \(Text, 0 Nachrichten\)\s+\(Community-Updates-Kanal, von Discord benötigt\)/);
  assert.match(plan, /○\s+Kanal 📋・log anlegen/, 'the community-updates channel is not hidden inside #log');
  assert.match(plan, /○\s+Rolle Kunde anlegen\s+\(Farbe #F2F2F4, getrennt angezeigt, Icon role_kunde\.png im nächsten Schritt\)\n\s+○\s+Rollen-Icon Kunde\n/);
  assert.match(plan, /bleibt: Rolle Member\s+\(nicht im Vorschlag, wird nie gelöscht\)/);
  assert.match(plan, /○\s+Kanal #faq → ❓・faq übernehmen\s+\(ändert: Name, Thema, Kategorie, Position, Rechte · Text in ✦ HILFE & SUPPORT/);
  assert.match(plan, /○\s+Kanal 💬・chat|Kanal #general → 💬・chat übernehmen/);
  assert.match(plan, /○\s+Kanal 🛡️・team anlegen\s+\(Text in ✦ TEAM · @everyone — · Kunde — · Team schreiben · Admin verwalten\)/);
  assert.match(plan, /Beitrag faq in ❓・faq\s+\(1 Nachricht\(en\): 1 bearbeiten \(alter Textbeitrag wird ersetzt\)/);
  assert.match(plan, /Beitrag tickets in 🎫・tickets\s+\(.*Knöpfe: ticket:open/);
  assert.match(plan, /Warnung: #download zeigt „bald verfügbar“ mit Preisen: Download-Adresse fehlt/);
  assert.match(plan, /○\s+Beitrag download in 💾・download/);

  const withDelete = await run('--redesign', '--delete-old');
  assert.deepEqual(writes(fake.s.calls), [], 'a plan with --delete-old must only read as well');
  assert.match(withDelete, /○\s+Voraussetzung: alle Rollen, Kategorien und Kanäle des neuen Aufbaus stehen\s+\(vor diesem Lauf fehlen \d+; wird nach Rollen und Kanälen erneut geprüft\)/);
  assert.match(withDelete, /Mit --apply schreibende Schritte \(höchstens\): .*Beiträge 7, Löschen 4\n/);
  assert.match(withDelete, /○\s+Sicherung der Einstellungen von 4 Kanälen und Kategorien schreiben/);
  assert.match(withDelete, /○\s+löschen: #offtopic \(Text, 3 Nachrichten\)/);
  assert.match(withDelete, /○\s+löschen: Kategorie VOICE/);
  assert.doesNotMatch(withDelete, /löschen: #(regeln|begruessung|moderator-only|faq|tickets|general)/);
});

test('apply without --delete-old builds the structure, posts embeds and deletes nothing; a second apply changes nothing', async () => {
  const fake = oldServer();
  const { s } = fake;
  const dir = tmp();
  const run = await harness(fake, dir);
  const out = await run('--redesign', '--apply');

  assert.ok(!s.calls.some((c) => /^DELETE \/channels\/\d+$/.test(c)), 'no channel deleted');
  assert.deepEqual(['407', '408', '409', '410'].map((id) => !!s.channels.find((c) => c.id === id)), [true, true, true, true]);
  for (const cat of STRUCTURE) assert.equal(byName(s, cat.name).length, 1, cat.name);
  for (const ch of STRUCTURE_CHANNELS) {
    const found = byName(s, ch.name);
    assert.equal(found.length, 1, ch.name);
    assert.equal(found[0].parent_id, byName(s, ch.categoryName)[0].id, `${ch.name} in ${ch.categoryName}`);
  }
  assert.equal(byName(s, '❓・faq')[0].id, '403', '#faq reused, ID kept');
  assert.equal(byName(s, '🎫・tickets')[0].id, '404', '#tickets reused: the worker keeps its TICKET_CHANNEL_ID');
  assert.equal(byName(s, '💬・chat')[0].id, '405', '#general becomes #chat');
  assert.equal(byName(s, '📕・regeln')[0].id, '402');
  assert.equal(byName(s, '📣・ankündigungen')[0].type, 5);
  assert.equal(byName(s, '📮・vorschläge')[0].type, 15);
  assert.match(byName(s, '❓・faq')[0].topic, /^<:nx_faq:\d+> Antworten zu Kauf/);

  // Roles: Kunde and Benachrichtigungen created, Admin recoloured, Member untouched.
  assert.equal(role(s, 'Kunde').color, 0xF2F2F4);
  assert.equal(role(s, 'Kunde').hoist, true);
  assert.ok(role(s, 'Kunde').icon, 'Kunde icon set at boost level 2');
  const roleCreates = s.bodies.filter(([m, p]) => m === 'POST' && p === `/guilds/${GUILD}/roles`);
  assert.equal(roleCreates.length, 2);
  assert.ok(roleCreates.every(([, , b]) => !('icon' in b)), 'roles are created without an icon; the icon is its own PATCH');
  assert.ok(s.bodies.some(([m, p, b]) => m === 'PATCH' && p === `/guilds/${GUILD}/roles/${role(s, 'Kunde').id}` && b.icon));
  assert.match(out, /Schreibende Schritte in diesem Lauf \(höchstens\): Rollen \d+, Emojis 48/);
  assert.ok(out.indexOf('Schreibende Schritte in diesem Lauf') < out.indexOf('✓'), 'summary before the first write');
  assert.ok(role(s, 'Benachrichtigungen'));
  assert.equal(role(s, 'Admin').color, 0xE8202F);
  assert.ok(role(s, 'Admin').icon);
  assert.ok(role(s, 'Member'));
  assert.equal(s.emojis.length, EMOJI_NAMES.length);

  // Permissions: #tickets threads only for @everyone, #chat open to members, bot allowed everywhere.
  const ow = (name, id) => byName(s, name)[0].permission_overwrites.find((o) => o.id === id);
  assert.ok(BigInt(ow('🎫・tickets', GUILD).deny) & P.SEND_MESSAGES);
  assert.ok(BigInt(ow('🎫・tickets', GUILD).allow) & P.SEND_MESSAGES_IN_THREADS);
  assert.ok(BigInt(ow('💬・chat', GUILD).allow) & P.SEND_MESSAGES, '#chat: every member writes (Kunde by hand)');
  assert.ok(BigInt(ow('📮・vorschläge', GUILD).allow) & P.VIEW_CHANNEL);
  assert.equal(BigInt(ow('💬・chat', role(s, 'Kunde').id).allow), P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY);
  assert.ok(BigInt(ow('🛡️・team', GUILD).deny) & P.VIEW_CHANNEL);
  assert.ok(BigInt(ow('🛡️・team', '201').allow) & P.SEND_MESSAGES);
  assert.ok(ow('📈・status', 'bot'));

  // Posts: embeds with real emoji, channel and role IDs; header and footer as attachments; pinned.
  const posted = (name) => s.messages[byName(s, name)[0].id] ?? [];
  const tickets = posted('🎫・tickets');
  assert.equal(tickets.length, 1);
  const button = tickets[0].components[0].components[0];
  assert.equal(button.custom_id, 'ticket:open');
  assert.equal(button.style, 4);
  assert.deepEqual(button.emoji, { name: 'nx_ticket', id: s.emojis.find((e) => e.name === 'nx_ticket').id });
  assert.deepEqual(tickets[0].attachments.map((a) => a.filename).sort(), ['footer.png', 'tickets.png']);
  assert.equal(tickets[0].embeds.at(-1).footer.icon_url, 'attachment://footer.png');
  assert.match(tickets[0].embeds[0].fields.find((f) => f.name === 'Support').value, /<#\d+>/);
  assert.equal(s.pins['404'], tickets[0].id);
  assert.ok(s.calls.includes(`PUT /channels/404/messages/pins/${tickets[0].id}`), 'pins via /messages/pins/');
  const willkommen = posted('📌・willkommen')[0];
  assert.match(willkommen.components[0].components[0].url, new RegExp(`^https://discord.com/channels/${GUILD}/402$`));
  assert.doesNotMatch(JSON.stringify(allMessages(s)), /\{\{/, 'no unresolved placeholder');
  for (const key of ['📌・willkommen', '📕・regeln', '📈・status', '❓・faq', '🧾・fehlercodes', '🎫・tickets']) assert.ok(posted(key).length >= 1, key);

  // The old text FAQ was edited into the new form (same ID, still pinned); the member's message stays.
  const faq = posted('❓・faq');
  assert.deepEqual(faq.map((m) => m.id), ['9001', '9002']);
  assert.equal(faq[0].content, '');
  assert.equal(faq[0].embeds.at(-1).footer.text, 'Nexus · FAQ');
  assert.equal(faq[1].content, 'Danke!');
  assert.equal(s.pins['403'], '9001');

  // Without a URL #download gets the "bald verfügbar" post with prices and no download button.
  const dlPost = posted('💾・download');
  assert.equal(dlPost.length, 1);
  assert.match(dlPost[0].embeds[0].title, /bald verfügbar/);
  assert.match(JSON.stringify(dlPost[0].embeds), /60 €/);
  assert.deepEqual(dlPost[0].components[0].components.map((b) => b.label), ['Lizenz kaufen']);
  assert.match(out, /✓\s+Beitrag download in 💾・download/);
  assert.match(out, /TICKET_CHANNEL_ID = "404", TEAM_ROLE_ID = "201", ADMIN_ROLE_ID = "1570896411468243171"/);
  assert.doesNotMatch(out, /✗/);

  // Second apply: nothing created, nothing duplicated; posts are edited in place.
  const count = () => [s.channels.length, s.guild.roles.length, s.emojis.length, s.stickers.length, allMessages(s).length];
  const before = count();
  const mark = s.calls.length;
  const again = await run('--redesign', '--apply');
  assert.deepEqual(count(), before);
  const second = s.calls.slice(mark);
  assert.deepEqual(second.filter((c) => c.startsWith('POST')), [], 'no POST on the second run');
  assert.ok(!second.some((c) => channelRe.test(c) && !c.startsWith('GET')), 'channels already as proposed');
  assert.ok(second.includes(`PATCH /channels/404/messages/${tickets[0].id}`), 'ticket panel edited in place');
  assert.match(again, /–\s+Kanal ❓・faq\s+\(schon aktuell\)/);
  assert.match(again, /Rolle Kunde\s+\(behalten, schon aktuell\)/);
  assert.match(again, /Rollen-Icon Kunde\s+\(schon gesetzt\)/);
  assert.equal(posted('🎫・tickets')[0].components[0].components[0].custom_id, 'ticket:open');
});

test('--delete-old writes the backup first, keeps required and --keep channels, posts #download with a URL; rollback', async () => {
  const fake = oldServer({
    hooks: {
      before: (method, path) => {
        if (method === 'DELETE' && /^\/channels\/\d+$/.test(path)) {
          const dir = join(process.env.NEXUS_SETUP_STATE_DIR, 'backup');
          fake.s.backupBeforeDelete.push(existsSync(dir) && readdirSync(dir).some((f) => f.startsWith('deleted-channels-')));
        }
      },
    },
  });
  const { s } = fake;
  s.backupBeforeDelete = [];
  const dir = tmp();
  const setupFile = join(dir, 'Nexus-Setup.exe');
  writeFileSync(setupFile, Buffer.alloc(3 * 1024 * 1024, 7));
  const sha = createHash('sha256').update(readFileSync(setupFile)).digest('hex');
  const run = await harness(fake, dir);
  const out = await run('--redesign', '--apply', '--delete-old', '--keep', 'memes',
    '--download-url', 'https://downloads.example.com/Nexus-Setup.exe', '--download-file', setupFile);

  assert.deepEqual(s.backupBeforeDelete, [true, true, true], 'backup exists before every delete');
  assert.deepEqual(['407', '409', '408'].filter((id) => s.channels.find((c) => c.id === id)), [], 'offtopic, Lounge and VOICE deleted');
  const del = s.calls.filter((c) => /^DELETE \/channels\/\d+$/.test(c));
  assert.ok(del.indexOf('DELETE /channels/409') < del.indexOf('DELETE /channels/408'), 'channel before its category');
  const lastBuild = Math.max(...s.calls.map((c, i) => (/^(POST|PATCH) \/channels\/\d+\/messages|^PUT .*\/pins\/|^POST \/guilds\/\d+\/channels/.test(c) ? i : -1)));
  assert.ok(s.calls.indexOf(del[0]) > lastBuild, 'deletion only after channels and posts');
  assert.match(out, /✓\s+Voraussetzung: alle Rollen, Kategorien und Kanäle des neuen Aufbaus stehen/);
  for (const id of ['402', '406', '411', '410', '401']) assert.ok(s.channels.find((c) => c.id === id), `${id} survives`);
  assert.equal(s.channels.find((c) => c.id === '402').name, '📕・regeln', 'rules channel reused, not deleted');
  assert.equal(s.channels.find((c) => c.id === '406').name, 'moderator-only', 'community updates channel kept as it is, not hidden in #log');
  assert.equal(s.channels.find((c) => c.id === '411').name, 'begruessung', 'system channel kept as it is');

  const journal = JSON.parse(readFileSync(join(dir, 'applied.json'), 'utf8'));
  assert.equal(journal.deleted.length, 3);
  const backup = JSON.parse(readFileSync(join(dir, journal.deleted[0].backup), 'utf8'));
  const offtopic = backup.channels.find((c) => c.id === '407');
  assert.deepEqual([offtopic.name, offtopic.topic, offtopic.position, offtopic.permission_overwrites[0].deny], ['offtopic', 'Alles andere', 6, '2048']);
  assert.equal(backup.channels.find((c) => c.id === '409').parentName, 'VOICE');
  assert.match(backup.hinweis, /Nachrichten und Threads sind nicht gesichert/);
  assert.equal(offtopic.inhalt, '3 Nachrichten');

  // #download with the real address and the checksum of the file.
  const dl = s.messages[s.channels.find((c) => c.name === '💾・download').id];
  assert.equal(dl.length, 1);
  assert.equal(dl[0].components[0].components[0].url, 'https://downloads.example.com/Nexus-Setup.exe');
  assert.equal(dl[0].embeds[0].fields.find((f) => f.name === 'SHA-256').value, `\`${sha}\``);
  assert.equal(dl[0].embeds[0].fields.find((f) => f.name === 'Größe').value, '3,0 MB');
  assert.doesNotMatch(out, /✗/);

  // Rollback: created channels and roles go, reused ones get their old names back,
  // deleted channels are reported as not restorable.
  const back = await run('--rollback', '--apply');
  assert.match(back, /#offtopic \(Text\) wurde mit --delete-old gelöscht\s+\(nicht automatisch wiederherstellbar/);
  assert.equal(s.channels.find((c) => c.id === '403').name, 'faq');
  assert.equal(s.channels.find((c) => c.id === '402').topic, 'Bitte lesen');
  assert.equal(s.channels.find((c) => c.id === '402').parent_id, '401');
  assert.equal(byName(s, '🛡️・team').length, 0);
  assert.equal(byName(s, 'NEXUS').length, 0);
  assert.equal(role(s, 'Kunde'), undefined);
  assert.ok(role(s, 'Member'));
  assert.equal(role(s, 'Admin').color, 0xff0000);
  assert.equal(s.emojis.length, 0);
  assert.equal(s.messages['403'].length, 1, 'the adopted old FAQ was ours and is gone, the member message stays');
});

test('low boost: banner, splash and role icons are skipped with a warning, the run succeeds', async () => {
  const fake = oldServer({ guild: { premium_tier: 0, features: ['COMMUNITY', 'NEWS'] } });
  const { s } = fake;
  const run = await harness(fake, tmp());
  const plan = await run('--redesign');
  assert.match(plan, /Warnung: Boost-Stufe 0: übersprungen werden Banner, Einladungs-Hintergrund, Rollen-Icons \(Admin, Team, Kunde, Tester\)/);
  assert.match(plan, /Rolle Kunde anlegen\s+\(Farbe #F2F2F4, getrennt angezeigt, Icon erst ab Boost-Stufe 2\)/);
  const out = await run('--redesign', '--apply');
  assert.match(out, /–\s+Banner setzen\s+\(erst ab Boost-Stufe 2\)/);
  assert.match(out, /–\s+Rollen-Icon Admin\s+\(erst ab Boost-Stufe 2\)/);
  assert.doesNotMatch(out, /✗/);
  assert.equal(s.guild.banner, null);
  assert.equal(s.guild.splash, null);
  assert.match(s.guild.icon, /^set:/);
  assert.equal(role(s, 'Kunde').icon, null);
  assert.equal(role(s, 'Admin').icon, null);
  assert.ok(byName(s, '🎫・tickets').length === 1);
});

test('429 is retried; a failed step reports, keeps the journal and a re-run finishes without duplicates', async () => {
  let rateLimited = 0;
  let failTickets = 1;
  const fake = fakeDiscord({
    hooks: {
      before: (method, path, init, s) => {
        if (method === 'POST' && path === `/guilds/${GUILD}/channels` && rateLimited++ === 0) {
          return new Response(JSON.stringify({ retry_after: 0.01 }), { status: 429 });
        }
        const ticketsId = s.channels.find((c) => c.name === '🎫・tickets')?.id;
        if (method === 'POST' && path === `/channels/${ticketsId}/messages` && failTickets) {
          failTickets--;
          return new Response(JSON.stringify({ message: 'Invalid Form Body' }), { status: 400 });
        }
        return undefined;
      },
    },
  });
  const { s } = fake;
  const dir = tmp();
  const run = await harness(fake, dir);
  const failed = await run('--redesign', '--apply').then(() => null, (err) => err);
  assert.ok(failed, 'a failed step ends with exit 1');
  assert.match(failed.out, /✗\s+Beitrag tickets in 🎫・tickets\n\s+POST \/channels\/\d+\/messages -> 400/);
  assert.match(failed.out, /1 Schritt\(e\) fehlgeschlagen/);
  assert.equal(s.calls.filter((c) => c === `POST /guilds/${GUILD}/channels`).length, STRUCTURE.length + STRUCTURE_CHANNELS.length + 1, 'one 429, then each channel once');
  assert.equal(byName(s, '✦ START').length, 1);
  const journal = JSON.parse(readFileSync(join(dir, 'applied.json'), 'utf8'));
  assert.equal(Object.keys(journal.channels).length, STRUCTURE.length + STRUCTURE_CHANNELS.length);
  assert.ok(journal.embeds.faq.messageIds.length >= 1);

  await run('--redesign', '--apply');
  for (const ch of STRUCTURE_CHANNELS) assert.equal(byName(s, ch.name).length, 1, ch.name);
  const tickets = s.messages[byName(s, '🎫・tickets')[0].id];
  assert.equal(tickets.length, 1);
  for (const name of ['📌・willkommen', '❓・faq', '📈・status']) assert.equal(s.messages[byName(s, name)[0].id].length, 1, name);
});

// --- safety review fixes ---------------------------------------------------------------

const rejects = (p) => p.then(() => assert.fail('run should end with exit 1'), (err) => err.out ?? err.message);
const oldIds = ['407', '408', '409', '410'];
const alive = (s, list) => list.filter((id) => s.channels.some((c) => c.id === id));

test('a rejected Kunde role refuses every deletion; a rejected icon never costs the role', async () => {
  let failKunde = true;
  let failIcon = true;
  const fake = oldServer({
    hooks: {
      before: (method, path, init, s) => {
        if (method === 'POST' && path === `/guilds/${GUILD}/roles` && failKunde && JSON.parse(init.body).name === 'Kunde') {
          return new Response(JSON.stringify({ message: 'Invalid Form Body' }), { status: 400 });
        }
        const r = path.match(/^\/guilds\/\d+\/roles\/(\d+)$/);
        if (method === 'PATCH' && r && failIcon && JSON.parse(init.body).icon && s.guild.roles.find((x) => x.id === r[1])?.name === 'Kunde') {
          return new Response(JSON.stringify({ message: 'Invalid image' }), { status: 400 });
        }
        return undefined;
      },
    },
  });
  const { s } = fake;
  const dir = tmp();
  const run = await harness(fake, dir);
  const first = await rejects(run('--redesign', '--apply', '--delete-old'));
  assert.ok(!s.calls.some((c) => /^DELETE \/channels\/\d+$/.test(c)), 'nothing deleted');
  assert.deepEqual(alive(s, oldIds), oldIds);
  assert.match(first, /✗\s+Rolle Kunde anlegen/);
  assert.match(first, /✗\s+Kanal 💬・chat anlegen|✗\s+Kanal #general → 💬・chat übernehmen/);
  assert.match(first, /✗\s+Voraussetzung: alle Rollen.*\n\s+Löschen verweigert, nichts gelöscht\. Noch nicht fertig: Rolle Kunde, .*💬・chat/);
  assert.match(first, /–\s+löschen: #offtopic .*\(nicht gelöscht: Voraussetzung oder Sicherung fehlt\)/);
  assert.ok(!existsSync(join(dir, 'backup')), 'no backup written either');
  assert.deepEqual(alive(s, ['402', '403', '404', '405']), ['402', '403', '404', '405'], 'the old channels are all still there');

  // The role goes through; its icon is rejected. The role exists, the channels follow, deletion runs.
  failKunde = false;
  const second = await rejects(run('--redesign', '--apply', '--delete-old'));
  assert.ok(role(s, 'Kunde'), 'Kunde exists without its icon');
  assert.equal(role(s, 'Kunde').icon, null);
  assert.match(second, /✗\s+Rollen-Icon Kunde\n\s+PATCH .* 400/);
  assert.match(second, /✓\s+Voraussetzung: alle Rollen/);
  assert.deepEqual(alive(s, oldIds), [], 'offtopic, memes, Lounge and VOICE deleted once everything stands');
  assert.equal(byName(s, '💬・chat').length, 1);
});

test('ambiguous candidates against the server: a new channel is created and neither candidate is deleted', async () => {
  const fake = fakeDiscord({ channels: [
    { id: '501', name: 'faq', type: 0, position: 0 },
    { id: '502', name: '❓┃faq', type: 0, position: 1 },
    { id: '503', name: 'offtopic', type: 0, position: 2 },
  ] });
  const { s } = fake;
  const run = await harness(fake, tmp());
  const out = await run('--redesign', '--apply', '--delete-old', '--force-delete', 'faq');
  assert.deepEqual(alive(s, ['501', '502', '503']), ['501', '502']);
  assert.equal(byName(s, '❓・faq').length, 1);
  assert.ok(!['501', '502'].includes(byName(s, '❓・faq')[0].id));
  assert.match(out, /bleibt: #faq .*\(einer von mehreren Kandidaten für ❓・faq, wird nie gelöscht\)/);
  assert.match(out, /Hinweis: ❓・faq: mehrere Kandidaten \(#faq, #❓┃faq\)/);
});

test('the worker ticket channel, active threads and forum posts protect channels; --force-delete overrides threads only', async () => {
  const fake = fakeDiscord({ channels: [
    { id: '601', name: 'support', type: 15, position: 0 },          // TICKET_CHANNEL_ID, but a forum: not adoptable
    { id: '602', name: '🎫┃support-tickets', type: 0, position: 1 }, // adopted by name pattern
    { id: '603', name: 'offtopic', type: 0, position: 2 },
    { id: '604', name: 'memes', type: 0, position: 3 },
    { id: '605', name: 'ideen-alt', type: 15, position: 4 },
  ] });
  const { s } = fake;
  s.threads = [{ id: '7001', parent_id: '603' }, { id: '7002', parent_id: '604' }, { id: '7003', parent_id: '605' }];
  s.archived['605'] = [{ id: '7004' }, { id: '7005' }];
  process.env.TICKET_CHANNEL_ID = '601';
  try {
    const run = await harness(fake, tmp());
    const plan = await run('--redesign', '--delete-old');
    assert.match(plan, /Kanal #🎫┃support-tickets → 🎫・tickets übernehmen/);
    assert.match(plan, /bleibt: #support \(Forum, 0 Beiträge \(0 aktiv\)\)\s+\(TICKET_CHANNEL_ID des Workers/);
    assert.match(plan, /bleibt: #offtopic \(Text, 0 Nachrichten, Threads: 1 aktiv\)\s+\(1 Thread\(s\), aktiv oder archiviert; löschen nur mit --force-delete offtopic\)/);
    assert.match(plan, /bleibt: #ideen-alt \(Forum, 3 Beiträge \(1 aktiv\)\)/);
    const out = await run('--redesign', '--apply', '--delete-old', '--force-delete', 'memes');
    assert.deepEqual(alive(s, ['601', '602', '603', '604', '605']), ['601', '602', '603', '605']);
    assert.match(out, /✓\s+löschen: #memes \(Text, 0 Nachrichten, Threads: 1 aktiv\)/);
    assert.match(out, /Warnung: TICKET_CHANNEL_ID 601 \(Umgebung oder worker\/wrangler\.toml\) ist nicht der #tickets-Kanal 602/);
  } finally {
    delete process.env.TICKET_CHANNEL_ID;
  }
});

test('Discord channels stay visible and undeleted: system, community updates, AFK, onboarding and AutoMod channels', async () => {
  const fake = fakeDiscord({
    guild: { system_channel_id: '801', public_updates_channel_id: '802', afk_channel_id: '803' },
    channels: [
      { id: '801', name: 'system', type: 0, position: 0, permission_overwrites: [{ id: GUILD, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }] },
      { id: '802', name: 'log', type: 0, position: 1 },
      { id: '803', name: 'afk', type: 2, position: 2 },
      { id: '804', name: 'start-hier-alt', type: 0, position: 3 },
      { id: '805', name: 'automod-meldungen', type: 0, position: 4 },
      { id: '806', name: 'offtopic', type: 0, position: 5 },
    ],
  });
  const { s } = fake;
  s.onboarding = { default_channel_ids: ['804'], prompts: [] };
  s.automod = [{ name: 'Links', actions: [{ type: 2, metadata: { channel_id: '805' } }] }];
  const run = await harness(fake, tmp());
  const out = await run('--redesign', '--apply', '--delete-old');
  assert.match(out, /Warnung: #system ist der Systemnachrichten-Kanal und ist für @everyone unsichtbar/);
  // Community updates are for moderators: that channel may become the hidden #log (and stays).
  assert.equal(s.channels.find((c) => c.id === '802').name, '📋・log', 'community updates channel adopted as the hidden #log');
  assert.doesNotMatch(out, /Community-Updates-Kanal und (würde|ist) für @everyone unsichtbar/);
  assert.deepEqual(alive(s, ['801', '802', '803', '804', '805', '806']), ['801', '802', '803', '804', '805']);
  assert.match(out, /bleibt: #afk .*\(AFK-Kanal, von Discord benötigt\)/);
  assert.match(out, /bleibt: #start-hier-alt .*\(Standardkanal im Onboarding\)/);
  assert.match(out, /bleibt: #automod-meldungen .*\(AutoMod-Meldekanal der Regel „Links"\)/);
});

test('an old voice "Lounge" becomes 🔊・lounge in COMMUNITY without a topic; new roles get distinct positions', async () => {
  const fake = oldServer();
  const { s } = fake;
  s.channels.push({ id: '950', name: '🎧・Lounge', type: 2, position: 5, bitrate: 64000 });
  const run = await harness(fake, tmp());
  await run('--redesign', '--apply');
  const lounge = s.channels.find((c) => c.id === '950');
  assert.equal(lounge.name, '🔊・lounge');
  assert.equal(lounge.parent_id, byName(s, '✦ COMMUNITY')[0].id);
  assert.equal(lounge.topic, undefined, 'no topic sent to a voice channel');
  const pos = ['Admin', 'Team', 'Kunde', 'Tester', 'Benachrichtigungen'].map((n) => role(s, n)?.position);
  assert.ok(pos.every((p, i) => i === 0 || p < pos[i - 1]), `strictly descending: ${pos}`);
  const again = await run('--redesign', '--apply');
  assert.match(again, /Reihenfolge .*schon in dieser Reihenfolge/);
});

test('roles at or above the bot are never edited or reordered, even with Administrator', async () => {
  const fake = oldServer();
  const { s } = fake;
  role(s, 'Admin').position = 11; // above the bot role (10)
  const run = await harness(fake, tmp());
  const out = await run('--redesign', '--apply');
  assert.match(out, /Warnung: Rolle „Admin" steht auf oder über der höchsten Bot-Rolle/);
  assert.match(out, /–\s+Rolle Admin ändern: Farbe\s+\(steht auf oder über der Bot-Rolle, bleibt unverändert\)/);
  assert.match(out, /–\s+Rollen-Icon Admin\s+\(steht auf oder über der Bot-Rolle/);
  assert.ok(!s.bodies.some(([m, p]) => m === 'PATCH' && p.endsWith(`/roles/${role(s, 'Admin').id}`)), 'Admin untouched');
  assert.equal(role(s, 'Admin').color, 0xff0000);
  const reorder = s.bodies.filter(([m, p]) => m === 'PATCH' && p === `/guilds/${GUILD}/roles`);
  assert.ok(reorder.length >= 1);
  assert.ok(reorder.every(([, , b]) => b.every((x) => x.id !== role(s, 'Admin').id && x.position < 10)));
  assert.equal(role(s, 'Admin').position, 11);
});

test('pins need „Nachrichten anheften" or Administrator; announcements need the NEWS feature', async () => {
  const all = (1n << 52n) - 1n;
  const fake = oldServer({ guild: { features: ['BANNER', 'INVITE_SPLASH', 'ROLE_ICONS', 'COMMUNITY'] }, botPermissions: String(all & ~(1n << 3n) & ~P.PIN_MESSAGES) });
  const { s } = fake;
  const run = await harness(fake, tmp());
  const out = await run('--redesign', '--apply');
  assert.match(out, /Warnung: Bot fehlt „Nachrichten anheften" \(oder Administrator\)/);
  assert.ok(!s.calls.some((c) => c.includes('/pins/')), 'no pin without the right, even with „Nachrichten verwalten"');
  assert.match(out, /Warnung: Server ohne Ankündigungskanäle \(Funktion NEWS fehlt\)/);
  assert.equal(byName(s, '📣・ankündigungen')[0].type, 0);
  assert.equal(byName(s, '📝・changelog')[0].type, 0);
  assert.equal(byName(s, '📮・vorschläge')[0].type, 15, 'forums only need COMMUNITY');
  assert.ok(posted(s, '🎫・tickets').length === 1, 'posts still go out');
});

test('adopted channels keep foreign overwrites, merged; the plan names them', async () => {
  const fake = oldServer();
  const { s } = fake;
  const faq = s.channels.find((c) => c.id === '403');
  faq.permission_overwrites = [
    // Visible but read-only for @everyone: a hidden channel is never adopted into a public one.
    { id: GUILD, type: 0, allow: '0', deny: String(P.SEND_MESSAGES) },
    { id: '203', type: 0, allow: String(P.SEND_MESSAGES), deny: '0' },
    { id: '777', type: 1, allow: String(P.VIEW_CHANNEL), deny: '0' },
  ];
  const run = await harness(fake, tmp());
  const plan = await run('--redesign');
  assert.match(plan, /Kanal #faq → ❓・faq übernehmen\s+\(.*bleiben: Rechte für Rolle „Member", Mitglied 777\)/);
  await run('--redesign', '--apply');
  const ow = (id) => faq.permission_overwrites.find((o) => o.id === id);
  assert.deepEqual([ow('203').allow, ow('777').allow], [String(P.SEND_MESSAGES), String(P.VIEW_CHANNEL)], 'foreign overwrites kept');
  assert.ok(BigInt(ow(GUILD).allow) & P.VIEW_CHANNEL, '@everyone replaced by the proposal');
  assert.ok(ow('bot'));
});

// --- re-review gaps --------------------------------------------------------------------

const hiddenOw = [{ id: GUILD, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }];

test('the /ticket/ pattern never adopts a channel hidden from @everyone; exact names and IDs still do', async () => {
  // Unit: hidden at channel or category level blocks only the pattern pass.
  const g = { id: 'G' };
  const hide = [{ id: 'G', type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }];
  assert.equal(matchStructure([{ id: '1', name: 'tickets', type: 0 }], { guild: g }).byKey.tickets.id, '1', 'exact name');
  assert.equal(matchStructure([{ id: '1', name: 'ticket-logs', type: 0 }], { guild: g, env: { TICKET_CHANNEL_ID: '1' } }).byKey.tickets.id, '1', 'TICKET_CHANNEL_ID');
  // A hidden channel never becomes a public one, whatever matched it: name, ID or the old release ID.
  const hiddenName = matchStructure([{ id: '1', name: 'tickets', type: 0, permission_overwrites: hide }], { guild: g });
  assert.equal(hiddenName.byKey.tickets, null, 'hidden exact name is not adopted');
  assert.ok(hiddenName.hold.has('1'), 'and is never deleted');
  const byEnv = matchStructure([{ id: '1', name: 'ticket-logs', type: 0, permission_overwrites: hide }], { guild: g, env: { TICKET_CHANNEL_ID: '1' } });
  assert.equal(byEnv.byKey.tickets, null, 'hidden TICKET_CHANNEL_ID is not adopted');
  assert.match(byEnv.notes.join('\n'), /ticket-logs \(TICKET_CHANNEL_ID\) ist für @everyone unsichtbar/);
  const staff = matchStructure([{ id: RELEASE_CHANNEL_ID, name: '🔒・staff', type: 0, permission_overwrites: hide }], { guild: g });
  assert.equal(staff.byKey.changelog, null, 'a private #staff never becomes the public #changelog');
  assert.match(staff.notes.join('\n'), /staff \(alter Release-Kanal\) ist für @everyone unsichtbar/);
  assert.equal(matchStructure([{ id: RELEASE_CHANNEL_ID, name: 'releases', type: 5 }], { guild: g, news: true, community: true }).byKey.changelog.id, RELEASE_CHANNEL_ID, 'a visible release channel still is');
  const team = matchStructure([{ id: '7', name: 'team', type: 0, permission_overwrites: hide }], { guild: g });
  assert.equal(team.byKey.team.id, '7', 'hidden into hidden is fine');
  // Safety alerts and community updates are moderator channels: the tool's own hidden #log keeps
  // its journal match when Discord points there, and no old channel is adopted as a second #log.
  const modOnly = { id: 'G', safety_alerts_channel_id: '20', public_updates_channel_id: '20' };
  const log = matchStructure([{ id: '20', name: '📋・log', type: 0, permission_overwrites: hide }, { id: '21', name: 'mod-log', type: 0, permission_overwrites: hide }],
    { guild: modOnly, journal: { channels: { log: { id: '20' } } } });
  assert.equal(log.byKey.log.id, '20');
  // The system channel still never moves into a hidden channel.
  const sys = matchStructure([{ id: '30', name: 'log', type: 0 }], { guild: { id: 'G', system_channel_id: '30' } });
  assert.equal(sys.byKey.log, null);
  const m = matchStructure([{ id: '1', name: 'ticket-logs', type: 0, permission_overwrites: hide }, { id: '2', name: 'support-tickets', type: 0 }], { guild: g });
  assert.equal(m.byKey.tickets.id, '2', 'the visible candidate is taken');
  assert.ok(m.hold.has('1'));

  const fake = fakeDiscord({ channels: [
    { id: '901', name: 'ticket-logs', type: 0, position: 0, permission_overwrites: hiddenOw },
    { id: '902', name: 'STAFF', type: 4, position: 0, permission_overwrites: hiddenOw },
    { id: '903', name: 'support-tickets', type: 0, position: 1, parent_id: '902' },
    { id: '904', name: 'offtopic', type: 0, position: 2 },
  ] });
  const { s } = fake;
  const run = await harness(fake, tmp());
  const out = await run('--redesign', '--apply', '--delete-old');
  assert.match(out, /Hinweis: #ticket-logs passt zu 🎫・tickets, ist aber für @everyone unsichtbar: wird nicht übernommen und bleibt/);
  assert.match(out, /Hinweis: #support-tickets passt zu 🎫・tickets, ist aber für @everyone unsichtbar/);
  assert.match(out, /✓\s+Kanal 🎫・tickets anlegen/);
  assert.ok(!['901', '903'].includes(byName(s, '🎫・tickets')[0].id));
  assert.deepEqual(alive(s, ['901', '902', '903', '904']), ['901', '902', '903'], 'hidden candidates and their category stay, offtopic goes');
  assert.deepEqual(s.channels.find((c) => c.id === '901').permission_overwrites, hiddenOw, 'its history stays private');
  assert.match(out, /bleibt: #ticket-logs .*\(für @everyone unsichtbar, nicht als 🎫・tickets übernommen \(sein Verlauf würde öffentlich\); bleibt\)/);
});

test('archived threads (public, private, forum) block deletion like active ones; unreadable ones fail closed', async () => {
  const fake = fakeDiscord({
    channels: [
      { id: '911', name: 'offtopic', type: 0, position: 0 },
      { id: '912', name: 'alte-support-faelle', type: 0, position: 1 },
      { id: '913', name: 'memes', type: 0, position: 2 },
      { id: '914', name: 'privat-kaputt', type: 0, position: 3 },
      { id: '915', name: 'news-alt', type: 5, position: 4 },
      { id: '916', name: 'forum-alt', type: 15, position: 5 },
    ],
    hooks: {
      before: (method, path) => (method === 'GET' && path === '/channels/914/threads/archived/private'
        ? new Response(JSON.stringify({ message: 'Missing Access' }), { status: 403 }) : undefined),
    },
  });
  const { s } = fake;
  s.archived['911'] = [{ id: '8001' }, { id: '8002' }];
  s.archivedPrivate['912'] = [{ id: '8003' }];
  s.archived['916'] = [{ id: '8004' }];
  const run = await harness(fake, tmp());
  const plan = await run('--redesign', '--delete-old');
  assert.match(plan, /bleibt: #offtopic \(Text, 0 Nachrichten, Threads: 2 archiviert öffentlich\)\s+\(2 Thread\(s\), aktiv oder archiviert; löschen nur mit --force-delete offtopic\)/);
  assert.match(plan, /bleibt: #alte-support-faelle \(Text, 0 Nachrichten, Threads: 1 archiviert privat\)/);
  assert.match(plan, /bleibt: #forum-alt \(Forum, 1 Beiträge \(0 aktiv\)\)\s+\(1 Thread\(s\)/);
  assert.match(plan, /bleibt: #privat-kaputt \(Text, 0 Nachrichten, Threads nicht vollständig lesbar\)\s+\(archivierte Threads nicht lesbar \(GET \/channels\/914\/threads\/archived\/private\?limit=100 -> 403.*\); bleibt, auch mit --force-delete\)/);
  assert.ok(!s.calls.includes('GET /channels/915/threads/archived/private'), 'announcement channels have no private threads');

  await run('--redesign', '--apply', '--delete-old', '--force-delete', 'offtopic,privat-kaputt');
  assert.deepEqual(alive(s, ['911', '912', '913', '914', '915', '916']), ['912', '914', '916'], 'offtopic forced, memes and news-alt empty; the rest stays');

  // Without „Threads verwalten" the private archive is unreadable: text channels stay.
  const all = (1n << 52n) - 1n;
  const noThreads = fakeDiscord({ channels: [{ id: '921', name: 'memes', type: 0, position: 0 }], botPermissions: String(all & ~(1n << 3n) & ~P.MANAGE_THREADS) });
  const plan2 = await (await harness(noThreads, tmp()))('--redesign', '--delete-old');
  assert.match(plan2, /bleibt: #memes .*\(archivierte Threads nicht lesbar \(Bot fehlt „Threads verwalten" für archivierte private Threads\); bleibt, auch mit --force-delete\)/);
});

test('unreadable onboarding or AutoMod refuses deletion; onboarding channels are never hidden in #team or #log', async () => {
  let failOnboarding = true;
  let failAutomod = false;
  const fake = oldServer({
    hooks: {
      before: (method, path) => {
        if (method === 'GET' && path === `/guilds/${GUILD}/onboarding` && failOnboarding) return new Response(JSON.stringify({ message: 'Missing Permissions' }), { status: 403 });
        if (method === 'GET' && path === `/guilds/${GUILD}/auto-moderation/rules` && failAutomod) return new Response(JSON.stringify({ message: 'Missing Permissions' }), { status: 403 });
        return undefined;
      },
    },
  });
  const { s } = fake;
  const run = await harness(fake, tmp());
  const plan = await run('--redesign', '--delete-old');
  assert.match(plan, /Warnung: Onboarding nicht lesbar \(GET \/guilds\/\d+\/onboarding -> 403.*\); Abhilfe: dem Bot „Server verwalten" geben\. Bis dahin löscht --delete-old nichts\./);
  assert.match(plan, /○\s+Voraussetzung: .*\(wird verweigert: Onboarding nicht lesbar/);

  const first = await rejects(run('--redesign', '--apply', '--delete-old'));
  assert.match(first, /Löschen verweigert, nichts gelöscht\. Onboarding nicht lesbar .*Server verwalten/);
  assert.ok(!s.calls.some((c) => /^DELETE \/channels\/\d+$/.test(c)));

  failOnboarding = false;
  failAutomod = true;
  const second = await rejects(run('--redesign', '--apply', '--delete-old'));
  assert.match(second, /Löschen verweigert, nichts gelöscht\. AutoMod-Regeln nicht lesbar .*Server verwalten/);
  assert.deepEqual(alive(s, oldIds), oldIds);

  failAutomod = false;
  await run('--redesign', '--apply', '--delete-old');
  assert.deepEqual(alive(s, oldIds), [], 'both readable: deletion runs');

  // An onboarding channel called "team" stays visible: a new #team is created instead.
  const ob = fakeDiscord({ channels: [{ id: '931', name: 'team', type: 0, position: 0 }] });
  ob.s.onboarding = { default_channel_ids: [], prompts: [{ title: 'Interessen', options: [{ channel_ids: ['931'] }] }] };
  const out = await (await harness(ob, tmp()))('--redesign', '--apply', '--delete-old');
  assert.equal(ob.s.channels.find((c) => c.id === '931').name, 'team');
  assert.deepEqual(ob.s.channels.find((c) => c.id === '931').permission_overwrites, []);
  assert.notEqual(byName(ob.s, '🛡️・team')[0].id, '931');
  assert.match(out, /bleibt: #team .*\(im Onboarding verwendet \(„Interessen"\)\)/);
});

test('a journal from another guild aborts', async () => {
  const fake = fakeDiscord();
  const dir = tmp();
  writeFileSync(join(dir, 'applied.json'), JSON.stringify({ guild: '42' }));
  const run = await harness(fake, dir);
  await assert.rejects(run('--redesign'), /gehört zu Guild 42/);
});
