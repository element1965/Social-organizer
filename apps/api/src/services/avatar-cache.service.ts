import { fetchAvatarImage, parseAvatarUrl, type AvatarFetchResult } from './image-proxy.service.js';

/**
 * Answers of the image proxy kept in memory. Every viewer used to send the server to Telegram for the same
 * photo again (0.2 to 4 s each), and about half of the answers are "no photo here" (the drawn placeholder).
 *
 * - up to FRESH_MS an answer is given from memory;
 * - up to STALE_MS it is still given at once, and one fetch in the background renews it;
 * - people who ask for the same photo at the same moment share one fetch;
 * - a failure of the host is remembered for a short time only, and never replaces a photo already held.
 *
 * Only hosts allowed by the proxy get here, and the least recently used answers leave first.
 */
const FRESH_MS = 6 * 60 * 60 * 1000;
const STALE_MS = 24 * 60 * 60 * 1000;
const FAILURE_MS = 60 * 1000;
const MAX_BYTES = 12 * 1024 * 1024;
const MAX_ENTRIES = 3000;
/** What an entry costs besides its picture: the address and the bookkeeping. */
const ENTRY_OVERHEAD = 400;

interface Entry {
  result: AvatarFetchResult;
  at: number;
  size: number;
}

type FetchAvatar = (url: string) => Promise<AvatarFetchResult>;

/** The host answered about this photo for certain: a picture, or "there is none" (not an image, not found). */
export function isLastingAnswer(result: AvatarFetchResult): boolean {
  return result.ok || result.status === 415 || result.status === 404 || result.status === 410;
}

export function createAvatarCache(
  fetchAvatar: FetchAvatar = fetchAvatarImage,
  { maxBytes = MAX_BYTES, maxEntries = MAX_ENTRIES, now = Date.now }: { maxBytes?: number; maxEntries?: number; now?: () => number } = {},
) {
  // A Map keeps insertion order: a used entry is put back at the end, so the first one is the oldest
  const entries = new Map<string, Entry>();
  const running = new Map<string, Promise<AvatarFetchResult>>();
  let bytes = 0;

  const drop = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    bytes -= entry.size;
  };

  const store = (key: string, result: AvatarFetchResult) => {
    const held = entries.get(key);
    if (!isLastingAnswer(result) && held && isLastingAnswer(held.result)) return;
    drop(key);
    const size = ENTRY_OVERHEAD + key.length + (result.ok ? result.body.byteLength : 0);
    if (size > maxBytes / 4) return; // One huge picture must not push out all the others
    entries.set(key, { result, at: now(), size });
    bytes += size;
    for (const oldest of entries.keys()) {
      if (bytes <= maxBytes && entries.size <= maxEntries) break;
      drop(oldest);
    }
  };

  const load = (key: string): Promise<AvatarFetchResult> => {
    const known = running.get(key);
    if (known) return known;
    const fetching = fetchAvatar(key)
      .catch((): AvatarFetchResult => ({ ok: false, status: 502, error: 'Fetch failed' }))
      .then((result) => {
        store(key, result);
        return result;
      })
      .finally(() => running.delete(key));
    running.set(key, fetching);
    return fetching;
  };

  return {
    async get(raw: string | undefined): Promise<AvatarFetchResult> {
      const url = parseAvatarUrl(raw);
      if (!url) return { ok: false, status: 400, error: 'Invalid URL' };
      url.hash = '';
      const key = url.href;
      const entry = entries.get(key);
      const age = entry ? now() - entry.at : Infinity;
      if (!entry || age >= (isLastingAnswer(entry.result) ? STALE_MS : FAILURE_MS)) return load(key);
      entries.delete(key);
      entries.set(key, entry);
      if (age >= FRESH_MS) void load(key);
      return entry.result;
    },
    stats: () => ({ entries: entries.size, bytes }),
  };
}

const cache = createAvatarCache();

/** The answer of the image proxy for this address, from memory when it is known. */
export const getAvatarImage = cache.get;
