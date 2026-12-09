// node --test discord/design/
// Checks every proposed post against Discord's message limits, after resolving placeholders
// with worst-case lengths (20-digit IDs), and checks that every emoji, asset, channel and role
// a post uses exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POSTS, CONTRACT, HIDDEN_CODES, ERRORS_EN, resolvePost, placeholders, embedChars, TEMPLATES } from './embeds.mjs';
import { CHANNELS, ROLES } from './structure.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPORT = join(HERE, '..', 'assets', 'export');
const ID = '9'.repeat(20);

const WORST_VAR = {
  user: `<@${ID}>`, thread: `<#${ID}>`, note: 'n'.repeat(200), version: '10.10.10', released: '9999999999',
  size: '999,9 MB', sha256: 'f'.repeat(64), download_url: `https://example.invalid/${'d'.repeat(80)}.exe`,
  checked: '9999999999', since: '9999999999', next_update: '9999999999', expires: '9999999999', redeemed: '9999999999',
  now_iso: '2026-12-09T12:00:00.000Z',
};
const ctx = {
  emoji: (n) => `<:${n}:${ID}>`,
  channel: () => `<#${ID}>`,
  role: () => `<@&${ID}>`,
  channelUrl: () => `https://discord.com/channels/${ID}/${ID}`,
  asset: (p) => `attachment://${basename(p)}`,
  var: (n) => WORST_VAR[n] ?? (n.startsWith('price_') ? 'x'.repeat(16) : 'v'.repeat(40)),
};

const LIMIT = { content: 2000, embeds: 10, total: 6000, title: 256, description: 4096, fields: 25, fieldName: 256, fieldValue: 1024, footer: 2048, author: 256, rows: 5, buttons: 5, label: 80, customId: 100 };

function checkMessage(m, where) {
  const p = [];
  const embeds = m.embeds ?? [];
  if (!embeds.length && !m.content) p.push(`${where}: leer`);
  if ((m.content ?? '').length > LIMIT.content) p.push(`${where}: content ${m.content.length} > ${LIMIT.content}`);
  if (embeds.length > LIMIT.embeds) p.push(`${where}: ${embeds.length} Embeds > ${LIMIT.embeds}`);
  const total = embeds.reduce((s, e) => s + embedChars(e), 0);
  if (total > LIMIT.total) p.push(`${where}: ${total} Zeichen > ${LIMIT.total}`);
  embeds.forEach((e, i) => {
    const w = `${where} Embed ${i + 1}`;
    if ((e.title ?? '').length > LIMIT.title) p.push(`${w}: Titel ${e.title.length}`);
    if ((e.description ?? '').length > LIMIT.description) p.push(`${w}: Beschreibung ${e.description.length}`);
    if ((e.fields ?? []).length > LIMIT.fields) p.push(`${w}: ${e.fields.length} Felder`);
    for (const f of e.fields ?? []) {
      if (!f.name || f.name.length > LIMIT.fieldName) p.push(`${w}: Feldname ${f.name?.length}`);
      if (!f.value || f.value.length > LIMIT.fieldValue) p.push(`${w}: Feld „${f.name}" Wert ${f.value?.length}`);
    }
    if ((e.footer?.text ?? '').length > LIMIT.footer) p.push(`${w}: Footer`);
    if ((e.author?.name ?? '').length > LIMIT.author) p.push(`${w}: Author`);
    if (!Number.isInteger(e.color) || e.color < 0 || e.color > 0xFFFFFF) p.push(`${w}: Farbe ${e.color}`);
    if (!e.title && !e.description && !e.fields?.length) p.push(`${w}: ohne Inhalt`);
  });
  const rows = m.components ?? [];
  if (rows.length > LIMIT.rows) p.push(`${where}: ${rows.length} Zeilen`);
  const ids = new Set();
  for (const r of rows) {
    if (r.type !== 1) p.push(`${where}: Zeile ohne type 1`);
    if (r.components.length > LIMIT.buttons) p.push(`${where}: ${r.components.length} Knöpfe in einer Zeile`);
    for (const b of r.components) {
      if (b.type !== 2) p.push(`${where}: Komponente ist kein Knopf`);
      if (!b.label || b.label.length > LIMIT.label) p.push(`${where}: Beschriftung „${b.label}"`);
      if (b.style === 5) {
        if (!b.url || b.custom_id) p.push(`${where}: Link-Knopf „${b.label}" braucht url, kein custom_id`);
      } else {
        if (!b.custom_id || b.custom_id.length > LIMIT.customId || b.url) p.push(`${where}: Knopf „${b.label}" braucht custom_id ≤ 100, keine url`);
        if (ids.has(b.custom_id)) p.push(`${where}: custom_id ${b.custom_id} doppelt`);
        ids.add(b.custom_id);
      }
    }
  }
  return p;
}

