// Proposed server structure for the Nexus Discord (redesign 2026-12). Data only: nothing here
// talks to Discord. Read by embeds.mjs (channel keys), the preview and the tests.
// Keys (channel, category and role `key`) are internal and never change: the setup journal maps
// them to live Discord IDs. Only `name`, `topic` and `purpose` are what members see (English).
//
// Access per channel, by audience:
//   everyone = @everyone (every member of the server; the launcher requires membership)
//   member   = role "Member" (accepted the rules and passed the captcha; granted by the bot)
//   kunde    = role "Customer" (has redeemed a license)
//   team     = role "Team" (handles tickets)
//   admin    = role "Admin" (/key and /license commands)
// New members see only #welcome and #rules. Verifying (button in #rules) gives them Member,
// which opens everything @everyone saw before.
// Values: null = not visible, 'lesen' = read only, 'schreiben' = read and write,
//         'threads' = may only write in private threads they were added to (tickets),
//         'verwalten' = read, write and moderate.

// Owner decision 3 (2026-12-09): "Customer" is assigned by hand for now, so #chat and #suggestions
// are open to every Member. true = the proposal's automatic variant (the worker assigns Customer
// on redeem and removes it on expiry; the community channels are Customer-only). Flip it here only.
export const KUNDE_AUTO = false;

const COMMUNITY_ACCESS = KUNDE_AUTO
  ? { everyone: null, member: null, kunde: 'schreiben', team: 'verwalten', admin: 'verwalten' }
  // Customer keeps the read right it has everywhere else; writing comes from Member.
  : { everyone: null, member: 'schreiben', kunde: 'lesen', team: 'verwalten', admin: 'verwalten' };

// Before verification: read only, for everyone.
const PUBLIC_READ = { everyone: 'lesen', member: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' };
// After verification: read only.
const MEMBER_READ = { everyone: null, member: 'lesen', kunde: 'lesen', team: 'lesen', admin: 'verwalten' };

export const ROLES = [
  { key: 'admin', name: 'Admin', color: '#E8202F', icon: 'roles/role_admin.png', hoist: true,
    purpose: 'Owner. All /key and /license commands, server settings.' },
  { key: 'team', name: 'Team', color: '#FF8A92', icon: 'roles/role_team.png', hoist: true,
    purpose: 'Handles tickets: mentioned in every ticket, sees all tickets, may close them. No command rights.' },
  { key: 'kunde', name: 'Customer', color: '#F2F2F4', icon: 'roles/role_kunde.png', hoist: true,
    purpose: KUNDE_AUTO ? 'Has redeemed a license. Unlocks the community channels.'
      : 'Has redeemed a license. Assigned by hand by the team for now.' },
  { key: 'tester', name: 'Tester', color: '#A3A3AD', icon: 'roles/role_tester.png', hoist: false,
    purpose: 'Tests pre-releases. Stays as before, no channels of its own.' },
  { key: 'member', name: 'Member', color: null, icon: null, hoist: false,
    purpose: 'Verified: accepted the rules and passed the captcha. Granted by the bot.' },
  { key: 'updates', name: 'Notifications', color: null, icon: null, hoist: false,
    purpose: 'Self-assigned in onboarding. Mentioned for announcements, releases and outages.' },
];

export const CATEGORIES = [
  {
    key: 'NEXUS', name: '✦ START',
    channels: [
      { key: 'willkommen', name: '📌・welcome', type: 'text', post: 'willkommen',
        topic: '{{e:nx_nexus}} Start here · from joining to a running launcher in four steps.',
        access: PUBLIC_READ },
      { key: 'regeln', name: '📕・rules', type: 'text', post: 'regeln',
        topic: '{{e:nx_rules}} Server, license and support rules · accept them to unlock the server.',
        access: PUBLIC_READ },
      { key: 'ankuendigungen', name: '📣・announcements', type: 'announcement', post: 'ankuendigung',
        topic: '{{e:nx_announce}} Nexus news · hit "Follow" to get them on your own server too.',
        access: MEMBER_READ },
      { key: 'status', name: '📈・status', type: 'text', post: 'status',
        topic: '{{e:nx_status}} Live status of every service · sign-in, license server, download, game version.',
        access: MEMBER_READ },
    ],
  },
  {
    key: 'LAUNCHER', name: '✦ LAUNCHER',
    channels: [
      { key: 'download', name: '💾・download', type: 'text', post: 'download',
        topic: '{{e:nx_download}} Official download with checksum · only get the launcher from here.',
        access: MEMBER_READ },
      { key: 'changelog', name: '📝・changelog', type: 'announcement', post: 'changelog',
        topic: '{{e:nx_changelog}} New, changed, fixed · everything about every version.',
        access: MEMBER_READ },
    ],
  },
  {
    key: 'HILFE', name: '✦ HELP & SUPPORT',
    channels: [
      { key: 'faq', name: '❓・faq', type: 'text', post: 'faq',
        topic: '{{e:nx_faq}} Answers on buying, licenses, sign-in and hardware · check here first.',
        access: MEMBER_READ },
      { key: 'fehlercodes', name: '🧾・error-codes', type: 'text', post: 'fehlercodes',
        topic: '{{e:nx_fail}} Every code from the launcher · with the next step to fix it.',
        access: MEMBER_READ },
      { key: 'tickets', name: '🎫・tickets', type: 'text', post: 'tickets',
        topic: '{{e:nx_ticket}} Buy a license or get help · press the button and a private ticket opens.',
        access: { everyone: null, member: 'threads', kunde: 'threads', team: 'verwalten', admin: 'verwalten' } },
    ],
  },
  {
    key: 'COMMUNITY', name: '✦ COMMUNITY',
    channels: [
      { key: 'chat', name: '💬・chat', type: 'text', post: null,
        topic: KUNDE_AUTO ? '{{e:nx_chat}} Chat between customers · for support, please open a ticket.'
          : '{{e:nx_chat}} Community chat · for support, please open a ticket.',
        access: COMMUNITY_ACCESS },
      { key: 'vorschlaege', name: '📮・suggestions', type: 'forum', post: null,
        topic: '{{e:nx_idea}} One post per idea · the team tags what is planned.',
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
        topic: '{{e:nx_shield}} Team coordination · never post keys here.',
        access: { everyone: null, member: null, kunde: null, team: 'schreiben', admin: 'verwalten' } },
      { key: 'log', name: '📋・log', type: 'text', post: null,
        topic: '{{e:nx_log}} AutoMod, community updates and safety alerts · read only.',
        access: { everyone: null, member: null, kunde: null, team: 'lesen', admin: 'verwalten' } },
    ],
  },
];

export const CHANNELS = Object.fromEntries(CATEGORIES.flatMap((c) => c.channels.map((ch) => [ch.key, { ...ch, category: c.name }])));
