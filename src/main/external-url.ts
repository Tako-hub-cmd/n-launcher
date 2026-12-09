// Allowlist for URLs the launcher hands to the system browser. No Electron import, so the
// flow and tests can use it as well as ipc.ts.
const ALLOWED_EXTERNAL_HOSTS = new Set(['discord.gg', 'discord.com']);

export function isAllowedExternalUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    return ALLOWED_EXTERNAL_HOSTS.has(u.hostname.toLowerCase().replace(/\.$/, ''));
  } catch {
    return false;
  }
}
