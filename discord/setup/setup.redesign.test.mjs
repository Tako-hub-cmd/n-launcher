// setup.mjs --redesign against an in-memory Discord: plan, apply, re-apply, --delete-old,
// low boost, 429 and a failed step. No network. node --test discord/setup/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeDiscord, harness, GUILD } from './fake-discord.mjs';
import { STRUCTURE_CHANNELS, STRUCTURE, overwritesFor, plainName, matchStructure, planOld, findByFooter, P } from './redesign.mjs';
import { parseArgs } from './lib.mjs';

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
      { id: '409', name: 'Lounge', type: 2, position: 0, parent_id: '408', bitrate: 64000, user_limit: 0 },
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

// --- pure helpers ---------------------------------------------------------------------

test('parseArgs: --redesign categories, values, --delete-old only with --redesign', () => {
  const a = parseArgs(['--redesign', '--keep', 'memes,410', '--download-url=https://x.example/a.exe', '--apply']);
  assert.deepEqual([...a.cats], ['delete', 'roles', 'emojis', 'stickers', 'channels', 'images', 'posts']);
  assert.deepEqual(a.keep, ['memes', '410']);
  assert.equal(a.downloadUrl, 'https://x.example/a.exe');
  assert.equal(a.deleteOld, false);
  assert.deepEqual([...parseArgs(['--redesign', '--only', 'channels,posts']).cats], ['channels', 'posts']);
  assert.throws(() => parseArgs(['--redesign', '--only', 'topics']), /--only erwartet/);
  assert.throws(() => parseArgs(['--delete-old', '--apply']), /nur zusammen mit --redesign/);
  assert.throws(() => parseArgs(['--redesign', '--download-url']), /braucht einen Wert/);
  assert.throws(() => parseArgs(['--redesign', '--delete-olds']), /Unbekannter Schalter/);
  assert.ok(parseArgs(['--rollback']).cats.has('channels'));
});

