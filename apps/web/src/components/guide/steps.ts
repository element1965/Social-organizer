/*
 * The in-app guide as data: two routes, their steps, and the rules for where a step can be shown. No React and no
 * DOM here, so the rules are tested on their own (apps/web/test/guide-steps.test.mjs).
 *
 * The guide follows the person instead of driving them: a step says on which screen it fits, and a tap on the lit
 * element moves the app as it always does. When the screen changes, `afterMove` finds the step that fits it.
 */

export type GuideRoute = 'start' | 'joined';
export type StepKey =
  | 'me' | 'potential' | 'need' | 'invite' | 'link' | 'qr'
  | 'first' | 'open' | 'rings' | 'person' | 'events' | 'intention' | 'add';

/** Where the person is. Only the phone has a graph layer; a wide screen shows the graph and the feed together. */
export type Here = { path: string; layer: 'feed' | 'graph' | 'person'; phone: boolean };

export type GuideStep = {
  key: StepKey;
  /** `data-guide` names of the element to light; the first one on the screen wins. */
  anchors: readonly string[];
  fits: (here: Here) => boolean;
  /** The lit element is the only way on (besides "Skip"): no "Next" is shown. */
  mustTap?: true;
  /** The words ask for a tap: the edge of the lit area pulses. */
  pulse?: true;
  /** A tap that keeps the person on this screen moves the guide on after this many ms. */
  afterTapMs?: number;
  phoneOnly?: true;
  /**
   * The words name the number of people, all reached through one person: without a figure there is nothing to say,
   * and with a second acquaintance (a replay from Help) it would not be true.
   */
  needsPeople?: true;
};

const home = (here: Here) => here.path === '/';
const feed = (here: Here) => home(here) && here.layer === 'feed';
const add = (here: Here) => here.path === '/add';

export const ROUTES: Record<GuideRoute, readonly GuideStep[]> = {
  /** Signed up alone (or still waiting for a confirmation): the network is empty. */
  start: [
    { key: 'me', anchors: ['me'], fits: feed },
    { key: 'potential', anchors: ['potential'], fits: feed },
    { key: 'need', anchors: ['tab-ask'], fits: feed },
    { key: 'invite', anchors: ['invite'], fits: feed, mustTap: true, pulse: true },
    // Sharing stays on the page: wait until "Copied" has been seen
    { key: 'link', anchors: ['share-link'], fits: add, pulse: true, afterTapMs: 1100 },
    { key: 'qr', anchors: ['my-qr'], fits: add, pulse: true },
  ],
  /** The first confirmed connection. */
  joined: [
    { key: 'first', anchors: ['scene'], fits: (here) => (here.phone ? feed(here) : home(here)) },
    { key: 'open', anchors: ['scene'], fits: feed, mustTap: true, pulse: true, phoneOnly: true },
    { key: 'rings', anchors: ['rings'], fits: (here) => home(here) && here.layer === (here.phone ? 'graph' : 'feed'), needsPeople: true },
    // After the tap the person's card is what to look at
    { key: 'person', anchors: ['person-card', 'scene'], fits: (here) => home(here) && (!here.phone || here.layer !== 'feed') },
    { key: 'events', anchors: ['events'], fits: feed },
    // The tab first; a tap on it opens the profile, where the row itself is lit
    { key: 'intention', anchors: ['intention', 'tab-me'], fits: (here) => feed(here) || here.path === '/me' },
    { key: 'add', anchors: ['tab-add'], fits: (here) => feed(here) || here.path === '/me' || here.path === '/ask', pulse: true },
  ],
};

export function hereFrom(pathname: string, search: string, phone: boolean): Here {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const params = new URLSearchParams(search);
  const layer = path !== '/' ? 'feed' : params.get('person') ? 'person' : phone && params.get('graph') != null ? 'graph' : 'feed';
  return { path, layer, phone };
}

/** The steps this person will see on this layout, in order. */
export function planFor(route: GuideRoute, options: { phone: boolean; people: boolean }): GuideStep[] {
  return ROUTES[route].filter((step) => (options.phone || !step.phoneOnly) && (options.people || !step.needsPeople));
}

/** The place of a step in the plan; a step that is not in it (another layout now) gives the next one that is. */
export function indexOfStep(route: GuideRoute, plan: readonly GuideStep[], key: StepKey): number {
  const all = ROUTES[route];
  const order = all.findIndex((step) => step.key === key);
  if (order < 0) return 0;
  const index = plan.findIndex((step) => all.indexOf(step) >= order);
  return index < 0 ? plan.length - 1 : index;
}

/** The step to show here: the current one, else a later one, else the closest earlier one. null: none fits this screen. */
export function settle(plan: readonly GuideStep[], index: number, here: Here): number | null {
  if (plan[index]?.fits(here)) return index;
  for (let i = index + 1; i < plan.length; i += 1) if (plan[i]!.fits(here)) return i;
  for (let i = index - 1; i >= 0; i -= 1) if (plan[i]!.fits(here)) return i;
  return null;
}

/**
 * The screen changed. While a step is shown only its lit element can be tapped, so a move away from it means the
 * step did its work. Where no step fits, the guide waits (the overlay is off) on the step that comes next.
 */
export function afterMove(plan: readonly GuideStep[], index: number, here: Here, shown: boolean): number | 'finished' {
  if (plan[index]?.fits(here)) return index;
  const from = shown ? index + 1 : index;
  if (from >= plan.length) return 'finished';
  return settle(plan, from, here) ?? from;
}

/**
 * The lit element did not appear: the next step whose element is on this screen, or null. After a long wait
 * (`giveUp`) the guide moves on even when nothing else is here yet.
 */
export function skipMissing(
  plan: readonly GuideStep[],
  index: number,
  here: Here,
  present: (step: GuideStep) => boolean,
  giveUp: boolean,
): number | 'finished' | null {
  for (let i = index + 1; i < plan.length; i += 1) if (plan[i]!.fits(here) && present(plan[i]!)) return i;
  if (!giveUp) return null;
  return index + 1 < plan.length ? index + 1 : 'finished';
}

/** Which route the person gets. By itself each starts once; from Help it is the one that fits the network now. */
export function pickRoute(options: { direct: number; seen: { start: boolean; joined: boolean }; replay: boolean }): GuideRoute | null {
  const { direct, seen, replay } = options;
  if (replay) return direct > 0 ? 'joined' : 'start';
  if (direct > 0) return seen.joined ? null : 'joined';
  // Someone who has seen a network from inside does not start from zero when it empties
  return seen.start || seen.joined ? null : 'start';
}

/** `route:step`, kept for this tab so a reload goes on from the same place. */
export function readProgress(raw: string | null, route: GuideRoute): StepKey | null {
  const [savedRoute, key] = (raw ?? '').split(':');
  return savedRoute === route ? ROUTES[route].find((step) => step.key === key)?.key ?? null : null;
}

/** Where a run begins on this screen; null: not here (it waits for the home screen). */
export function startIndex(route: GuideRoute, plan: readonly GuideStep[], saved: StepKey | null, here: Here): number | null {
  if (saved) return settle(plan, indexOfStep(route, plan, saved), here);
  return feed(here) && plan.length > 0 ? 0 : null;
}
