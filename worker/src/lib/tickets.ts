// Tickets: a private thread in TICKET_CHANNEL_ID per ticket. At most one open ticket per account and
// kind (unique index idx_tickets_open), at most 3 new tickets per account and day. Every function
// takes `now` (Unix s) explicitly.
import { bot } from './discord-bot.js';
import { TIERS } from './licence.js';
import { appendAuditRaw } from './session.js';
import type { Env } from '../types.js';

export type TicketKind = 'lizenz' | 'support';
export type TicketSource = 'launcher' | 'discord';
export type OpenResult =
  | { ok: true; url: string; created: boolean }
  | { ok: false; code: 'E_RATE_LIMIT' | 'E_INTERNAL' };
export type CloseResult = 'closed' | 'forbidden' | 'unknown';

export const CLOSE_BUTTON_ID = 'ticket:close';
export const DAILY_MAX = 3;

const DAY_S = 86400;
const STALE_S = 60;                 // a ticket still without thread after this was left half-created
const WAIT_STEP_MS = 200;           // waiting for a concurrent creator: poll every 200 ms ...
const WAIT_STEPS = 25;              // ... for at most 5 s
const ARCHIVE_AFTER_MIN = 10080;    // 7 days of inactivity
const NAME_MAX = 100;

const INTERNAL = { ok: false, code: 'E_INTERNAL' } as const;

interface OpenRow { id: number; thread_id: string | null; created_at: number }

export function ticketsConfigured(env: Env): boolean {
  return !!env.TICKET_CHANNEL_ID && !!env.TEAM_ROLE_ID;
}

export function ticketUrl(env: Env, threadId: string): string {
  return `https://discord.com/channels/${env.GUILD_ID}/${threadId}`;
}

// Thread name prefix per kind, in English (the stored kind value 'lizenz' stays unchanged).
const THREAD_PREFIX: Record<TicketKind, string> = { lizenz: 'license', support: 'support' };

