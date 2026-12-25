/*
 * Sign-in links the app has already acted on. iOS keeps giving the last opened link as the "launch" one until the
 * app is closed, and Android keeps the one that started it. Signing out reloads the page, so without a memory that
 * outlives the reload the old link signed the person straight back in.
 * Only a short fingerprint is stored: the link itself carries tokens.
 */
const KEY = 'usedAuthLinks';
const KEEP = 20;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function fingerprint(url: string): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = (Math.imul(b, 33) + c) | 0;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

function read(store: Store): string[] {
  try {
    const list: unknown = JSON.parse(store.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function authLinkUsed(url: string, store: Store = localStorage): boolean {
  return read(store).includes(fingerprint(url));
}

export function markAuthLinkUsed(url: string, store: Store = localStorage): void {
  const id = fingerprint(url);
  try {
    store.setItem(KEY, JSON.stringify([...read(store).filter((x) => x !== id), id].slice(-KEEP)));
  } catch { /* storage unavailable */ }
}
