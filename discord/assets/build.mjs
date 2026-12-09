// Builds all Nexus server assets: node discord/assets/build.mjs
// Renders through the installed Microsoft Edge (Playwright channel "msedge").
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { makeGlyphs, makeEmblems, EMOJI, EMBLEMS, LOGO_EMOJI } from './src/glyphs.mjs';
import { serverIcon, banner, splash, gridIcon, stickers, logoEmoji, footerIcon, thumbnail, postHeader, HEADERS, SAFE } from './src/scenes.mjs';
import { checkSafeArea } from './src/safearea.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, 'export');

// Discord: emoji and role icon 256 KB, sticker 512 KB. Brand images and post headers are
// message attachments (limit far higher); 512 KB keeps posts light.
const LIMITS = { emoji: 256 * 1024, role: 256 * 1024, sticker: 512 * 1024, brand: 512 * 1024 };

const jobs = [];
const add = (rel, w, h, markup, limit, safe) => jobs.push({ rel, w, h, markup, limit, safe });

add('server/icon.png', 512, 512, serverIcon(), null, SAFE.icon);
add('server/banner.png', 960, 540, banner(), null, SAFE.banner);
add('server/splash.png', 1920, 1080, splash(), null, SAFE.splash);

const g = makeGlyphs(2);
for (const name of EMOJI) add(`emoji/nx_${name}.png`, 128, 128, gridIcon(128, g[name]), LIMITS.emoji);
add(`emoji/nx_${LOGO_EMOJI}.png`, 128, 128, logoEmoji(128), LIMITS.emoji);
// Role emblems (redesign): filled silhouettes at 128 px, Discord's minimum is 64.
const em = makeEmblems();
for (const role of EMBLEMS) add(`roles/role_${role}.png`, 128, 128, gridIcon(128, em[role]), LIMITS.role);
for (const [name, markup] of Object.entries(stickers())) add(`stickers/${name}.png`, 320, 320, markup, LIMITS.sticker);
// Embed pieces (redesign): footer icon, thumbnail, one header per pinned post.
add('brand/footer.png', 128, 128, footerIcon(128), LIMITS.brand);
add('brand/thumb.png', 256, 256, thumbnail(256), LIMITS.brand);
for (const [key, title] of Object.entries(HEADERS)) add(`headers/${key}.png`, 1200, 300, postHeader(title), LIMITS.brand, SAFE.header);

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage({ deviceScaleFactor: 1 });

// Boxes of every [data-safe] element in image pixels. Text uses the ink box (cap height),
// not the font's line box, so descender space does not count as a collision.
async function measureSafe() {
  return page.evaluate(() => {
    const out = {};
    for (const el of document.querySelectorAll('[data-safe]')) {
      const key = el.getAttribute('data-safe');
      const b = el.getBBox();
      if (el.tagName === 'text') {
        const cs = getComputedStyle(el);
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const m = ctx.measureText(el.textContent);
        const base = parseFloat(el.getAttribute('y'));
        out[key] = { x: b.x, y: base - m.actualBoundingBoxAscent, w: b.width, h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent };
      } else {
        out[key] = { x: b.x, y: b.y, w: b.width, h: b.height };
      }
    }
    return out;
  });
}

// Edge's rasteriser is not bit-stable; a file whose pixels differ by at most 2 levels is kept.
async function samePixels(a, b) {
  return page.evaluate(async ([a, b]) => {
    const load = (src) => new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = src; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return false;
    const px = (img) => {
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data;
    };
    const da = px(ia), db = px(ib);
    for (let i = 0; i < da.length; i++) if (Math.abs(da[i] - db[i]) > 2) return false;
    return true;
  }, [a, b].map((buf) => `data:image/png;base64,${buf.toString('base64')}`));
}

