/**
 * A link's `?lang=` is applied once per value in a session (this tab). Back to an old `?lang=ru` history entry,
 * a reload of it or another sign-in step then keeps a language the visitor picked later; a fresh link with a
 * different value still applies. Kept in sessionStorage, or in memory where storage is blocked.
 */
const KEY = 'so.appliedLinkLanguages';
const inMemory = new Set<string>();

function session(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function applied(): Set<string> {
  const values = new Set(inMemory);
  try {
    const stored: unknown = JSON.parse(session()?.getItem(KEY) ?? '[]');
    if (Array.isArray(stored)) for (const value of stored) if (typeof value === 'string') values.add(value);
  } catch {
    /* unreadable: the in-memory copy decides */
  }
  return values;
}

export function wasLinkLanguageApplied(code: string): boolean {
  return applied().has(code);
}

/** The link's language when this session has not applied it yet, marked as applied now; otherwise undefined. */
export function takeLinkLanguage(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const values = applied();
  if (values.has(code)) return undefined;
  values.add(code);
  inMemory.add(code);
  try {
    session()?.setItem(KEY, JSON.stringify([...values]));
  } catch {
    /* storage blocked: kept in memory for this page */
  }
  return code;
}
