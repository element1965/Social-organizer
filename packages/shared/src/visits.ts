import { WEB_ROUTES } from './web-routes.js';
import { LANDING_EVENTS } from './campaign.js';

/**
 * The public pages whose visits are counted. An invite or a Need is one page for everybody: the token or id in its
 * address never reaches the statistics. A page that is not here (sign-in callbacks with tokens in the address, the
 * app itself) is not counted at all.
 */
export const VISIT_PAGES = [
  WEB_ROUTES.HOME, WEB_ROUTES.LOGIN, WEB_ROUTES.HOW, WEB_ROUTES.GROUPS, WEB_ROUTES.PRESS,
  WEB_ROUTES.PRIVACY, WEB_ROUTES.TERMS, WEB_ROUTES.DELETE_ACCOUNT, '/invite', '/sos',
] as const;
export type VisitPage = (typeof VISIT_PAGES)[number];

export function visitPage(path: string): VisitPage | undefined {
  const plain = path.toLowerCase().replace(/\/+$/, '') || '/';
  const page = plain.replace(/^\/(invite|sos)\/[^/]+$/, '/$1');
  // Without a token or an id these two are not pages.
  if (page === plain && (page === '/invite' || page === '/sos')) return undefined;
  return VISIT_PAGES.find((known) => known === page);
}

/** What is counted besides page views: landing buttons, 15 seconds on the first page and a new account. */
export const VISIT_EVENTS = [...LANDING_EVENTS.filter((event) => event !== 'view'), 'stay_15s', 'signup'] as const;
export type VisitEvent = Exclude<(typeof LANDING_EVENTS)[number], 'view'> | 'stay_15s' | 'signup';

/** The landing's sections in the order of the page (`data-part` in the markup). The names stay when a section moves. */
export const LANDING_PARTS = ['hero', 'grow', 'demo', 'rules', 'never', 'faq', 'start', 'history', 'team'] as const;
export type LandingPart = (typeof LANDING_PARTS)[number];

/** What one report about reading the landing may hold. */
export const READING_LIMITS = { seconds: 600, clicks: 30 } as const;

/** What is new since the last report about reading the landing. */
export interface LandingReading {
  /** Seconds on the screen, and 1 when this visitor reached the section for the first time. */
  parts: [LandingPart, number, 0 | 1][];
  /** The lowest point reached (0–100), when it is lower than before. */
  depth?: number;
  size: { pageW: number; pageH: number; viewportW: number; viewportH: number };
  /** [x, y] in the window, then [x, y] on the page. */
  clicks: [number, number, number, number][];
}

export const VISIT_LABELS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;
/** Marks advertising networks add to a link. Only the fact that one is there is counted, never its value. */
export const AD_CLICK_MARKS = ['fbclid', 'gclid', 'ttclid', 'msclkid', 'li_fat_id', 'twclid'] as const;

/**
 * The part of a page address that goes to the statistics. Ad managers fill the labels with campaign names, so spaces
 * and any alphabet are allowed; anything that looks like an address of a person or a page is dropped.
 */
export function visitQuery(value: Readonly<Record<string, unknown>> | URLSearchParams): Record<string, string> {
  const read = (key: string) => value instanceof URLSearchParams ? value.get(key) : value[key];
  const query: Record<string, string> = {};
  for (const key of VISIT_LABELS) {
    const label = read(key);
    if (typeof label !== 'string') continue;
    const text = label.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (text && !/@|:\/\/|\p{Cc}/u.test(text)) query[key] = text;
  }
  for (const key of AD_CLICK_MARKS) if (read(key)) query[key] = '1';
  return query;
}