for (const post of POSTS) {
  test(`${post.key}: Discord-Grenzen nach Auflösung der Platzhalter`, () => {
    const resolved = resolvePost(post.messages, ctx);
    assert.ok(resolved.length >= 1);
    const problems = resolved.flatMap((m, i) => checkMessage(m, `${post.key} Nachricht ${i + 1}`));
    assert.deepEqual(problems, []);
    assert.doesNotMatch(JSON.stringify(resolved), /\{\{/, 'unaufgelöster Platzhalter');
  });

  test(`${post.key}: Emojis, Bilder, Kanäle und Rollen existieren`, () => {
    const ph = placeholders(post.messages);
    const buttonEmojis = post.messages.flatMap((m) => (m.components ?? []).flatMap((r) => r.components.map((b) => b.emoji?.name).filter(Boolean)));
    for (const n of [...ph.emoji, ...buttonEmojis]) assert.ok(existsSync(join(EXPORT, 'emoji', `${n}.png`)), `Emoji ${n} fehlt in export/emoji`);
    const files = post.messages.flatMap((m) => m.files ?? []);
    for (const a of [...ph.asset, ...files]) assert.ok(existsSync(join(EXPORT, a)), `Bild ${a} fehlt`);
    for (const c of [...ph.channel, ...ph.url, post.channel]) assert.ok(CHANNELS[c], `Kanal ${c} nicht in structure.mjs`);
    for (const r of ph.role) assert.ok(ROLES.some((x) => x.name === r), `Rolle ${r} nicht in structure.mjs`);
  });

  test(`${post.key}: einheitlich gestaltet`, () => {
    for (const m of post.messages) {
      const last = m.embeds.at(-1);
      assert.match(last.footer?.text ?? '', /^Nexus · /, 'Footer „Nexus · Bereich" auf dem letzten Embed');
      assert.equal(last.footer.icon_url, '{{asset:brand/footer.png}}');
      for (const e of m.embeds.slice(0, -1)) assert.equal(e.footer, undefined, 'Footer nur einmal pro Nachricht');
      for (const e of m.embeds) {
        // Server emojis and mentions render only in description and field values.
        const plain = [e.title, e.author?.name, e.footer?.text, ...(e.fields ?? []).map((f) => f.name)].filter(Boolean).join('\n');
        assert.doesNotMatch(plain, /\{\{(e:|#|@)/, `Emoji oder Erwähnung in Titel, Feldname, Author oder Footer: ${plain}`);
        assert.doesNotMatch(JSON.stringify(e), /\{\{@/, 'Rollen-Erwähnung im Embed pingt nicht, gehört in content');
      }
    }
  });
}

const buttonIds = (key) => POSTS.find((p) => p.key === key).messages.flatMap((m) => (m.components ?? []).flatMap((r) => r.components.map((b) => b.custom_id)));

test('Ticket-Panel trägt den Knopf ticket:open, Ticket-Threads ticket:close', () => {
  assert.deepEqual(buttonIds('tickets'), ['ticket:open']);
  assert.ok(buttonIds('ticket-lizenz').includes('ticket:close'));
  assert.ok(buttonIds('ticket-support').includes('ticket:close'));
  assert.deepEqual(buttonIds('ticket-art'), ['ticket:kind:lizenz', 'ticket:kind:support']);
});

test('Regeln tragen den roten Knopf verify:start (Regeln akzeptieren und verifizieren)', () => {
  assert.deepEqual(buttonIds('regeln'), ['verify:start']);
  const btn = POSTS.find((p) => p.key === 'regeln').messages.at(-1).components[0].components[0];
  assert.deepEqual([btn.label, btn.style, btn.emoji], ['Accept rules & verify', 4, { name: 'nx_shield' }]);
});

test('errors.en.mjs: ein englischer Text für jeden sichtbaren Code aus contract.json, keiner zu viel', () => {
  const visible = Object.keys(CONTRACT.error_codes).filter((c) => !HIDDEN_CODES.has(c)).sort();
  assert.deepEqual(Object.keys(ERRORS_EN).sort(), visible);
  for (const [code, x] of Object.entries(ERRORS_EN)) {
    assert.ok(x.message && x.recommendation, code);
    assert.doesNotMatch(`${x.message} ${x.recommendation}`, /[äöüÄÖÜß]/, `${code}: noch deutsch`);
  }
});

test('Fehlercodes: jeder sichtbare Code aus contract.json steht genau einmal im Beitrag, mit englischem Text', () => {
  const text = JSON.stringify(POSTS.find((p) => p.key === 'fehlercodes').messages);
  for (const code of Object.keys(CONTRACT.error_codes)) {
    const n = text.split(`\`${code}\``).length - 1;
    assert.equal(n, HIDDEN_CODES.has(code) ? 0 : 1, code);
    if (!HIDDEN_CODES.has(code)) assert.ok(text.includes(ERRORS_EN[code].message), code);
  }
  assert.doesNotMatch(text, /[äöüÄÖÜß]/);
  assert.throws(() => TEMPLATES.fehlercodes({ error_codes: { E_NEW: {} } }), /no English text for E_NEW/);
});

test('Fehlercodes bleiben in den Grenzen, auch wenn contract.json doppelt so groß wird', () => {
  const big = { error_codes: Object.fromEntries(Object.entries(CONTRACT.error_codes).flatMap(([k, x]) => [[k, x], [`${k}_2`, x]])) };
  const fallback = { message: 'Not available yet.', recommendation: 'This feature is not in the current version yet.' };
  const bigTexts = Object.fromEntries(Object.keys(big.error_codes).map((k) => [k, ERRORS_EN[k.replace(/_2$/, '')] ?? fallback]));
  const msgs = resolvePost(TEMPLATES.fehlercodes(big, bigTexts), ctx);
  assert.deepEqual(msgs.flatMap((m, i) => checkMessage(m, `Nachricht ${i + 1}`)), []);
  assert.ok(msgs[0].files, 'Kopfbild nur auf der ersten Nachricht');
  assert.ok(msgs.slice(1).every((m) => !m.files));
});

test('Bilder haben Discords Maße und Größen', () => {
  const KB = 1024;
  const png = (rel) => {
    const buf = readFileSync(join(EXPORT, rel));
    assert.equal(buf.toString('ascii', 12, 16), 'IHDR', `${rel} ist keine PNG`);
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), bytes: buf.length };
  };
  const expect = (rel, ok, why) => { const p = png(rel); assert.ok(ok(p), `${rel}: ${p.w}×${p.h}, ${(p.bytes / KB).toFixed(1)} KB, verlangt ${why}`); };
  for (const f of readdirSync(join(EXPORT, 'emoji'))) expect(`emoji/${f}`, (p) => p.w === 128 && p.h === 128 && p.bytes <= 256 * KB, '128×128, ≤ 256 KB');
  for (const f of readdirSync(join(EXPORT, 'roles'))) expect(`roles/${f}`, (p) => p.w === p.h && p.w >= 64 && p.bytes <= 256 * KB, 'quadratisch ≥ 64, ≤ 256 KB');
  expect('server/icon.png', (p) => p.w === p.h && p.w >= 512, 'quadratisch ≥ 512');
  expect('server/banner.png', (p) => p.w >= 960 && Math.abs(p.w / p.h - 16 / 9) < 0.01, '≥ 960 breit, 16:9');
  expect('server/splash.png', (p) => p.w >= 1920 && Math.abs(p.w / p.h - 16 / 9) < 0.01, '≥ 1920 breit, 16:9');
  expect('brand/footer.png', (p) => p.w === p.h && p.w >= 64, 'quadratisch ≥ 64');
  expect('brand/thumb.png', (p) => p.w === p.h && p.w >= 160, 'quadratisch ≥ 160');
  for (const f of readdirSync(join(EXPORT, 'headers'))) expect(`headers/${f}`, (p) => p.w === 1200 && p.h === 300 && p.bytes <= 512 * KB, '1200×300, ≤ 512 KB');
  assert.ok(readdirSync(join(EXPORT, 'emoji')).length <= 50, 'mehr Emojis als die 50 statischen Plätze ohne Boost');
});

test('Was Mitglieder sehen, ist englisch: Beiträge, Kanal- und Rollennamen, Themen (keine Umlaute)', () => {
  const seen = [
    ...POSTS.map((p) => p.messages),
    ...Object.values(TEMPLATES).filter((t) => t !== TEMPLATES.fehlercodes).map((t) => t({ summary: 's', text: 't', todo: 'x', title: 'y' })),
    ...Object.values(CHANNELS).map((c) => [c.name, c.topic, c.category]),
    ...ROLES.map((r) => [r.name, r.purpose]),
  ];
  for (const x of seen) assert.doesNotMatch(JSON.stringify(x), /[äöüÄÖÜß]|Lizenz|Kanal|Schlüssel/, JSON.stringify(x).slice(0, 120));
});

test('Jeder Kanal mit Beitrag hat einen, jeder Beitrag einen Kanal', () => {
  for (const c of Object.values(CHANNELS)) if (c.post) assert.ok(POSTS.some((p) => p.key === c.post), `${c.key} → ${c.post}`);
});
