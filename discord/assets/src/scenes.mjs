import { C, FONT, svg, nLogo, starfield, glow, redCut } from './style.mjs';
import { makeGlyphs } from './glyphs.mjs';

const TAN12 = Math.tan((12 * Math.PI) / 180);
const nWidth = (size) => size * (1 + TAN12);

// Shared star seed: icon and banner use the same sky so they read as one set.
const SKY_SEED = 11;

export function serverIcon() {
  const W = 512, size = 210;
  const x = W / 2 - nWidth(size) / 2, y = W / 2 - size / 2;
  return svg(W, W,
    `<rect width="${W}" height="${W}" fill="${C.bg}"/>`
    + starfield({ w: W, h: W, count: 150, seed: SKY_SEED, maxR: 1.6, avoid: { x: 256, y: 256, r: 120 } })
    + glow({ id: 'g', cx: 256, cy: 262, r: 235, strength: 0.42 })
    + nLogo({ x, y, size }));
}

export function banner() {
  const W = 960, H = 540, size = 210;
  const lx = 92, ly = H / 2 - size / 2;
  // Red cut runs parallel to the N's 12deg slant, between mark and wordmark.
  const cutBottom = 392;
  return svg(W, H,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`
    + starfield({ w: W, h: H, count: 280, seed: SKY_SEED, maxR: 1.5, avoid: { x: 210, y: 270, r: 150 } })
    + glow({ id: 'g', cx: lx + nWidth(size) / 2, cy: H / 2 + 6, r: 270, strength: 0.4 })
    + nLogo({ x: W - 250, y: H - 190, size: 230, fill: 'none', stroke: C.line, sw: 2, opacity: 0.09 })
    + redCut({ x1: cutBottom, y1: H, x2: cutBottom + H * TAN12, y2: 0 })
    + nLogo({ x: lx, y: ly, size })
    + `<text x="688" y="${H / 2 + 38}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="108" letter-spacing="12" fill="${C.line}">NEXUS</text>`);
}

export function splash() {
  const W = 1920, H = 1080, size = 230;
  const cx = 420, cy = H / 2;
  // Invite card sits in the centre of this image, so the composition lives at the edges.
  return svg(W, H,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`
    + starfield({ w: W, h: H, count: 380, seed: SKY_SEED, maxR: 1.3, avoid: { x: cx, y: cy, r: 190 } })
    + glow({ id: 'g', cx, cy: cy + 8, r: 330, strength: 0.32 })
    + nLogo({ x: W - 560, y: H - 470, size: 560, fill: 'none', stroke: C.line, sw: 2, opacity: 0.06 })
    + redCut({ x1: 640, y1: H, x2: 640 + H * TAN12, y2: 0, opacity: 0.85 })
    + nLogo({ x: cx - nWidth(size) / 2, y: cy - size / 2, size })
    + `<text x="${cx}" y="${cy + size / 2 + 86}" text-anchor="middle" font-family="${FONT}" font-weight="600" font-size="34" letter-spacing="16" fill="${C.muted}">NEXUS</text>`);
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

  const logoSize = 132;
  return {
    logo: plate(nLogo({ x: 160 - nWidth(logoSize) / 2, y: 58, size: logoSize }), 'NEXUS'),
    laeuft: plate(motif(g.status + redDot(21.5, 12)), 'LÄUFT'),
    karte_fehlt: plate(motif(`<g opacity="0.45">${g.dma}</g>` + missingBadge), 'KARTE FEHLT', 27),
    update: plate(motif(g.refresh + redDot(12, 12)), 'UPDATE'),
    support: plate(motif(g.support), 'SUPPORT'),
  };
}
