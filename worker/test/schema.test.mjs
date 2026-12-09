// Schema and D1 stand-in checks. Run: node --test worker/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv } from './harness.mjs';

test('schema creates licence tables', async () => {
  const env = createEnv();
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const names = results.map(r => r.name);
  for (const t of ['licence_keys', 'licences', 'tickets', 'hwid_resets', 'users', 'sessions']) {
    assert.ok(names.includes(t), `missing table ${t}`);
  }
});

test('one open ticket per user and kind', async () => {
  const env = createEnv();
  const ins = () => env.DB.prepare(
    'INSERT INTO tickets (discord_id, kind, source, created_at) VALUES (?, ?, ?, ?)',
  ).bind('42', 'lizenz', 'discord', 1).run();
  await ins();
  await assert.rejects(ins());
  await env.DB.prepare('UPDATE tickets SET closed_at = 1 WHERE discord_id = ?').bind('42').run();
  await ins();
});

test('batch rolls back on error', async () => {
  const env = createEnv();
  const good = env.DB.prepare('INSERT INTO invites (code) VALUES (?)').bind('abc');
  const bad = env.DB.prepare('INSERT INTO no_such_table VALUES (1)');
  await assert.rejects(env.DB.batch([good, bad]));
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM invites').first();
  assert.equal(row.n, 0);
});
