import { C, FONT, svg, nLogo, cutExtension, N_ASPECT, starfield, glow } from './style.mjs';
import { makeGlyphs } from './glyphs.mjs';

// Shared star seed: icon and banner use the same sky so they read as one set.
const SKY_SEED = 11;

// Mark centred on (cx, cy) at a given width; returns the args nLogo/cutExtension take.
const place = (cx, cy, width) => {
  const size = width / N_ASPECT;
  return { x: cx - width / 2, y: cy - size / 2, size };
};

// Areas Discord leaves visible. The build measures every [data-safe] element in the
// rendered image and fails with E_SAFE_AREA when one leaves its area or two collide.
//  icon:   shown as a circle down to 32 px.
//  banner: shown as a wide strip, roughly the middle band y 150-390.
//  splash: the invite page puts server icon, name and member count over the left column.
export const SAFE = {
  icon:   { circle: { cx: 256, cy: 256, r: 252 }, check: ['mark'] },
  banner: { rect: [16, 150, 944, 390], check: ['mark', 'watermark', 'text'], apart: [['mark', 'text'], ['watermark', 'text'], ['mark', 'watermark']] },
  splash: { rect: [700, 40, 1880, 1040], check: ['mark', 'watermark', 'text'], apart: [['mark', 'watermark'], ['text', 'watermark']] },
};

export const ICON_LINE = Math.max(3, (512 / 32) * 0.5);

const safe = (key, inner) => `<g data-safe="${key}">${inner}</g>`;

export function serverIcon() {
  const W = 512, at = place(256, 262, 350);
  return svg(W, W,
    `<rect width="${W}" height="${W}" fill="${C.bg}"/>`
    + starfield({ w: W, h: W, count: 150, seed: SKY_SEED, maxR: 1.6, avoid: { x: 256, y: 256, r: 150 } })
    + glow({ id: 'g', cx: 256, cy: 262, r: 235, strength: 0.42 })
    // On the icon the extension runs to the image edge on purpose; the circle crop ends it.
    // Stroke sized for the smallest display (32 px): half a pixel there = 8 px here.
    + cutExtension({ ...at, up: 200, down: 200, sw: ICON_LINE })
    + safe('mark', nLogo(at)));
}

export function banner() {
  const W = 960, H = 540, at = place(240, 270, 320), wm = 80;
  return svg(W, H,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`
    + starfield({ w: W, h: H, count: 280, seed: SKY_SEED, maxR: 1.5, avoid: { x: 240, y: 270, r: 160 } })
    + glow({ id: 'g', cx: 240, cy: 276, r: 250, strength: 0.4 })
    + safe('watermark', nLogo({ x: 940 - wm * N_ASPECT, y: 384 - wm, size: wm, fill: 'none', stroke: C.line, sw: 1.5, opacity: 0.16 }))
    + cutExtension({ ...at, up: 400, down: 400 })
    + safe('mark', nLogo(at))
    + `<text data-safe="text" x="680" y="296" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="100" letter-spacing="12" fill="${C.line}">NEXUS</text>`);
}

export function splash() {
  const W = 1920, H = 1080, cx = 1050, cy = 500, at = place(cx, cy, 380), wm = 240;
  // Left column belongs to the invite text block; the composition sits right of it.
  return svg(W, H,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`
    + starfield({ w: W, h: H, count: 380, seed: SKY_SEED, maxR: 1.3, avoid: { x: cx, y: cy, r: 210 } })
    + glow({ id: 'g', cx, cy: cy + 8, r: 330, strength: 0.32 })
    + safe('watermark', nLogo({ x: 1876 - wm * N_ASPECT, y: 1036 - wm, size: wm, fill: 'none', stroke: C.line, sw: 2, opacity: 0.07 }))
    + cutExtension({ ...at, up: 160, down: 160, opacity: 0.7 })
    + safe('mark', nLogo(at))
    + `<text data-safe="text" x="${cx}" y="${cy + at.size / 2 + 90}" text-anchor="middle" font-family="${FONT}" font-weight="600" font-size="34" letter-spacing="16" fill="${C.muted}">NEXUS</text>`);
}

// Role icons and emojis: the glyph grid scaled to the output size.
export function gridIcon(px, glyph) {
  return svg(px, px, glyph, '0 0 24 24');
}

// Stickers: dark plate (no light rim), glyph on top, caption below.
const STICKER_SW = 1.5; // 24-grid units -> 8 px at 320, 4 px at the 160 px chat size

function plate(body, caption, captionSize = 32) {
  const W = 320;
  return svg(W, W,
    `<defs><clipPath id="pl"><rect x="8" y="8" width="304" height="304" rx="44"/></clipPath></defs>`
    + `<rect x="8" y="8" width="304" height="304" rx="44" fill="${C.bg}"/>`
    + `<g clip-path="url(#pl)">${glow({ id: 'sg', cx: 160, cy: 124, r: 140, strength: 0.28 })}${body}</g>`
    + `<text x="160" y="266" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="${captionSize}" letter-spacing="4" fill="${C.line}">${caption}</text>`);
}

const motif = (inner) => `<g transform="translate(100 58) scale(5)">${inner}</g>`;

export function stickers() {
  const g = makeGlyphs(STICKER_SW);
  const redDot = (cx, cy, r = 1.4) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${C.accent}"/>`;
  const missingBadge = `<circle cx="19" cy="5.5" r="4.2" fill="${C.bg}" stroke="${C.accent}" stroke-width="${STICKER_SW}"/>`
    + `<path d="M17.4 3.9l3.2 3.2M20.6 3.9l-3.2 3.2" stroke="${C.accent}" stroke-width="${STICKER_SW}" stroke-linecap="round"/>`;

  return {
    logo: plate(nLogo(place(160, 124, 196)), 'NEXUS'),
    laeuft: plate(motif(g.status + redDot(21.5, 12)), 'LÄUFT'),
    karte_fehlt: plate(motif(`<g opacity="0.45">${g.dma}</g>` + missingBadge), 'KARTE FEHLT', 27),
    update: plate(motif(g.refresh + redDot(12, 12)), 'UPDATE'),
    support: plate(motif(g.support), 'SUPPORT'),
  };
}
