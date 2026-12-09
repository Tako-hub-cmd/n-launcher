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

// Nexus mark, traced from the reference logo on a 1024 grid: italic N split by a
// diagonal cut. Pieces above the cut end on the line (185,685)-(925,170); the
// pieces below start on the line (25,835)-(975,160) and run out into blade tips.
const CUT = { x0: 25, y0: 835, x1: 975, y1: 160 };
const PIECES = [
  'M290 165L497 165L575.2 413.4L455 497L432 388L392.8 540.4L185 685Z',
  'M745 168L925 168L640 368Z',
  'M25 835L382.3 581.1L335 763L190 763Z',
  'M476.5 514.2L583.1 438.4L615 540L655.5 387L975 160C900 215 820 300 800 395L695 763L565 763Z',
];
const CUT_LEN = Math.hypot(CUT.x1 - CUT.x0, CUT.y1 - CUT.y0);
const DIR = [(CUT.x1 - CUT.x0) / CUT_LEN, (CUT.y1 - CUT.y0) / CUT_LEN];

export const N_BOX = { x: 20, y: 155, w: 960, h: 685 };
export const N_ASPECT = N_BOX.w / N_BOX.h;

// size = rendered height of the mark's bounding box (blade tips included).
export function nLogo({ x, y, size, fill = C.accent, stroke = 'none', sw = 0, opacity = 1 }) {
  const s = size / N_BOX.h;
  const paint = stroke === 'none'
    ? `fill="${fill}"`
    : `fill="${fill}" stroke="${stroke}" stroke-width="${sw / s}" stroke-linejoin="round"`;
  return `<g transform="translate(${x} ${y}) scale(${s}) translate(${-N_BOX.x} ${-N_BOX.y})" opacity="${opacity}">`
    + PIECES.map((d) => `<path d="${d}" ${paint}/>`).join('') + '</g>';
}

// The mark's own cut, continued past both blade tips as a thin red line. Stroke scales
// with the mark (1.2 % of its height, at least 3 px) so it survives downscaling.
export function cutExtension({ x, y, size, up, down, sw = Math.max(3, size * 0.012), opacity = 1 }) {
  const s = size / N_BOX.h;
  const map = (px, py) => [x + (px - N_BOX.x) * s, y + (py - N_BOX.y) * s];
  const [ax, ay] = map(CUT.x1, CUT.y1);
  const [bx, by] = map(CUT.x0, CUT.y0);
  const line = (x1, y1, x2, y2) =>
    `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${C.accent}" stroke-width="${sw}" stroke-linecap="round" opacity="${opacity}"/>`;
  return line(ax, ay, ax + DIR[0] * up, ay + DIR[1] * up) + line(bx, by, bx - DIR[0] * down, by - DIR[1] * down);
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