let failed = false;
for (const j of jobs) {
  const png = join(OUT, j.rel);
  const svgFile = join(OUT, 'svg', j.rel.replace(/\.png$/, '.svg'));
  await mkdir(dirname(svgFile), { recursive: true });
  await writeFile(svgFile, j.markup);
  await page.setViewportSize({ width: j.w, height: j.h });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${j.markup}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  if (j.safe) {
    const problems = checkSafeArea(await measureSafe(), j.safe);
    if (problems.length) {
      failed = true;
      console.log(`E_SAFE_AREA ${j.rel}\n${problems.map((p) => `  ${p}`).join('\n')}`);
      continue;
    }
  }
  const buf = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: j.w, height: j.h } });
  const unchanged = existsSync(png) && await samePixels(buf, await readFile(png));
  if (!unchanged) { await mkdir(dirname(png), { recursive: true }); await writeFile(png, buf); }
  const size = unchanged ? (await readFile(png)).length : buf.length;
  const over = j.limit && size > j.limit;
  if (over) failed = true;
  console.log(`${over ? 'OVER' : 'ok  '} ${j.rel.padEnd(30)} ${j.w}x${j.h} ${(size / 1024).toFixed(1).padStart(6)} KB${unchanged ? '  unverändert' : ''}`);
}
if (failed) { console.error('Build abgebrochen: Grenzen oder sichtbare Bereiche verletzt.'); await browser.close(); process.exit(1); }

// Preview: every emoji at Discord's inline size on both dark surfaces, plus a
// mock FAQ list and channel list to judge rhythm at real size.
const emo = (n, px) => `<img src="../emoji/nx_${n}.png" width="${px}" height="${px}" style="vertical-align:-5px">`;
const row = (bg, px) => `<div style="background:${bg};padding:10px 14px;display:flex;gap:10px;align-items:center">`
  + [...EMOJI, LOGO_EMOJI].map((n) => emo(n, px)).join('') + '</div>';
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
 <div style="width:240px;height:60px;overflow:hidden"><img src="../server/banner.png" width="240" style="margin-top:-37.5px"></div>
 ${EMBLEMS.map((r) => `<span><img src="../roles/role_${r}.png" width="18" style="vertical-align:-4px"> ${r}</span>`).join('')}
</div></body></html>`;

// Display preview: each server image at the size and crop Discord actually shows.
const [bx0, by0, bx1, by1] = SAFE.banner.rect;
const [sx0] = SAFE.splash.rect;
const label = (t) => `<div style="color:#949BA4;font:12px 'Segoe UI';margin:14px 0 6px">${t}</div>`;
const displayHtml = `<!doctype html><html><body style="margin:0;padding:6px 16px 16px;background:#1E1F22;width:968px">
${label('Server-Icon 32 px und 48 px, Kreis, auf beiden dunklen Flächen')}
<div style="display:flex;gap:14px;align-items:center">
 ${['#1E1F22', '#2B2D31', '#313338'].map((bg) => `<div style="background:${bg};padding:10px;display:flex;gap:10px;align-items:center">
   <img src="../server/icon.png" width="32" height="32" style="border-radius:50%"><img src="../server/icon.png" width="48" height="48" style="border-radius:50%"></div>`).join('')}
</div>
${label(`Banner im Beschnitt 960×240 (y ${by0}–${by1} des Originals)`)}
<div style="width:960px;height:240px;overflow:hidden;position:relative"><img src="../server/banner.png" width="960" style="position:absolute;top:-${by0}px;left:0"></div>
${label('Banner-Original, sichtbares Band markiert')}
<div style="position:relative;width:480px;height:270px"><img src="../server/banner.png" width="480">
 <div style="position:absolute;left:${bx0 / 2}px;top:${by0 / 2}px;width:${(bx1 - bx0) / 2}px;height:${(by1 - by0) / 2}px;outline:1px dashed #8A8A93"></div></div>
${label(`Einladungs-Hintergrund 640×360, linke Spalte (x < ${sx0}) gehört dem Textblock`)}
<div style="position:relative;width:640px;height:360px"><img src="../server/splash.png" width="640">
 <div style="position:absolute;left:0;top:0;width:${sx0 / 3}px;height:360px;background:rgba(30,31,34,.72);color:#DBDEE1;font:12px 'Segoe UI';padding:150px 0 0 16px;box-sizing:border-box">Server-Icon<br>Nexus<br>Du wurdest eingeladen</div></div>
${label('Einladungs-Hintergrund 640×200, mittlerer Streifen')}
<div style="width:640px;height:200px;overflow:hidden;position:relative"><img src="../server/splash.png" width="640" style="position:absolute;top:-80px;left:0"></div>
</body></html>`;

for (const [name, html, w] of [['preview', previewHtml, 900], ['display', displayHtml, 1000]]) {
  const file = join(OUT, 'preview', `${name}.html`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, html);
  await page.setViewportSize({ width: w, height: 600 });
  await page.goto('file:///' + file.replace(/\\/g, '/'));
  await page.screenshot({ path: join(OUT, 'preview', `${name}.png`), fullPage: true });
}

await browser.close();
