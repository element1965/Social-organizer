import { Capacitor } from '@capacitor/core';
import { visitPage, visitQuery, type VisitEvent, type VisitPage } from '@so/shared';
import { isTelegramWebApp } from '@so/tg-adapter';

/** A redirect (a short invite link, a sign-in callback) passes through a page faster than this. */
const SETTLE_MS = 300;
const STAY_MS = 15_000;

/**
 * Only the website is counted: the installed app and the Telegram Mini App open the same pages. The heat map in the
 * statistics shows the page in a frame, and looking at it must not count as a visit.
 */
export const counted = () =>
  import.meta.env.PROD && window.self === window.top && !Capacitor.isNativePlatform() && !isTelegramWebApp();

let arrived = false;
/** The address the site was opened with: a redirect to the page itself may drop the campaign labels. */
const entrySearch = window.location.search;

/** Coming back from the sign-in window of Google or Apple continues the visit; it is not a new arrival. */
const SIGN_IN_HOSTS = ['accounts.google.com', 'appleid.apple.com'];

function referrerHost(): string | undefined {
  try {
    const { protocol, hostname } = new URL(document.referrer);
    return /^https?:$/.test(protocol) && hostname !== window.location.hostname ? hostname : undefined;
  } catch {
    return undefined;
  }
}

interface Visit { page: VisitPage; event?: VisitEvent; query?: Record<string, string>; referrerHost?: string }

/** Goes out even when the page is being closed. */
export function post(path: string, body: unknown) {
  void fetch(path, {
    method: 'POST',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => undefined);
}

const send = (visit: Visit) => post('/api/visit', visit);

/** Counts a view of a public page by a guest; returns a stop function for a page that was only passed through. */
export function countVisit(path: string, search: string): (() => void) | undefined {
  const page = visitPage(path);
  if (!page || !counted()) return undefined;
  let stay = 0;
  const settle = window.setTimeout(() => {
    const first = !arrived;
    arrived = true;
    const from = first ? referrerHost() : undefined;
    const returned = !!from && SIGN_IN_HOSTS.includes(from);
    // Where the person came from belongs to the first page of the visit only.
    send({ page, query: visitQuery(new URLSearchParams(first ? entrySearch : search)), referrerHost: returned ? undefined : from });
    if (first && !returned) {
      stay = window.setTimeout(() => {
        if (document.visibilityState === 'visible') countVisitEvent('stay_15s', page);
      }, STAY_MS);
    }
  }, SETTLE_MS);
  return () => {
    window.clearTimeout(settle);
    window.clearTimeout(stay);
  };
}

/** A sign-up can end on a callback page, which is not counted, so it is written down to the sign-in page. */
export function countVisitEvent(event: VisitEvent, page: VisitPage = visitPage(window.location.pathname) ?? '/login') {
  if (counted()) send({ page, event });
}
