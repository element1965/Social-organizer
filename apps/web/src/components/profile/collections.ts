export function isLive(status: string): boolean {
  return status === 'ACTIVE' || status === 'BLOCKED';
}

/** Plural form for one/few/many keys. Uses the language's own rules when given (en: 261 → many). */
export function countForm(count: number, lang?: string): 'one' | 'few' | 'many' {
  if (lang) {
    try {
      const form = new Intl.PluralRules(lang).select(count);
      return form === 'one' ? 'one' : form === 'few' ? 'few' : 'many';
    } catch {
      // Unknown locale: fall back to the Slavic rule below.
    }
  }
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'one';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
  return 'many';
}

type Participation = {
  unsubscribedAt: Date | string | null;
  collection: { status: string; creator: { id: string } };
};

/** Joined collections that are still open and not the viewer's own. */
export function isOpenParticipation(row: Participation, selfId: string): boolean {
  return row.collection.creator.id !== selfId && isLive(row.collection.status) && !row.unsubscribedAt;
}