test('plainName strips emoji prefixes and umlauts', () => {
  assert.equal(plainName('📣・ankündigungen'), 'ankuendigungen');
  assert.equal(plainName('📮・vorschläge'), 'vorschlaege');
  assert.equal(plainName('┃faq'), 'faq');
  assert.equal(plainName('--regeln--'), 'regeln');
  assert.equal(plainName('Mod Log'), 'mod-log');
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
  assert.ok(bits(get(chat, 'E'), 'deny') & P.VIEW_CHANNEL);
  assert.ok(bits(get(chat, 'K'), 'allow') & P.SEND_MESSAGES);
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
  assert.equal(m.byKey.log.id, '6', 'community-updates channel becomes #log');
  assert.equal(m.byKey.willkommen.id, '7');
  const old = planOld(chans, m, { guild, keep: ['general'] });
  assert.deepEqual(old.remove.map((c) => c.id), ['4', '8'], 'forum #tickets cannot become a text channel; category last');
  assert.deepEqual(old.stay.map((x) => x.ch.id), ['3']);
  // Two equally good candidates: none is taken.
  const two = matchStructure([{ id: '1', name: 'faq', type: 0 }, { id: '2', name: '❓・faq', type: 0 }], {});
  assert.equal(two.byKey.faq, null);
  assert.match(two.notes.join(), /mehrere Kandidaten/);
  // Required channels are never on the delete list, even unmatched.
  const req = planOld([{ id: '9', name: 'x-rules', type: 0, position: 0 }], { used: new Set() }, { guild: { rules_channel_id: '9' } });
  assert.deepEqual([req.remove.length, req.stay[0].why], [0, 'Regelkanal der Community, von Discord benötigt']);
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
  assert.match(plan, /WIRD GELÖSCHT — 4 alte Kanäle und Kategorien.*nur mit --apply --delete-old/);
  assert.match(plan, /Nachrichten lassen sich NICHT sichern/);
  assert.match(plan, /–\s+#offtopic \(Text, 3 Nachrichten\)\s+\(bleibt: ohne --delete-old wird nichts gelöscht\)/);
  assert.match(plan, /–\s+#Lounge \(Sprachkanal, in VOICE\)/);
  assert.match(plan, /–\s+Kategorie VOICE/);
  assert.match(plan, /bleibt: #begruessung .*Systemnachrichten-Kanal, von Discord benötigt/);
  assert.match(plan, /bleibt: Kategorie INFO .*enthält #begruessung/);
  assert.match(plan, /Hinweis: #moderator-only ist der Community-Updates-Kanal und wird zu 📋・log/);
  assert.match(plan, /○\s+Rolle Kunde anlegen\s+\(Farbe #F2F2F4, getrennt angezeigt, Icon role_kunde\.png\)/);
  assert.match(plan, /bleibt: Rolle Member\s+\(nicht im Vorschlag, wird nie gelöscht\)/);
  assert.match(plan, /○\s+Kanal #faq → ❓・faq übernehmen\s+\(ändert: Name, Thema, Kategorie, Position, Rechte · Text in HILFE/);
  assert.match(plan, /○\s+Kanal 💬・chat|Kanal #general → 💬・chat übernehmen/);
  assert.match(plan, /○\s+Kanal 🛡️・team anlegen\s+\(Text in TEAM · @everyone — · Kunde — · Team schreiben · Admin verwalten\)/);
  assert.match(plan, /Beitrag faq in ❓・faq\s+\(1 Nachricht\(en\): 1 bearbeiten \(alter Textbeitrag wird ersetzt\)/);
  assert.match(plan, /Beitrag tickets in 🎫・tickets\s+\(.*Knöpfe: ticket:open/);
  assert.match(plan, /Warnung: #download wird nicht gepostet: Download-Adresse fehlt/);
  assert.match(plan, /–\s+Beitrag download in 💾・download\s+\(NICHT GEPOSTET/);

  const withDelete = await run('--redesign', '--delete-old');
  assert.deepEqual(writes(fake.s.calls), [], 'a plan with --delete-old must only read as well');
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
    assert.equal(found[0].parent_id, byName(s, ch.category)[0].id, `${ch.name} in ${ch.category}`);
  }
  assert.equal(byName(s, '❓・faq')[0].id, '403', '#faq reused, ID kept');
  assert.equal(byName(s, '🎫・tickets')[0].id, '404', '#tickets reused: the worker keeps its TICKET_CHANNEL_ID');
  assert.equal(byName(s, '💬・chat')[0].id, '405', '#general becomes #chat');
  assert.equal(byName(s, '📕・regeln')[0].id, '402');
  assert.equal(byName(s, '📣・ankündigungen')[0].type, 5);
  assert.equal(byName(s, '📮・vorschläge')[0].type, 15);
  assert.match(byName(s, '❓・faq')[0].topic, /^<:nx_faq:\d+> Häufige Fragen/);

  // Roles: Kunde and Benachrichtigungen created, Admin recoloured, Member untouched.
  assert.equal(role(s, 'Kunde').color, 0xF2F2F4);
  assert.equal(role(s, 'Kunde').hoist, true);
  assert.ok(role(s, 'Kunde').icon, 'Kunde icon set at boost level 2');
  assert.ok(role(s, 'Benachrichtigungen'));
  assert.equal(role(s, 'Admin').color, 0xE8202F);
  assert.ok(role(s, 'Admin').icon);
  assert.ok(role(s, 'Member'));
  assert.equal(s.emojis.length, 36);

  // Permissions: #tickets threads only for @everyone, #chat hidden from @everyone, bot allowed everywhere.
  const ow = (name, id) => byName(s, name)[0].permission_overwrites.find((o) => o.id === id);
  assert.ok(BigInt(ow('🎫・tickets', GUILD).deny) & P.SEND_MESSAGES);
  assert.ok(BigInt(ow('🎫・tickets', GUILD).allow) & P.SEND_MESSAGES_IN_THREADS);
  assert.ok(BigInt(ow('💬・chat', GUILD).deny) & P.VIEW_CHANNEL);
  assert.ok(BigInt(ow('💬・chat', role(s, 'Kunde').id).allow) & P.SEND_MESSAGES);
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

  // #download refused without a URL, everything else ran.
  assert.equal(posted('💾・download').length, 0);
  assert.match(out, /–\s+Beitrag download in 💾・download\s+\(NICHT GEPOSTET: Download-Adresse fehlt/);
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
  for (const id of ['402', '406', '411', '410', '401']) assert.ok(s.channels.find((c) => c.id === id), `${id} survives`);
  assert.equal(s.channels.find((c) => c.id === '402').name, '📕・regeln', 'rules channel reused, not deleted');
  assert.equal(s.channels.find((c) => c.id === '406').name, '📋・log', 'community updates channel reused as #log');
  assert.equal(s.channels.find((c) => c.id === '411').name, 'begruessung', 'system channel kept as it is');

  const journal = JSON.parse(readFileSync(join(dir, 'applied.json'), 'utf8'));
  assert.equal(journal.deleted.length, 3);
  const backup = JSON.parse(readFileSync(join(dir, journal.deleted[0].backup), 'utf8'));
  const offtopic = backup.channels.find((c) => c.id === '407');
  assert.deepEqual([offtopic.name, offtopic.topic, offtopic.position, offtopic.permission_overwrites[0].deny], ['offtopic', 'Alles andere', 6, '2048']);
  assert.equal(backup.channels.find((c) => c.id === '409').parentName, 'VOICE');
  assert.match(backup.hinweis, /Nachrichten sind nicht gesichert/);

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
  assert.equal(byName(s, 'NEXUS').length, 1);
  const journal = JSON.parse(readFileSync(join(dir, 'applied.json'), 'utf8'));
  assert.equal(Object.keys(journal.channels).length, STRUCTURE.length + STRUCTURE_CHANNELS.length);
  assert.ok(journal.embeds.faq.messageIds.length >= 1);

  await run('--redesign', '--apply');
  for (const ch of STRUCTURE_CHANNELS) assert.equal(byName(s, ch.name).length, 1, ch.name);
  const tickets = s.messages[byName(s, '🎫・tickets')[0].id];
  assert.equal(tickets.length, 1);
  for (const name of ['📌・willkommen', '❓・faq', '📈・status']) assert.equal(s.messages[byName(s, name)[0].id].length, 1, name);
});

test('a journal from another guild aborts', async () => {
  const fake = fakeDiscord();
  const dir = tmp();
  writeFileSync(join(dir, 'applied.json'), JSON.stringify({ guild: '42' }));
  const run = await harness(fake, dir);
  await assert.rejects(run('--redesign'), /gehört zu Guild 42/);
});
