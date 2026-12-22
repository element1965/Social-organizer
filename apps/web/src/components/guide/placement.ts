/* Geometry of the guide: the lit area and the bubble beside it. Plain numbers, tested without a browser. */

export type Rect = { x: number; y: number; w: number; h: number };
export type Side = 'top' | 'bottom' | 'left' | 'right';

/** Room between the lit area and the bubble (the tail stands in it), and between the bubble and the screen's edge. */
export const GAP = 14;
export const EDGE = 12;
/** The lit area reaches this far past the element. */
export const PAD = 6;
/** A lit area is never trimmed below this. */
const MIN_LIT = 72;

export function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}

export function pad(r: Rect, by: number): Rect {
  return { x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 };
}

export function mix(a: Rect, b: Rect, t: number): Rect {
  const at = (from: number, to: number) => from + (to - from) * t;
  return { x: at(a.x, b.x), y: at(a.y, b.y), w: at(a.w, b.w), h: at(a.h, b.h) };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));

export type Placement = {
  side: Side;
  x: number;
  y: number;
  /** The lit area: the given one, or trimmed when it leaves no room for the bubble (the whole graph, a long feed). */
  lit: Rect;
  /** Centre of the tail along the bubble's edge that faces the lit area. */
  tail: number;
};

/** Below, above, or beside the lit area, wherever the bubble fits; it never covers what is lit. */
export function placeBubble(lit: Rect, bubble: { w: number; h: number }, view: Rect): Placement {
  const right = view.x + view.w;
  const bottom = view.y + view.h;
  const room = {
    bottom: bottom - (lit.y + lit.h) - GAP - EDGE,
    top: lit.y - view.y - GAP - EDGE,
    right: right - (lit.x + lit.w) - GAP - EDGE,
    left: lit.x - view.x - GAP - EDGE,
  };
  const alongX = clamp(lit.x + lit.w / 2 - bubble.w / 2, view.x + EDGE, right - EDGE - bubble.w);
  const alongY = clamp(lit.y + lit.h / 2 - bubble.h / 2, view.y + EDGE, bottom - EDGE - bubble.h);
  const tailX = clamp(lit.x + lit.w / 2 - alongX, 26, bubble.w - 26);
  const tailY = clamp(lit.y + lit.h / 2 - alongY, 26, bubble.h - 26);

  if (room.bottom >= bubble.h) return { side: 'bottom', x: alongX, y: lit.y + lit.h + GAP, lit, tail: tailX };
  if (room.top >= bubble.h) return { side: 'top', x: alongX, y: lit.y - GAP - bubble.h, lit, tail: tailX };
  if (room.right >= bubble.w) return { side: 'right', x: lit.x + lit.w + GAP, y: alongY, lit, tail: tailY };
  if (room.left >= bubble.w) return { side: 'left', x: lit.x - GAP - bubble.w, y: alongY, lit, tail: tailY };

  // No free side: the bubble stands at the edge with more room and the lit area gives way
  if (room.bottom >= room.top) {
    const y = Math.max(view.y + EDGE, bottom - EDGE - bubble.h);
    return { side: 'bottom', x: alongX, y, lit: { ...lit, h: Math.max(MIN_LIT, y - GAP - lit.y) }, tail: tailX };
  }
  const y = view.y + EDGE;
  const top = Math.min(y + bubble.h + GAP, lit.y + lit.h - MIN_LIT);
  return { side: 'top', x: alongX, y, lit: { ...lit, y: top, h: lit.y + lit.h - top }, tail: tailX };
}
