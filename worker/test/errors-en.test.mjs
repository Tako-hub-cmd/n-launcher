// worker/src/lib/errors-en.ts: one English text per error code of loader/api/contract.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModule } from './harness.mjs';

const CONTRACT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'loader', 'api', 'contract.json');

test('ERRORS_EN has exactly the codes of contract.json, each with an English message and recommendation', async () => {
  const contract = JSON.parse(readFileSync(CONTRACT, 'utf8'));
  const { ERRORS_EN, errorText } = await loadModule('src/lib/errors-en.ts');
  const codes = Object.keys(contract.error_codes).sort();
  assert.deepEqual(Object.keys(ERRORS_EN).sort(), codes, 'no missing and no unknown codes');
  for (const code of codes) {
    const e = ERRORS_EN[code];
    assert.deepEqual(Object.keys(e).sort(), ['message', 'recommendation'], code);
    for (const text of [e.message, e.recommendation]) {
      assert.ok(text.trim().length > 0, code);
      assert.doesNotMatch(text, /[äöüÄÖÜß]/, `${code}: no German umlauts`);
      assert.notEqual(text, contract.error_codes[code].message, `${code}: not the German text`);
    }
    assert.equal(errorText(code), e.message);
  }
});

test('the Discord-facing texts use US spelling "license"', async () => {
  const { ERRORS_EN } = await loadModule('src/lib/errors-en.ts');
  const texts = Object.values(ERRORS_EN).flatMap(e => [e.message, e.recommendation]).join('\n');
  assert.doesNotMatch(texts, /licence/i);
  assert.match(ERRORS_EN.E_LICENCE_REVOKED.message, /license/);
});
