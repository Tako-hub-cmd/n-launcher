// Proposed server structure for the Nexus Discord (redesign 2026-12). Data only: nothing here
// talks to Discord. Read by embeds.mjs (channel keys), the preview and the tests.
//
// Access per channel, by audience:
//   everyone = @everyone (every member; the launcher requires membership)
//   kunde    = role "Kunde" (has redeemed a licence)
//   team     = role "Team" (handles tickets)
//   admin    = role "Admin" (/key and /lizenz commands)
// Values: null = not visible, 'lesen' = read only, 'schreiben' = read and write,
//         'threads' = may only write in private threads they were added to (tickets),
//         'verwalten' = read, write and moderate.

// Owner decision 3 (2026-12-09): "Kunde" is assigned by hand for now, so #chat and #vorschläge
// are open to every member. true = the proposal's automatic variant (the worker assigns Kunde on
// redeem and removes it on expiry; the community channels are Kunde-only). Flip it here only.
export const KUNDE_AUTO = false;

const COMMUNITY_ACCESS = KUNDE_AUTO
  ? { everyone: null, kunde: 'schreiben', team: 'verwalten', admin: 'verwalten' }
  // Kunde keeps the read right it has everywhere else; writing comes from @everyone.
  : { everyone: 'schreiben', kunde: 'lesen', team: 'verwalten', admin: 'verwalten' };

export const ROLES = [
  { key: 'admin', name: 'Admin', color: '#E8202F', icon: 'roles/role_admin.png', hoist: true,
    purpose: 'Betreiber. Alle /key- und /lizenz-Befehle, Servereinstellungen.' },
  { key: 'team', name: 'Team', color: '#FF8A92', icon: 'roles/role_team.png', hoist: true,
    purpose: 'Bearbeitet Tickets: wird im Ticket erwähnt, sieht alle Tickets, darf schließen. Keine Befehlsrechte.' },
  { key: 'kunde', name: 'Kunde', color: '#F2F2F4', icon: 'roles/role_kunde.png', hoist: true,
    purpose: KUNDE_AUTO ? 'Hat eine Lizenz eingelöst. Schaltet die Community-Kanäle frei.'
      : 'Hat eine Lizenz eingelöst. Wird vorerst vom Team von Hand vergeben.' },
  { key: 'tester', name: 'Tester', color: '#A3A3AD', icon: 'roles/role_tester.png', hoist: false,
    purpose: 'Testet Vorabversionen. Bleibt wie bisher, ohne eigene Kanäle.' },
  { key: 'updates', name: 'Benachrichtigungen', color: null, icon: null, hoist: false,
    purpose: 'Selbst gewählt im Onboarding. Wird bei Ankündigungen, Releases und Störungen erwähnt.' },
];

export const CATEGORIES = [
  {
    key: 'NEXUS', name: '✦ START',
    channels: [
      { key: 'willkommen', name: '📌・willkommen', type: 'text', post: 'willkommen',
        topic: '{{e:nx_nexus}} Start hier · in vier Schritten vom Beitritt zum laufenden Launcher.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
      { key: 'regeln', name: '📕・regeln', type: 'text', post: 'regeln',
        topic: '{{e:nx_rules}} Regeln für Server, Lizenz und Support · kurz und verbindlich.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
      { key: 'ankuendigungen', name: '📣・ankündigungen', type: 'announcement', post: 'ankuendigung',
        topic: '{{e:nx_announce}} Neuigkeiten zu Nexus · mit „Folgen“ auch auf deinem eigenen Server.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
      { key: 'status', name: '📈・status', type: 'text', post: 'status',
        topic: '{{e:nx_status}} Live-Status aller Dienste · Anmeldung, Lizenzserver, Download, Spiel-Version.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
    ],
  },
  {
    key: 'LAUNCHER', name: '✦ LAUNCHER',
    channels: [
      { key: 'download', name: '💾・download', type: 'text', post: 'download',
        topic: '{{e:nx_download}} Offizieller Download mit Prüfsumme · lade den Launcher nur von hier.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
      { key: 'changelog', name: '📝・changelog', type: 'announcement', post: 'changelog',
        topic: '{{e:nx_changelog}} Neu, geändert, behoben · alles zu jeder Version.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
    ],
  },
  {
    key: 'HILFE', name: '✦ HILFE & SUPPORT',
    channels: [
      { key: 'faq', name: '❓・faq', type: 'text', post: 'faq',
        topic: '{{e:nx_faq}} Antworten zu Kauf, Lizenz, Anmeldung und Hardware · erst hier nachsehen.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
      { key: 'fehlercodes', name: '🧾・fehlercodes', type: 'text', post: 'fehlercodes',
        topic: '{{e:nx_fail}} Jeder Code aus dem Launcher · mit dem nächsten Schritt zur Lösung.',
        access: { everyone: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' } },
      { key: 'tickets', name: '🎫・tickets', type: 'text', post: 'tickets',
        topic: '{{e:nx_ticket}} Lizenz kaufen oder Hilfe bekommen · Knopf drücken, privates Ticket öffnet sich.',
        access: { everyone: 'threads', kunde: 'threads', team: 'verwalten', admin: 'verwalten' } },
    ],
  },
  {
    key: 'COMMUNITY', name: '✦ COMMUNITY',
    channels: [
      { key: 'chat', name: '💬・chat', type: 'text', post: null,
        topic: KUNDE_AUTO ? '{{e:nx_support}} Austausch unter Kunden · für Support bitte ein Ticket öffnen.'
          : '{{e:nx_support}} Austausch in der Community · für Support bitte ein Ticket öffnen.',
        access: COMMUNITY_ACCESS },
      { key: 'vorschlaege', name: '📮・vorschläge', type: 'forum', post: null,
        topic: '{{e:nx_new}} Ein Beitrag pro Idee · das Team markiert, was eingeplant ist.',
        access: COMMUNITY_ACCESS },
      // Voice channels have no topic; the old "🎧・Lounge" is adopted by name.
      { key: 'lounge', name: '🔊・lounge', type: 'voice', post: null, topic: '',
        access: COMMUNITY_ACCESS },
    ],
  },
  {
    key: 'TEAM', name: '✦ TEAM',
    channels: [
      { key: 'team', name: '🛡️・team', type: 'text', post: null,
        topic: '{{e:nx_shield}} Absprachen im Team · Schlüssel niemals hier posten.',
        access: { everyone: null, kunde: null, team: 'schreiben', admin: 'verwalten' } },
      { key: 'log', name: '📋・log', type: 'text', post: null,
        topic: '{{e:nx_log}} AutoMod, Community-Updates und Sicherheitswarnungen · nur lesen.',
        access: { everyone: null, kunde: null, team: 'lesen', admin: 'verwalten' } },
    ],
  },
];

export const CHANNELS = Object.fromEntries(CATEGORIES.flatMap((c) => c.channels.map((ch) => [ch.key, { ...ch, category: c.name }])));
