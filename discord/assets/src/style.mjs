// Shared design tokens and building blocks for all Nexus server assets.

export const C = {
  bg:     '#05060A',
  accent: '#E8202F',
  line:   '#F2F2F4',
  muted:  '#8A8A93',
};

export const FONT = "'Segoe UI Variable Display','Segoe UI',system-ui,sans-serif";

export function svg(w, h, body, viewBox = `0 0 ${w} ${h}`) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${viewBox}">${body}</svg>`;
}

// Italic N matching the launcher mark. Drawn upright in a 100x100 box, then
// skewed 12deg around the baseline. Caller positions it with x/y/size.
const N_POINTS = '0,100 0,0 25,0 75,60 75,0 100,0 100,100 75,100 25,40 25,100';

export function nLogo({ x, y, size, fill = C.accent, stroke = 'none', sw = 0, opacity = 1 }) {
  const s = size / 100;
  const strokeAttrs = stroke === 'none'
    ? ''
    : ` stroke="${stroke}" stroke-width="${sw / s}" stroke-linejoin="round"`;
  return `<g transform="translate(${x} ${y}) scale(${s}) translate(0 100) skewX(-12) translate(0 -100)" opacity="${opacity}">`
    + `<polygon points="${N_POINTS}" fill="${fill}"${strokeAttrs}/></g>`;
}

// Deterministic PRNG so every build produces identical star fields.
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function starfield({ w, h, count, seed = 7, maxR = 1.4, avoid = null }) {
  const rnd = mulberry32(seed);
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 0.4 + rnd() * (maxR - 0.4);
    const o = 0.15 + rnd() * 0.55;
    if (avoid && Math.hypot(x - avoid.x, y - avoid.y) < avoid.r) continue;
    out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="${C.line}" opacity="${o.toFixed(2)}"/>`;
  }
  return out;
}

// The single permitted gradient: a soft red glow.
export function glow({ id, cx, cy, r, strength = 0.38 }) {
  return `<defs><radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}" gradientUnits="userSpaceOnUse">`
    + `<stop offset="0" stop-color="${C.accent}" stop-opacity="${strength}"/>`
    + `<stop offset="0.45" stop-color="${C.accent}" stop-opacity="${strength * 0.35}"/>`
    + `<stop offset="1" stop-color="${C.accent}" stop-opacity="0"/>`
    + `</radialGradient></defs><circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${id})"/>`;
}

// The "red cut": a hard diagonal slash, 2px, used across banner, splash, icon.
export function redCut({ x1, y1, x2, y2, sw = 2, opacity = 1 }) {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${C.accent}" stroke-width="${sw}" stroke-linecap="square" opacity="${opacity}"/>`;
}
