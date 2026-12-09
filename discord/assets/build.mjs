// Builds all Nexus server assets: node discord/assets/build.mjs
// Renders through the installed Microsoft Edge (Playwright channel "msedge").
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { makeGlyphs, EMOJI } from './src/glyphs.mjs';
import { serverIcon, banner, splash, gridIcon, stickers } from './src/scenes.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, 'export');

const LIMITS = { emoji: 256 * 1024, role: 256 * 1024, sticker: 512 * 1024 };

const jobs = [];
const add = (rel, w, h, markup, limit) => jobs.push({ rel, w, h, markup, limit });

add('server/icon.png', 512, 512, serverIcon());
add('server/banner.png', 960, 540, banner());
add('server/splash.png', 1920, 1080, splash());

const g = makeGlyphs(2);
for (const name of EMOJI) add(`emoji/nx_${name}.png`, 128, 128, gridIcon(128, g[name]), LIMITS.emoji);
for (const role of ['admin', 'team', 'tester']) add(`roles/role_${role}.png`, 64, 64, gridIcon(64, g[`role_${role}`]), LIMITS.role);
for (const [name, markup] of Object.entries(stickers())) add(`stickers/${name}.png`, 320, 320, markup, LIMITS.sticker);

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function render(markup, w, h, file) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${markup}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await mkdir(dirname(file), { recursive: true });
  await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
}

let failed = false;
for (const j of jobs) {
  const png = join(OUT, j.rel);
  const svgFile = join(OUT, 'svg', j.rel.replace(/\.png$/, '.svg'));
  await mkdir(dirname(svgFile), { recursive: true });
  await writeFile(svgFile, j.markup);
  await render(j.markup, j.w, j.h, png);
  const size = (await stat(png)).size;
  const over = j.limit && size > j.limit;
  if (over) failed = true;
  console.log(`${over ? 'OVER' : 'ok  '} ${j.rel.padEnd(30)} ${j.w}x${j.h} ${(size / 1024).toFixed(1)} KB`);
}

// Preview: every emoji at Discord's inline size on both dark surfaces, plus a
// mock FAQ list and channel list to judge rhythm at real size.
const emo = (n, px) => `<img src="../emoji/nx_${n}.png" width="${px}" height="${px}" style="vertical-align:-5px">`;
const row = (bg, px) => `<div style="background:${bg};padding:10px 14px;display:flex;gap:10px;align-items:center">`
  + EMOJI.map((n) => emo(n, px)).join('') + '</div>';
const faq = ['Wie löse ich meinen Schlüssel ein?', 'Was bedeutet E_HWID_MISMATCH?', 'Firmware passt nicht – was tun?', 'Wo finde ich das Log?'];
const previewHtml = `<!doctype html><html><body style="margin:0;background:#1E1F22;font:15px 'Segoe UI',sans-serif;color:#DBDEE1;width:900px">
${row('#313338', 24)}${row('#1E1F22', 24)}${row('#313338', 22)}${row('#FFFFFF', 24)}
<div style="display:flex;background:#313338">
 <div style="width:240px;background:#2B2D31;padding:12px 8px;color:#949BA4;line-height:30px">
  ${['regeln:rules', 'faq:faq', 'fehlercodes:fail', 'status:status', 'changelog:changelog', 'download:download', 'support:support', 'tickets:ticket'].map((c) => { const [n, e] = c.split(':'); return `<div>${emo(e, 18)}&nbsp; ${n}</div>`; }).join('')}
 </div>
 <div style="padding:14px 18px;line-height:30px;flex:1">
  ${faq.map((q) => `<div>${emo('arrow', 20)}&nbsp; ${q}</div>`).join('')}
  <div style="margin-top:10px">${emo('ok', 22)}&nbsp; Lizenz aktiviert.</div>
  <div>${emo('fail', 22)}&nbsp; E_LICENCE_INVALID – Schlüssel ungültig.</div>
  <div>${emo('warn', 22)}&nbsp; Firmware-Version stimmt nicht überein.</div>
 </div>
</div>
<div style="display:flex;gap:16px;padding:14px;background:#313338;align-items:center">
 <img src="../server/icon.png" width="48" height="48" style="border-radius:50%">
 <img src="../server/banner.png" width="240">
 ${['admin', 'team', 'tester'].map((r) => `<span><img src="../roles/role_${r}.png" width="18" style="vertical-align:-4px"> ${r}</span>`).join('')}
</div></body></html>`;
const previewFile = join(OUT, 'preview', 'preview.html');
await mkdir(dirname(previewFile), { recursive: true });
await writeFile(previewFile, previewHtml);
await page.setViewportSize({ width: 900, height: 600 });
await page.goto('file:///' + previewFile.replace(/\\/g, '/'));
await page.screenshot({ path: join(OUT, 'preview', 'preview.png'), fullPage: true });

await browser.close();
if (failed) { console.error('One or more files exceed Discord limits.'); process.exit(1); }
