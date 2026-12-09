// Harness self-checks. Run: node --test worker/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, stubDiscord } from './harness.mjs';

test('stubDiscord defaults to GET for string URLs without init.method', async () => {
  const stub = stubDiscord(() => ({ status: 200, json: {} }));
  try {
    await fetch('https://discord.com/api/v10/users/1');
    assert.equal(stub.calls[0].method, 'GET');
    assert.equal(stub.calls[0].path, '/users/1');
  } finally { stub.restore(); }
});

test('overlapping batches both succeed', async () => {
  const env = createEnv();
  const mk = c => [env.DB.prepare('INSERT INTO invites (code) VALUES (?)').bind(c)];
  const res = await Promise.allSettled([env.DB.batch(mk('a')), env.DB.batch(mk('b'))]);
  assert.deepEqual(res.map(r => r.status), ['fulfilled', 'fulfilled']);
});

test('batch returns D1-shaped results including SELECT rows', async () => {
  const env = createEnv();
  const out = await env.DB.batch([
    env.DB.prepare('INSERT INTO invites (code) VALUES (?)').bind('a'),
    env.DB.prepare('SELECT code FROM invites'),
  ]);
  assert.equal(out[0].meta.changes, 1);
  assert.deepEqual(out[0].results, []);
  assert.deepEqual(out[1].results, [{ code: 'a' }]);
  assert.equal(out[1].success, true);
});
