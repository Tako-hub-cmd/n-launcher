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

    // --- redesign: sales, releases, announcements ---------------------------
    announce: p('M3.5 10v4a1 1 0 0 0 1 1h2.5l8.5 4.5v-15L7 9H4.5a1 1 0 0 0-1 1Z') + p('M7.5 15l1.4 4.5h2.4')
            + p('M19 9.2a4 4 0 0 1 0 5.6', A),
    cart:     p('M2.5 4h2.6l2.3 11h11.1l2-7.5H6.2') + circ(9.5, 19.5, 1.4) + circ(16.5, 19.5, 1.4)
            + p('M13 8.6v4.2M10.9 10.7h4.2', A),
    clock:    circ(12, 12, 9) + p('M12 7v5.2l3.4 2.1', A),
    lifetime: p('M12 12c-1.9-2.6-3.6-3.9-5.4-3.9a3.9 3.9 0 0 0 0 7.8c1.8 0 3.5-1.3 5.4-3.9s3.6-3.9 5.4-3.9a3.9 3.9 0 0 1 0 7.8c-1.8 0-3.5-1.3-5.4-3.9Z'),
    shield:   p('M12 3l8 3v5.5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6Z') + p('M8.6 12.2l2.4 2.4 4.4-4.8', A),
    new:      rect(3.5, 3.5, 17, 17, 4) + p('M12 8.2v7.6M8.2 12h7.6', A),
    fix:      p('M20.9 8.9A5 5 0 1 1 15.1 3.1L17.3 6.7Z') + p('M12.5 11.5L4 20'),
    bell:     p('M6 16.5v-5a6 6 0 0 1 12 0v5l1.5 2h-15Z') + p('M10.2 21a2 2 0 0 0 3.6 0', A),
    lock:     rect(5, 11, 14, 10, 2) + p('M8 11V7.5a4 4 0 0 1 8 0V11') + dot(12, 16, A, 1.5),

    // --- redesign 2: community channels, prices, list styling -----------------
    chat:     p('M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9.5L6 20v-4H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z')
            + dot(8, 10, A, 1.3) + dot(12, 10, A, 1.3) + dot(16, 10, A, 1.3),
    voice:    p('M4 9.5h3.5L12 5.5v13l-4.5-4H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z')
            + p('M15.5 9a4 4 0 0 1 0 6', A) + p('M18.5 6.5a7.5 7.5 0 0 1 0 11', A),
    idea:     p('M9 17v-1.2c0-1-.6-1.8-1.4-2.6A6 6 0 1 1 16.4 13.2c-.8.8-1.4 1.6-1.4 2.6V17Z')
            + p('M9.5 20.5h5') + p('M10.5 11l1.5 1.5 1.5-1.5', A),
    euro:     circ(12, 12, 9) + p('M15.6 8.6A4.5 4.5 0 1 0 15.6 15.4', A) + p('M7.5 10.8h5.5M7.5 13.2h5.5', A),
    star:     p('M12 3l2.7 5.6 6.1.8-4.4 4.3 1.1 6.1L12 16.9l-5.5 2.9 1.1-6.1-4.4-4.3 6.1-.8Z') + dot(12, 12.2, A, 1.6),
    user:     circ(12, 8, 4) + p('M4.5 20.5a7.5 7.5 0 0 1 15 0') + dot(12, 8, A, 1.3),
    calendar: rect(3, 5, 18, 16, 2) + p('M3 10h18M8 3v4M16 3v4') + rect(7.5, 13.5, 3.5, 3.5, 0.8, A),
    dot:      `<path d="M12 6.5L17.5 12 12 17.5 6.5 12Z" fill="${A}"/>`,
    // Step badges: red disc, light digit. Used for numbered how-to lists (1-4).
    one:      `<circle cx="12" cy="12" r="10" fill="${A}"/>` + p('M10 8.6l2.6-1.8v10.4'),
    two:      `<circle cx="12" cy="12" r="10" fill="${A}"/>` + p('M9 9.4a3 3 0 1 1 5.3 1.9L9 17.2h6'),
    three:    `<circle cx="12" cy="12" r="10" fill="${A}"/>` + p('M9.2 6.8h5.6l-3.2 3.8a3.3 3.3 0 1 1-2.6 5.4'),
    four:     `<circle cx="12" cy="12" r="10" fill="${A}"/>` + p('M13.6 17.2V6.8L8.4 13.8h7.2'),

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
  // redesign 2026-12: sales, releases, announcements
  'announce', 'cart', 'clock', 'lifetime', 'shield', 'new', 'fix', 'bell', 'lock',
  // redesign 2: community channels, prices, list styling, step badges
  'chat', 'voice', 'idea', 'euro', 'star', 'user', 'calendar', 'dot', 'one', 'two', 'three', 'four',
];

// Not a line glyph: the Nexus mark itself as an emoji (rendered in scenes.mjs).
export const LOGO_EMOJI = 'nexus';

// Role emblems: filled silhouettes, because role icons are shown at 16-20 px next to a name,
// where 2-unit lines turn to mush. Each has a distinct outline and one red element
// (Admin, the top rank, is fully red).
export function makeEmblems() {
  const f = (d, c) => `<path d="${d}" fill="${c}"/>`;
  return {
    admin:  f('M2.8 18.2L4 6.6l5 4.4L12 3.8l3 7.2 5-4.4 1.2 11.6Z', A) + `<rect x="2.8" y="19.4" width="18.4" height="2.4" rx="1" fill="${A}"/>`,
    team:   f('M12 1.8l9 3.4v6.2c0 5.7-3.9 9.6-9 11.2-5.1-1.6-9-5.5-9-11.2V5.2Z', L)
          + f('M12 6.2l4.8 1.8v3.6c0 3.2-2 5.4-4.8 6.4-2.8-1-4.8-3.2-4.8-6.4V8Z', A),
    kunde:  f('M6.2 3.5h11.6l4.2 5.8H2Z', A) + f('M2 10.7h20L12 22Z', L),
    tester: f('M8.6 2h6.8v2h-1.2v5.4l5.9 10.1A1.8 1.8 0 0 1 18.5 22h-13a1.8 1.8 0 0 1-1.6-2.5L9.8 9.4V4H8.6Z', M)
          + f('M6.9 16h10.2l2 3.5a1 1 0 0 1-.9 1.5H5.8a1 1 0 0 1-.9-1.5Z', A),
  };
}
export const EMBLEMS = ['admin', 'team', 'kunde', 'tester'];
