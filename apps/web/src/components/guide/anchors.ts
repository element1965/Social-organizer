import { intersect, type Rect } from './placement';

const byName = (name: string) => `[data-guide="${name}"]`;

const rectOf = (el: Element): Rect => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

/**
 * The element to light: laid out and not in a layer that is switched off. The phone keeps its hidden layers mounted
 * and `inert` (the feed under the open graph, the counters under the feed), so being in the page is not enough.
 */
export function findAnchor(names: readonly string[]): HTMLElement | null {
  for (const name of names) {
    for (const el of document.querySelectorAll<HTMLElement>(byName(name))) {
      if (el.closest('[inert]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}

/** Another window over the app: an open sheet, or a full-screen question at start-up. The guide waits behind it. */
export function isCovered(): boolean {
  return document.querySelector('[role="dialog"]:not([data-guide-bubble]), [data-covers-app]') !== null;
}

export type Clip = { scroller: HTMLElement | null; boxes: HTMLElement[]; bar: HTMLElement | null };

/** What can cut the element off: its clipping ancestors and the phone's tab bar. The nearest scrolling one brings it in. */
export function clipOf(el: HTMLElement): Clip {
  const boxes: HTMLElement[] = [];
  let scroller: HTMLElement | null = null;
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    boxes.push(node);
    if (!scroller && (overflowY === 'auto' || overflowY === 'scroll')) scroller = node;
  }
  const bar = document.querySelector<HTMLElement>('[data-tab-bar] > nav');
  return { scroller, boxes, bar: bar && !bar.contains(el) ? bar : null };
}

function viewOf(clip: Clip, view: Rect): Rect {
  let area = view;
  for (const box of clip.boxes) area = intersect(area, rectOf(box));
  if (clip.bar) {
    const top = clip.bar.getBoundingClientRect().top;
    area = { ...area, h: Math.max(0, Math.min(area.y + area.h, top) - area.y) };
  }
  return area;
}

/** The part of the element that is on the screen now, or null. */
export function visiblePart(el: HTMLElement, clip: Clip, view: Rect): Rect | null {
  const part = intersect(rectOf(el), viewOf(clip, view));
  return part.w >= 12 && part.h >= 12 ? part : null;
}

/** Brings a cut-off element into view: to the middle, or by its top when it is taller than the space it has. */
export function reveal(el: HTMLElement, clip: Clip, view: Rect, smooth: boolean): void {
  const whole = rectOf(el);
  const area = viewOf(clip, view);
  const part = intersect(whole, area);
  if (part.h >= whole.h - 1) return;
  const by = whole.h > area.h * 0.9
    ? whole.y - area.y - 10
    : whole.y + whole.h / 2 - (area.y + area.h / 2);
  // Never scrollIntoView: it would also shift the scene, whose layers stand outside its clipped box
  (clip.scroller ?? window).scrollBy({ top: by, behavior: smooth ? 'smooth' : 'auto' });
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  const list = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (root.matches(FOCUSABLE)) list.unshift(root);
  return list.filter((el) => !el.closest('[inert]') && el.getClientRects().length > 0);
}
