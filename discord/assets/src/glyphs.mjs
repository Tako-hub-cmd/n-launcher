// Line glyphs on a 24-unit grid. At 24 px display size, stroke 2 = 2 px.
// Red marks only the part that carries meaning; fully red = error/ban only.
import { C } from './style.mjs';

const L = C.line, A = C.accent, M = C.muted;

export function makeGlyphs(sw = 2) {
  const s = (c) => `fill="none" stroke="${c}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"`;
  const p = (d, c = L) => `<path d="${d}" ${s(c)}/>`;
  const circ = (cx, cy, r, c = L) => `<circle cx="${cx}" cy="${cy}" r="${r}" ${s(c)}/>`;
  const rect = (x, y, w, h, rx, c = L) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" ${s(c)}/>`;
  const dot = (cx, cy, c = L, r = sw * 0.62) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}"/>`;

  return {
    // --- states ---------------------------------------------------------
    ok:   circ(12, 12, 9) + p('M8 12.5l2.8 2.8L16.3 9.2'),
    fail: circ(12, 12, 9, A) + p('M9 9l6 6M15 9l-6 6', A),
    warn: p('M12 3.5L21.5 20H2.5Z') + p('M12 9.5v4.5', A) + dot(12, 17, A),
    info: circ(12, 12, 9, M) + p('M12 11v5.5') + dot(12, 7.8),

    // --- licence & hardware ---------------------------------------------
    key:      circ(7.5, 15.5, 4) + p('M10.4 12.6L19.5 3.5M16.5 6.5l2.5 2.5M14 9l2 2'),
    licence:  rect(3, 5, 18, 14, 2) + p('M7 10h6M7 14h3.5') + circ(16, 14, 1.6, A),
    device:   rect(3, 4, 18, 12, 1.5) + p('M9 20h6M12 16v4'),
    firmware: rect(7, 7, 10, 10, 1.5)
            + p('M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4') + dot(12, 12, A, 1.5),
    dma:      rect(3, 5, 14, 10, 1) + p('M17 5h4v14') + p('M6 15v3.5h8V15') + rect(7, 8.5, 4, 3, 0.5, A),

    // --- loader & releases ----------------------------------------------
    loader:    rect(3, 4, 18, 16, 2) + p('M3 8.5h18')
             + `<path d="M10.5 11.5v5.5l4.5-2.75Z" fill="${A}" ${s(A)}/>`,
    download:  p('M12 3v11M7.5 10l4.5 4.5 4.5-4.5') + p('M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4'),
    changelog: p('M3.6 12A8.5 8.5 0 1 0 6.1 6') + p('M3.5 3.5V8H8') + p('M12 7.5V12l3 2'),
    patch:     p('M2.5 12L8 4.5h12a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H8Z')
             + p('M12.5 9l2.5-1.5v9', A),
    status:    p('M2.5 12h4l2.5-6 4 12 2.5-6h6'),

    // --- community ------------------------------------------------------
    faq:     p('M4 3.5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-9l-4 3.5v-3.5H4a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z')
           + p('M9.6 8.2a2.4 2.4 0 1 1 3.5 2.1c-.7.4-1.1.8-1.1 1.5') + dot(12, 14.6),
    rules:   rect(5, 4, 14, 17, 2) + rect(9, 2.5, 6, 3, 1) + p('M8.5 11h7M8.5 15.5h5'),
    ticket:  p('M4 6h16a1 1 0 0 1 1 1v3a2 2 0 0 0 0 4v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a2 2 0 0 0 0-4V7a1 1 0 0 1 1-1Z')
           + p('M14 8.5v2M14 13.5v2', M),
    support: p('M4 14v-2a8 8 0 0 1 16 0v2') + rect(3, 13, 4, 6, 1.5) + rect(17, 13, 4, 6, 1.5)
           + p('M19 19a3 3 0 0 1-3 3h-2'),
    log:     rect(3, 4, 18, 16, 2) + p('M7 10l3 2.5L7 15') + p('M12.5 15H17'),

    // --- features ---------------------------------------------------------
    esp:    p('M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4') + circ(12, 9.5, 2, A) + p('M8 17a4 4 0 0 1 8 0', A),
    aimbot: circ(12, 12, 7) + p('M12 2v4M12 18v4M2 12h4M18 12h4') + dot(12, 12, A, 1.6),
    radar:  circ(12, 12, 9) + circ(12, 12, 4.5, M) + p('M12 12l6.4-6.4') + dot(7.6, 16, A, 1.5),
    chest:  rect(3, 10, 18, 10, 1.5) + p('M3 10V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v2')
          + `<rect x="10.5" y="11.5" width="3" height="4.5" rx="0.6" fill="${A}"/>`,

    // --- moderation ---------------------------------------------------------
    ban:   circ(12, 12, 9, A) + p('M5.6 5.6l12.8 12.8', A),
    unban: rect(5, 11, 14, 10, 2) + p('M8 11V7a4 4 0 0 1 7.6-1.7'),

    // --- list bullet --------------------------------------------------------
    arrow: p('M4 12h15M13.5 6.5L19 12l-5.5 5.5'),

    // --- role icons (not emojis) -------------------------------------------
    role_admin:  p('M3.5 17.5L4.5 7.5 9 11.5 12 5l3 6.5 4.5-4L20.5 17.5Z', A) + p('M4.5 21h15', A),
    role_team:   p('M12 3l8 3v5.5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6Z'),
    role_tester: p('M9.5 3h5M10.5 3v6L4.6 19a1.5 1.5 0 0 0 1.3 2.2h12.2a1.5 1.5 0 0 0 1.3-2.2L13.5 9V3')
               + p('M7 15.5h10', A),

    // --- sticker-only motifs -------------------------------------------------
    refresh: p('M20 11a8 8 0 0 0-14.5-4.5M4 13a8 8 0 0 0 14.5 4.5') + p('M5 3v4h4M19 21v-4h-4'),
  };
}

// Emoji set: name -> glyph key. Order = documentation order.
export const EMOJI = [
  'ok', 'fail', 'warn', 'info',
  'key', 'licence', 'device', 'firmware', 'dma',
  'loader', 'download', 'changelog', 'status',
  'faq', 'rules', 'ticket', 'support', 'log',
  'esp', 'aimbot', 'radar', 'chest', 'patch',
  'ban', 'unban', 'arrow',
];
