import { C, FONT, svg, nLogo, cutExtension, N_ASPECT, starfield, glow } from './style.mjs';
import { makeGlyphs } from './glyphs.mjs';

// Shared star seed: icon and banner use the same sky so they read as one set.
const SKY_SEED = 11;

// Mark centred on (cx, cy) at a given width; returns the args nLogo/cutExtension take.
const place = (cx, cy, width) => {
  const size = width / N_ASPECT;
  return { x: cx - width / 2, y: cy - size / 2, size };
};

export function serverIcon() {
  const W = 512, at = place(256, 262, 350);
  return svg(W, W,
    `<rect width="${W}" height="${W}" fill="${C.bg}"/>`
    + starfield({ w: W, h: W, count: 150, seed: SKY_SEED, maxR: 1.6, avoid: { x: 256, y: 256, r: 150 } })
    + glow({ id: 'g', cx: 256, cy: 262, r: 235, strength: 0.42 })
    + cutExtension({ ...at, up: 200, down: 200 })
    + nLogo(at));
}

export function banner() {
  const W = 960, H = 540, at = place(250, H / 2, 350);
  return svg(W, H,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`
    + starfield({ w: W, h: H, count: 280, seed: SKY_SEED, maxR: 1.5, avoid: { x: 250, y: 270, r: 170 } })
    + glow({ id: 'g', cx: 250, cy: H / 2 + 6, r: 270, strength: 0.4 })
    + nLogo({ x: W - 236, y: H - 152, size: 170, fill: 'none', stroke: C.line, sw: 2, opacity: 0.1 })
    + cutExtension({ ...at, up: 400, down: 400 })
    + nLogo(at)
    + `<text x="700" y="${H / 2 + 38}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="104" letter-spacing="12" fill="${C.line}">NEXUS</text>`);
}

export function splash() {
  const W = 1920, H = 1080, cx = 420, cy = H / 2, at = place(cx, cy - 20, 380);
  // Invite card sits in the centre of this image, so the composition lives at the edges.
  return svg(W, H,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`
    + starfield({ w: W, h: H, count: 380, seed: SKY_SEED, maxR: 1.3, avoid: { x: cx, y: cy, r: 200 } })
    + glow({ id: 'g', cx, cy: cy + 8, r: 330, strength: 0.32 })
    + nLogo({ x: W - 520, y: H - 330, size: 360, fill: 'none', stroke: C.line, sw: 2, opacity: 0.06 })
    + cutExtension({ ...at, up: 160, down: 160, opacity: 0.7 })
    + nLogo(at)
    + `<text x="${cx}" y="${cy + at.size / 2 + 90}" text-anchor="middle" font-family="${FONT}" font-weight="600" font-size="34" letter-spacing="16" fill="${C.muted}">NEXUS</text>`);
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
