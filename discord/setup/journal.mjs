// applied.json: what this tool created or changed on the server, written after every
// successful step so an interrupted run can be inspected and rolled back.
import { readFile, writeFile, rename } from 'node:fs/promises';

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
    posts: {},      // key -> { channelId, messageIds: [], pinned: id|null }
  };
}

export async function loadJournal(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export async function saveJournal(file, journal) {
  journal.updatedAt = new Date().toISOString();
  await writeFile(`${file}.tmp`, JSON.stringify(journal, null, 2) + '\n');
  await rename(`${file}.tmp`, file);
}

export function journalIsEmpty(j) {
  return ['images', 'emojis', 'stickers', 'roleIcons', 'topics', 'posts'].every((k) => !Object.keys(j[k]).length);
}
