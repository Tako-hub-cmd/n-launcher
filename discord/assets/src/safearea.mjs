// Checks measured element boxes ({x, y, w, h} in image pixels) against a SAFE spec from scenes.mjs.
// Returns a list of problems; empty means everything is inside its visible area.

const corners = (b) => [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const fmt = (b) => `x ${b.x.toFixed(0)}–${(b.x + b.w).toFixed(0)}, y ${b.y.toFixed(0)}–${(b.y + b.h).toFixed(0)}`;

export function checkSafeArea(boxes, spec) {
  const out = [];
  for (const key of spec.check) {
    const b = boxes[key];
    if (!b) { out.push(`${key}: nicht gefunden`); continue; }
    if (spec.rect) {
      const [x0, y0, x1, y1] = spec.rect;
      if (b.x < x0 || b.y < y0 || b.x + b.w > x1 || b.y + b.h > y1) {
        out.push(`${key} (${fmt(b)}) liegt nicht im sichtbaren Band x ${x0}–${x1}, y ${y0}–${y1}`);
      }
    }
    if (spec.circle) {
      const { cx, cy, r } = spec.circle;
      const far = Math.max(...corners(b).map(([x, y]) => Math.hypot(x - cx, y - cy)));
      if (far > r) out.push(`${key} (${fmt(b)}) reicht ${far.toFixed(0)} px vom Mittelpunkt, Kreis hat ${r}`);
    }
  }
  for (const [a, b] of spec.apart ?? []) {
    if (boxes[a] && boxes[b] && overlap(boxes[a], boxes[b])) out.push(`${a} und ${b} überlappen (${fmt(boxes[a])} / ${fmt(boxes[b])})`);
  }
  return out;
}