// '<prefix>-<username>', lowercase, only [a-z0-9-], at most 100 characters; '<prefix>-<discordId>'
// when nothing of the username is left.
export function threadName(kind: TicketKind, username: string, discordId: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const user = clean(username);
  return clean(`${THREAD_PREFIX[kind]}-${user || discordId}`.slice(0, NAME_MAX));
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const isOk = (status: number) => status >= 200 && status < 300;

// ---- open ------------------------------------------------------------------------------------

export async function openTicket(
  env: Env,
  opts: { discordId: string; username: string; kind: TicketKind; source: TicketSource; now: number },
): Promise<OpenResult> {
  if (!ticketsConfigured(env)) return INTERNAL;

  // At most one restart: after the open ticket turned out gone (thread deleted, half-created and
  // stale, or closed meanwhile).
  for (let attempt = 0; attempt < 2; attempt++) {
    // Daily limit and "one open ticket per kind" in one statement: the unique index makes a second
    // concurrent insert a no-op, and the count guard keeps the limit even across kinds.
    const inserted = await env.DB.prepare(`
      INSERT OR IGNORE INTO tickets (discord_id, kind, source, created_at)
      SELECT ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM tickets WHERE discord_id = ? AND created_at > ?) < ?
      RETURNING id
    `).bind(
      opts.discordId, opts.kind, opts.source, opts.now,
      opts.discordId, opts.now - DAY_S, DAILY_MAX,
    ).first<{ id: number }>();
    if (inserted) return createThread(env, inserted.id, opts);

    const open = await env.DB.prepare(
      'SELECT id, thread_id, created_at FROM tickets WHERE discord_id = ? AND kind = ? AND closed_at IS NULL',
    ).bind(opts.discordId, opts.kind).first<OpenRow>();
    if (!open) {
      const today = await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets WHERE discord_id = ? AND created_at > ?')
        .bind(opts.discordId, opts.now - DAY_S).first<number>('n');
      if ((today ?? 0) >= DAILY_MAX) return { ok: false, code: 'E_RATE_LIMIT' };
      continue;   // closed between the insert and the lookup
    }

    const reused = await reuse(env, open, opts.now);
    if (reused !== 'gone') return reused;
  }
  return INTERNAL;
}

// The open ticket's link, or 'gone' after closing its record when its thread can no longer serve
// the user: deleted (404), out of the bot's reach (other 4xx except 401 and 429, e.g. 403), or
// locked by hand. An archived but unlocked thread is still handed out; a new message unarchives it.
// Failures not about this thread (5xx, 429, 401, network) answer E_INTERNAL and keep the ticket:
// they block creating a new thread just as well, so replacing it would only orphan the old one,
// and the next request after Discord recovers hands it out again. So no failure loops forever.
async function reuse(env: Env, open: OpenRow, now: number): Promise<OpenResult | 'gone'> {
  if (open.thread_id === null) {
    if (open.created_at < now - STALE_S) {
      await env.DB.prepare('UPDATE tickets SET closed_at = ? WHERE id = ? AND thread_id IS NULL AND closed_at IS NULL')
        .bind(now, open.id).run();
      return 'gone';
    }
    // Another request is creating this ticket right now: wait for its thread.
    const threadId = await waitForThread(env, open.id);
    return threadId ? { ok: true, url: ticketUrl(env, threadId), created: false } : INTERNAL;
  }

  let res: { status: number; json: unknown };
  try {
    res = await bot(env, 'GET', `/channels/${open.thread_id}`);
  } catch (err) {
    console.error(`ticket: thread check failed (${errorName(err)})`);
    return INTERNAL;
  }
  const { status } = res;
  const locked = isOk(status)
    && (res.json as { thread_metadata?: { locked?: unknown } } | null)?.thread_metadata?.locked === true;
  const unreachable = status >= 400 && status < 500 && status !== 401 && status !== 429;   // 404 included
  if (unreachable || locked) {
    if (unreachable && status !== 404) console.error(`ticket: thread unreachable (${status}), replacing it`);
    await env.DB.prepare('UPDATE tickets SET closed_at = ? WHERE id = ? AND closed_at IS NULL').bind(now, open.id).run();
    return 'gone';
  }
  if (!isOk(status)) {
    console.error(`ticket: thread check failed (${status})`);
    return INTERNAL;
  }
  return { ok: true, url: ticketUrl(env, open.thread_id), created: false };
}

async function waitForThread(env: Env, ticketId: number): Promise<string | null> {
  for (let i = 0; i < WAIT_STEPS; i++) {
    await sleep(WAIT_STEP_MS);
    const row = await env.DB.prepare('SELECT thread_id, closed_at FROM tickets WHERE id = ?')
      .bind(ticketId).first<{ thread_id: string | null; closed_at: number | null }>();
    if (!row || row.closed_at !== null) return null;   // the creator failed
    if (row.thread_id) return row.thread_id;
  }
  return null;
}

// Thread, member, first message, then thread_id. Any Discord failure removes the record (and a
// thread already created) and gives E_INTERNAL; Discord calls are never retried.
async function createThread(
  env: Env,
  ticketId: number,
  opts: { discordId: string; username: string; kind: TicketKind; source: TicketSource },
): Promise<OpenResult> {
  let threadId: string | null = null;
  let step = 'create thread';
  try {
    const created = await bot(env, 'POST', `/channels/${env.TICKET_CHANNEL_ID}/threads`, {
      name: threadName(opts.kind, opts.username, opts.discordId),
      type: 12,                       // private thread
      invitable: false,
      auto_archive_duration: ARCHIVE_AFTER_MIN,
    });
    const id = (created.json as { id?: unknown } | null)?.id;
    if (!isOk(created.status) || typeof id !== 'string') throw new DiscordStatus(created.status);
    threadId = id;

    step = 'add member';
    const member = await bot(env, 'PUT', `/channels/${threadId}/thread-members/${opts.discordId}`);
    if (!isOk(member.status)) throw new DiscordStatus(member.status);

    step = 'first message';
    const message = await bot(env, 'POST', `/channels/${threadId}/messages`, firstMessage(env, opts.kind, opts.discordId));
    if (!isOk(message.status)) throw new DiscordStatus(message.status);

    step = 'store thread';
    await env.DB.prepare('UPDATE tickets SET thread_id = ? WHERE id = ?').bind(threadId, ticketId).run();
  } catch (err) {
    console.error(`ticket: ${step} failed (${err instanceof DiscordStatus ? err.status : errorName(err)})`);
    // Deleted, so a Discord outage does not use up the user's daily tickets. Repeats are bounded
    // by the per-session rate limit, and non-members are refused before this point.
    await env.DB.prepare('DELETE FROM tickets WHERE id = ?').bind(ticketId).run();
    if (threadId) await bot(env, 'DELETE', `/channels/${threadId}`).catch(() => undefined);
    return INTERNAL;
  }

  await appendAuditRaw(env, opts.discordId, 'ticket_open', { kind: opts.kind, source: opts.source, thread_id: threadId });
  return { ok: true, url: ticketUrl(env, threadId), created: true };
}

class DiscordStatus extends Error {
  constructor(public readonly status: number) { super(`Discord status ${status}`); }
}

// Never the message: a network error may carry the URL.
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown error';
}

