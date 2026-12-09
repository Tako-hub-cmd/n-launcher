// applied.json: what this tool created or changed on the server, written after every
// successful step so an interrupted run can be inspected, continued and rolled back.
// It lives in the state directory outside the repository (setup.mjs statePaths()).
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export function emptyJournal(guildId) {
  const now = new Date().toISOString();
  return {
    guild: guildId,
    startedAt: now,
    updatedAt: now,
    images: {},     // key -> { oldHash, backup: path|null }
    emojis: {},     // name -> id
    stickers: {},   // name -> id
    roleIcons: {},  // roleId -> { name, oldHash, oldUnicode, backup: path|null }
    topics: {},     // channelId -> { name, old }
    posts: {},      // key -> { channelId, messageIds: [], pinned: id|null }   (text posts, before the redesign)
    // Redesign (--redesign):
    roles: {},      // key -> { id, created, old: { name, color, hoist } | null }  (old.name since 2026-12-09)
    channels: {},   // key or "cat:NAME" -> { id, created, done, old: { name, type, topic, parent_id, position, permission_overwrites } | null }
                    //   done: the channel is as proposed; --delete-old runs only when every one is done
    embeds: {},     // post key -> { channelId, messageIds: [], pinned: id|null }
    deleted: [],    // { id, name, type, backup, at }  deleted with --delete-old; not restorable by --rollback
  };
}

// Older journals lack the redesign sections; they are added empty.
export async function loadJournal(file) {
  try {
    const j = JSON.parse(await readFile(file, 'utf8'));
    return { ...emptyJournal(j.guild), ...j };
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export async function saveJournal(file, journal) {
  journal.updatedAt = new Date().toISOString();
  // The state directory lives outside the repo and may not exist on the first run.
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify(journal, null, 2) + '\n');
  await rename(`${file}.tmp`, file);
}

// `deleted` does not count: deleted channels cannot be rolled back, only looked up.
export function journalIsEmpty(j) {
  return ['images', 'emojis', 'stickers', 'roleIcons', 'topics', 'posts', 'roles', 'channels', 'embeds']
    .every((k) => !Object.keys(j[k] ?? {}).length);
}
