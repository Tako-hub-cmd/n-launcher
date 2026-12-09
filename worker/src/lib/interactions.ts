// Discord HTTP interactions: signature check, payload types, reply helpers.
import contract from '../../../loader/api/contract.json';
import type { Env } from '../types.js';

// Discord's requests are signed moments before they arrive; anything older or newer is refused.
export const MAX_CLOCK_SKEW_S = 300;

export const InteractionType = { PING: 1, COMMAND: 2, COMPONENT: 3 } as const;

export interface InteractionOption {
  name: string;
  type: number;
  value?: string | number | boolean;
  options?: InteractionOption[];
}

export interface InteractionUser {
  id: string;
  username?: string;
}

// The subset of an interaction payload the worker reads. Everything is optional: the payload is
// signed by Discord, but its shape is still checked before use.
export interface Interaction {
  type: number;
  id?: string;
  token?: string;
  application_id?: string;
  guild_id?: string;
  channel_id?: string;
  data?: { name?: string; custom_id?: string; options?: InteractionOption[] };
  member?: { user?: InteractionUser; roles?: string[] };
  user?: InteractionUser;
}

function hexToBytes(hex: string, length: number): Uint8Array | null {
  if (hex.length !== length * 2 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// Ed25519 over timestamp + body, as Discord signs it. Any malformed input or error yields false.
export async function verifyInteraction(
  publicKeyHex: string,
  signatureHex: string,
  timestamp: string,
  body: string,
): Promise<boolean> {
  try {
    const publicKey = hexToBytes(publicKeyHex ?? '', 32);
    const signature = hexToBytes(signatureHex ?? '', 64);
    if (!publicKey || !signature) return false;
    const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

// X-Signature-Timestamp (Unix s) within MAX_CLOCK_SKEW_S of now.
export function isFreshTimestamp(timestamp: string, nowS: number): boolean {
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  return Math.abs(nowS - Number(timestamp)) <= MAX_CLOCK_SKEW_S;
}

// Reply visible only to the caller; mentions in the text never ping anyone. `components`: optional
// message components (action rows with buttons).
export function ephemeral(content: string, components?: unknown[]): Response {
  return Response.json({
    type: 4,
    data: { content, flags: 64, allowed_mentions: { parse: [] }, ...(components ? { components } : {}) },
  });
}

// Admin = the member's roles in this interaction contain ADMIN_ROLE_ID. No member (e.g. a DM) or
// no roles means no admin.
export function isAdmin(interaction: Interaction, env: Env): boolean {
  const roles = interaction.member?.roles;
  return !!env.ADMIN_ROLE_ID && Array.isArray(roles) && roles.includes(env.ADMIN_ROLE_ID);
}

// The user who triggered the interaction: member.user in a guild, user elsewhere.
export function actorOf(interaction: Interaction): InteractionUser | null {
  return interaction.member?.user ?? interaction.user ?? null;
}

// First-level subcommand of a slash command and its options by name.
export function subcommandOf(interaction: Interaction): { name: string; options: Map<string, InteractionOption['value']> } | null {
  const sub = interaction.data?.options?.[0];
  if (!sub || sub.type !== 1) return null;
  return { name: sub.name, options: new Map((sub.options ?? []).map(o => [o.name, o.value])) };
}

type ErrorCode = keyof typeof contract.error_codes;

// User-facing message for an error code, from loader/api/contract.json.
export function errorMessage(code: ErrorCode): string {
  return contract.error_codes[code].message;
}