const KIND_TEXT: Record<TicketKind, { title: string; ask: string }> = {
  lizenz: {
    title: 'Buy a license',
    ask: `Which duration would you like? ${Object.values(TIERS).map(t => t.label).join(', ')}. ` +
      "You'll get your key right here in this ticket and redeem it in the launcher.",
  },
  support: {
    title: 'Support',
    ask: 'Please share the error code and attach your log. Tokens and the hardware ID are already redacted in the log.',
  },
};

function firstMessage(env: Env, kind: TicketKind, discordId: string) {
  const roles = [env.TEAM_ROLE_ID, env.ADMIN_ROLE_ID].filter(Boolean);
  const text = KIND_TEXT[kind];
  return {
    content: [
      roles.map(r => `<@&${r}>`).join(' '),
      `**${text.title}** for <@${discordId}>`,
      text.ask,
      'Once everything is sorted, the button below closes the ticket.',
    ].join('\n'),
    allowed_mentions: { roles, users: [discordId] },
    components: [{
      type: 1,
      components: [{ type: 2, style: 4, label: 'Close ticket', custom_id: CLOSE_BUTTON_ID }],
    }],
  };
}

// ---- close -----------------------------------------------------------------------------------

// Owner, Team and Admin may close. Archive and lock first, then the record: a failed archive throws
// and leaves the ticket open, so a new click can try again. Discord modifies an archived thread
// (auto-archived after 7 idle days) only in a request that sets archived: false, so on a 400 the
// thread is unarchived first and then archived and locked.
export async function closeTicket(
  env: Env,
  opts: { threadId: string; actorId: string; actorRoles: string[]; now: number },
): Promise<CloseResult> {
  const ticket = await env.DB.prepare('SELECT id, discord_id FROM tickets WHERE thread_id = ? AND closed_at IS NULL')
    .bind(opts.threadId).first<{ id: number; discord_id: string }>();
  if (!ticket) return 'unknown';

  const staff = [env.TEAM_ROLE_ID, env.ADMIN_ROLE_ID].some(r => !!r && opts.actorRoles.includes(r));
  if (opts.actorId !== ticket.discord_id && !staff) return 'forbidden';

  const path = `/channels/${opts.threadId}`;
  let res = await bot(env, 'PATCH', path, { archived: true, locked: true });
  if (res.status === 400) {
    res = await bot(env, 'PATCH', path, { archived: false });
    if (isOk(res.status)) res = await bot(env, 'PATCH', path, { archived: true, locked: true });
  }
  // 404: the thread is already gone; the record is closed all the same.
  if (!isOk(res.status) && res.status !== 404) throw new DiscordStatus(res.status);

  const closed = await env.DB.prepare('UPDATE tickets SET closed_at = ? WHERE id = ? AND closed_at IS NULL RETURNING id')
    .bind(opts.now, ticket.id).first();
  if (closed) {
    await appendAuditRaw(env, ticket.discord_id, 'ticket_close', { thread_id: opts.threadId, actor: opts.actorId });
  }
  return 'closed';
}
