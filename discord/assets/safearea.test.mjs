// node --test discord/assets/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSafeArea } from './src/safearea.mjs';
import { SAFE } from './src/scenes.mjs';

test('banner: the old layout is rejected, the band is enforced', () => {
  // Previous banner: mark 350 wide at y 145-395, watermark at y 388-558.
  const old = { mark: { x: 75, y: 145, w: 350, h: 250 }, watermark: { x: 724, y: 388, w: 238, h: 170 }, text: { x: 520, y: 233, w: 360, h: 75 } };
  const p = checkSafeArea(old, SAFE.banner);
  assert.ok(p.some((s) => s.startsWith('mark')));
  assert.ok(p.some((s) => s.startsWith('watermark')));
});

test('icon: corners outside the circle are rejected', () => {
  assert.deepEqual(checkSafeArea({ mark: { x: 81, y: 137, w: 350, h: 250 } }, SAFE.icon), []);
  assert.equal(checkSafeArea({ mark: { x: 0, y: 0, w: 512, h: 512 } }, SAFE.icon).length, 1);
});

test('splash: the left column stays free and overlaps are reported', () => {
  assert.equal(checkSafeArea({ mark: { x: 230, y: 400, w: 380, h: 270 }, watermark: { x: 1500, y: 800, w: 300, h: 200 }, text: { x: 1000, y: 700, w: 100, h: 30 } }, SAFE.splash).length, 1);
  const p = checkSafeArea({ mark: { x: 900, y: 400, w: 380, h: 270 }, watermark: { x: 1000, y: 500, w: 300, h: 200 }, text: { x: 1000, y: 700, w: 100, h: 30 } }, SAFE.splash);
  assert.ok(p.some((s) => /überlappen/.test(s)));
});

test('missing measurement is a problem, not a pass', () => {
  assert.deepEqual(checkSafeArea({}, { check: ['mark'] }), ['mark: nicht gefunden']);
});
