// node --test discord/setup/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  emojiForChannel, topicWith, emojiTag, chunkBlocks, slotPlan, readPngSize, checkAsset,
  validateAssets, AssetError, resolveChannel, auditReason, isRetryableStatus, parseArgs,
  RELEASE_CHANNEL_ID, MESSAGE_LIMIT, EMOJI_NAMES, isIdempotent, readDevVar, createOnce, markChunks, readMarker, findMarked,
} from './lib.mjs';
import { buildPost, POSTS } from './content.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPORT = join(HERE, '..', 'assets', 'export');
const contract = JSON.parse(readFileSync(join(HERE, '..', '..', 'loader', 'api', 'contract.json'), 'utf8'));

function fakePng(width, height, totalBytes = 64) {
  const buf = Buffer.alloc(Math.max(totalBytes, 24));
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test('emojiForChannel maps channel names to one fixed emoji', () => {
  const cases = {
    'regeln': 'nx_rules', '📜-regeln': 'nx_rules', 'faq': 'nx_faq', 'fehlercodes': 'nx_fail',
    'error-logs': 'nx_log', 'logs': 'nx_log', 'status': 'nx_status', 'updates': 'nx_changelog',
    'download': 'nx_download', 'tickets': 'nx_ticket', 'support': 'nx_support', 'einlösen': 'nx_key',
    'lizenz': 'nx_licence', 'loader': 'nx_loader', 'firmware': 'nx_firmware', 'hardware': 'nx_dma',
    'ankündigungen': 'nx_info', 'general': null, 'mod-log': null,
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(emojiForChannel({ id: '1', name }), want, name);
  assert.equal(emojiForChannel({ id: RELEASE_CHANNEL_ID, name: 'irgendwas' }), 'nx_changelog');
});

test('topicWith replaces a leading nx_ emoji instead of stacking a second one', () => {
  assert.equal(topicWith('<:nx_faq:9> Alte Fragen', '<:nx_faq:10>'), '<:nx_faq:10> Alte Fragen');
  assert.equal(topicWith(':nx_faq: Alte Fragen', '<:nx_faq:10>'), '<:nx_faq:10> Alte Fragen');
  assert.equal(topicWith('Alles zur Lizenz', '<:nx_licence:1>'), '<:nx_licence:1> Alles zur Lizenz');
  assert.equal(topicWith(null, '<:nx_faq:1>'), '<:nx_faq:1>');
  const once = topicWith('Text', '<:nx_faq:1>');
  assert.equal(topicWith(once, '<:nx_faq:1>'), once);
  assert.equal(topicWith('x'.repeat(2000), '<:nx_faq:1>').length, 1024);
});

test('emojiTag never falls back to a dead shortcode', () => {
  const map = new Map([['nx_ok', '42']]);
  assert.equal(emojiTag('nx_ok', map), '<:nx_ok:42>');
  assert.equal(emojiTag('nx_rules', map), null);
});

test('chunkBlocks respects the 1900 limit and never splits a block', () => {
  const header = 'H'.repeat(100);
  const exact = 'a'.repeat(MESSAGE_LIMIT - header.length - 1);
  assert.deepEqual(chunkBlocks(header, [exact]), [`${header}\n${exact}`]);
  assert.equal(chunkBlocks(header, [exact + 'a']).length, 2);

  const blocks = Array.from({ length: 60 }, (_, i) => `block-${i}-` + 'x'.repeat(80));
  const chunks = chunkBlocks(header, blocks);
  assert.ok(chunks.every((c) => c.length <= MESSAGE_LIMIT));
  assert.equal(chunks.join('\n'), [header, ...blocks].join('\n'));
  assert.throws(() => chunkBlocks(header, ['y'.repeat(MESSAGE_LIMIT + 1)]));
});

test('slotPlan skips existing names and stops at the slot limit', () => {
  const p = slotPlan(['a', 'b', 'c', 'd'], new Set(['b']), 48, 50);
  assert.deepEqual(p, { exists: ['b'], create: ['a', 'c'], noSlot: ['d'] });
  assert.deepEqual(slotPlan(['a'], new Set(), 50, 50).noSlot, ['a']);
  assert.deepEqual(slotPlan(['a', 'b'], new Set(['a', 'b']), 50, 50).create, []);
});

test('PNG header is read and checked against Discord limits', () => {
  assert.deepEqual(readPngSize(fakePng(128, 128)), { width: 128, height: 128 });
  assert.equal(readPngSize(Buffer.from('not a png at all, definitely not')), null);
  assert.deepEqual(checkAsset(fakePng(128, 128), 'emoji'), []);
  assert.match(checkAsset(fakePng(256, 256), 'emoji').join(), /höchstens 128×128/);
  assert.match(checkAsset(fakePng(128, 128, 300 * 1024), 'emoji').join(), /KB/);
  assert.match(checkAsset(fakePng(160, 160), 'sticker').join(), /genau 320×320/);
  assert.match(checkAsset(fakePng(256, 256), 'icon').join(), /mindestens 512×512/);
  assert.match(checkAsset(fakePng(960, 600), 'banner').join(), /16:9/);
});

test('validateAssets names the offending file with E_ASSET_SIZE', () => {
  const read = (rel) => (rel === 'emoji/nx_ok.png' ? fakePng(64, 32) : existsSync(join(EXPORT, rel)) ? readFileSync(join(EXPORT, rel)) : null);
  assert.throws(() => validateAssets(read), (err) => err instanceof AssetError && err.code === 'E_ASSET_SIZE' && /emoji\/nx_ok\.png/.test(err.message));
});

test('the exported assets pass validation', () => {
  validateAssets((rel) => (existsSync(join(EXPORT, rel)) ? readFileSync(join(EXPORT, rel)) : null));
});

test('resolveChannel: ID wins, exact name beats pattern, ambiguity is never guessed', () => {
  const chans = [
    { id: '1', name: 'error-logs', type: 0, position: 0 },
    { id: '2', name: 'fehlercodes', type: 0, position: 1 },
    { id: '3', name: 'error-codes-alt', type: 0, position: 2 },
  ];
  const spec = { label: '#fehlercodes', exact: ['fehlercodes'], pattern: /fehlercode|error-?codes?/ };
  assert.equal(resolveChannel(chans, spec).channel.id, '2');
  assert.equal(resolveChannel(chans, { ...spec, envId: '3' }).channel.id, '3');
  assert.throws(() => resolveChannel(chans, { ...spec, envId: '99' }));
  const noExact = resolveChannel(chans, { ...spec, exact: [] });
  assert.equal(noExact.channel, null);
  assert.match(noExact.how, /mehrdeutig/);
});

test('resolveChannel: an ID must point to a channel the bot can post into', () => {
  const chans = [
    { id: '1', name: 'news', type: 5, position: 0 },
    { id: '2', name: 'fehlercodes', type: 15, position: 1 },
    { id: '3', name: 'Info', type: 4, position: 2 },
  ];
  const spec = { label: '#fehlercodes', exact: ['fehlercodes'], pattern: /fehlercode/ };
  assert.equal(resolveChannel(chans, { ...spec, envId: '1' }).channel.id, '1', 'announcement channels accept messages');
  assert.throws(() => resolveChannel(chans, { ...spec, envId: '2' }), /Forum, dort kann der Bot nicht posten/);
  assert.throws(() => resolveChannel(chans, { ...spec, envId: '3' }), /Kategorie/);
  assert.equal(resolveChannel(chans, spec).channel, null, 'name path filters the same way');
});

test('readDevVar reads one key from a wrangler .dev.vars file', () => {
  const file = '# lokal\nOTHER=x\nDISCORD_BOT_TOKEN = "abc.def"\r\nEMPTY=\n';
  assert.equal(readDevVar(file, 'DISCORD_BOT_TOKEN'), 'abc.def');
  assert.equal(readDevVar(file, 'OTHER'), 'x');
  assert.equal(readDevVar(file, 'EMPTY'), null);
  assert.equal(readDevVar(file, 'MISSING'), null);
  assert.equal(readDevVar(undefined, 'X'), null);
});

test('only POST is treated as non-idempotent', () => {
  assert.ok(!isIdempotent('POST'));
  for (const m of ['GET', 'PATCH', 'PUT', 'DELETE']) assert.ok(isIdempotent(m));
});

test('createOnce looks before posting again after an uncertain failure', async () => {
  const uncertain = () => Object.assign(new Error('502'), { uncertain: true });
  let posts = 0;
  // Created on the server, response lost: found by lookup, no second POST.
  assert.deepEqual(await createOnce(async () => { posts++; throw uncertain(); }, async () => ({ id: '7' })), { id: '7' });
  assert.equal(posts, 1);
  // Not created: posted again.
  posts = 0;
  const r = await createOnce(async () => { if (++posts === 1) throw uncertain(); return { id: '8' }; }, async () => undefined);
  assert.deepEqual([r, posts], [{ id: '8' }, 2]);
  // Certain errors (4xx) are not retried.
  posts = 0;
  await assert.rejects(createOnce(async () => { posts++; throw new Error('400'); }, async () => ({ id: 'x' })), /400/);
  assert.equal(posts, 1);
});

test('markers: posts find their own messages, never a neighbour', () => {
  const chunks = markChunks('faq', ['A', 'B']);
  assert.deepEqual(chunks, ['A\n-# faq 1/2', 'B\n-# faq 2/2']);
  assert.deepEqual(readMarker(chunks[1]), { key: 'faq', index: 1, total: 2 });
  assert.equal(readMarker('Release 1.2\n-# Hinweis'), null);
  const msgs = [
    { id: '10', author: { id: 'bot' }, content: chunks[0] },
    { id: '11', author: { id: 'bot' }, content: 'Release 1.2 ist da.' },
    { id: '12', author: { id: 'bot' }, content: 'Regeln\n-# regeln 1/1' },
    { id: '13', author: { id: 'other' }, content: chunks[1] },
    { id: '14', author: { id: 'bot' }, content: chunks[1] },
    { id: '15', author: { id: 'bot' }, content: chunks[1] },
  ];
  assert.deepEqual(findMarked(msgs, 'bot', 'faq'), ['10', '14']);
  const holed = findMarked(msgs.filter((m) => m.id !== '10'), 'bot', 'faq');
  assert.deepEqual([holed.length, holed[0], holed[1]], [2, undefined, '14'], 'missing chunk 1 stays a hole to be posted');
});

test('audit reason is URL-encoded, only 5xx gateway errors are retried', () => {
  assert.equal(auditReason('Nexus Server-Setup ä'), 'Nexus%20Server-Setup%20%C3%A4');
  for (const s of [500, 502, 503, 504]) assert.ok(isRetryableStatus(s));
  for (const s of [400, 401, 403, 404]) assert.ok(!isRetryableStatus(s));
});

test('parseArgs: --only narrows, posts need --post, rollback covers all', () => {
  assert.deepEqual([...parseArgs(['--only', 'emojis,topics']).cats], ['emojis', 'topics']);
  assert.deepEqual([...parseArgs(['--only=posts']).cats], ['posts']);
  assert.ok(!parseArgs([]).cats.has('posts'));
  assert.ok(parseArgs(['--post']).cats.has('posts'));
  assert.ok(parseArgs(['--rollback']).cats.has('posts'));
  assert.throws(() => parseArgs(['--only', 'bogus']));
});

// #fehlercodes is built from contract.json; the launcher shows src/main/errors.ts, a hand
// copy. Both must say the same thing.
test('launcher error table matches contract.json word for word', () => {
  const ts = readFileSync(join(HERE, '..', '..', 'src', 'main', 'errors.ts'), 'utf8');
  const row = /^\s*(E_[A-Z_]+):\s*\{\s*message:\s*'([^']*)',\s*recommendation:\s*'([^']*)'\s*\}/gm;
  const launcher = Object.fromEntries([...ts.matchAll(row)].map(([, code, message, recommendation]) => [code, { message, recommendation }]));
  for (const [code, e] of Object.entries(contract.error_codes)) {
    assert.deepEqual(launcher[code], { message: e.message, recommendation: e.recommendation }, code);
  }
});

test('posts: every code listed once, entries have cause and action, chunks fit', () => {
  const ctx = { tag: (n) => `<:${n}:123456789012345678>`, channel: (k) => `<#${k}>` };
  for (const key of Object.keys(POSTS)) {
    for (const chunk of buildPost(key, contract, ctx)) assert.ok(chunk.length <= MESSAGE_LIMIT, key);
    for (const chunk of markChunks(key, buildPost(key, contract, ctx))) assert.ok(chunk.length <= 2000, `${key} with marker`);
  }
  const errors = buildPost('fehlercodes', contract, ctx).join('\n');
  for (const code of Object.keys(contract.error_codes)) {
    const n = errors.split(`\`${code}\``).length - 1;
    assert.equal(n, code === 'E_NOT_IMPLEMENTED' ? 0 : 1, code);
  }
  const faq = buildPost('faq', contract, ctx).join('\n');
  const entries = faq.split('<:nx_arrow:').length - 1;
  assert.equal(faq.split('\nUrsache: ').length - 1, entries);
  assert.equal(faq.split('\nTun: ').length - 1, entries);
  assert.ok(!/undefined/.test(faq + buildPost('regeln', contract, ctx).join('')));
});

test('emoji names are valid Discord names', () => {
  for (const n of EMOJI_NAMES) assert.match(n, /^[a-z_]{2,32}$/);
});
