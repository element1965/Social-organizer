import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { Button } from '../ui2/Button';
import { prefersReducedMotion } from '../ui2/presence';
import { clipOf, findAnchor, focusables, isCovered, reveal, visiblePart, type Clip } from './anchors';
import { PAD, mix, pad, placeBubble, type Rect, type Side } from './placement';
import type { GuideStep } from './steps';

/** The glide from one element to the next (the app's screen change, --dur-screen). */
const GLIDE_MS = 420;
/** No element for this long: the screen is given back while the guide keeps looking. */
const DIM_ALONE_MS = 1200;
/** The step does not fit the screen for this long: the overlay goes (shorter gaps are a screen changing). */
const UNFIT_MS = 180;
const GIVE_UP_MS = 8000;
const IDLE_MS = 150;
const CORNER = 16;
/** Base size of the scaled dim panels. */
const PANEL = 100;

const ease = (t: number) => 1 - (1 - t) ** 3;

export type OverlayProps = {
  step: GuideStep;
  title: string;
  text: string;
  /** 1-based place in the route, and its length. */
  at: number;
  total: number;
  last: boolean;
  /** The step fits this screen and nothing that needs an answer waits. */
  active: boolean;
  /** The route has ended: fade out. */
  closing: boolean;
  onNext: () => void;
  onSkip: () => void;
  /** The person tapped the lit element. */
  onLitTap: () => void;
  onShown: (shown: boolean) => void;
  /** The step's element is not here; `giveUp` after a long wait. */
  onMissing: (giveUp: boolean) => void;
};

/**
 * The dimmed screen with one lit element and a bubble beside it.
 *
 * The lit area is a real hole: four opaque panels and four corner pieces in one translucent layer, moved by transform
 * only, with nothing over the element itself, so taps, drags and scrolling reach it. One frame loop reads where the
 * element is and writes transforms, so the hole follows it while a sheet slides, a list scrolls or the keyboard opens.
 */
export function GuideOverlay(props: OverlayProps) {
  const { step, title, text, at, total, last } = props;
  const { t } = useTranslation();
  const titleId = useId();
  const textId = useId();
  // Written after the commit, never while rendering: a move to a screen whose code still loads is rendered in the
  // background first, and the frame loop must not see it before the person does
  const live = useRef(props);
  useLayoutEffect(() => { live.current = props; });

  const root = useRef<HTMLDivElement>(null);
  const safe = useRef<HTMLDivElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  const panels = useRef<Array<HTMLElement | null>>([]);
  const corners = useRef<Array<SVGSVGElement | null>>([]);
  const ring = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const tail = useRef<HTMLElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const litRef = useRef<Rect | null>(null);
  const [visible, setVisible] = useState(false);
  // Where the person was before the guide, to give the focus back
  const [before] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null));

  useLayoutEffect(() => {
    const still = prefersReducedMotion();
    let frame = 0;
    let count = 0;
    let stepKey = '';
    let clip: Clip | null = null;
    let covered = false;
    let idle = 0;
    let unfitSince = 0;
    let missingSince = 0;
    let reported = 0;
    let arrived = false;
    let revealed = false;
    let shown = false;
    let dimOn = false;
    let anchorName: HTMLElement | null = null;
    // The drawn lit area and the glide it is on
    let hole: Rect | null = null;
    let from: Rect | null = null;
    let start = 0;
    let bubbleAt: { x: number; y: number; side: Side } | null = null;
    let bubbleFrom: { x: number; y: number; side: Side } | null = null;
    let ringAt = '';

    const show = (on: boolean) => {
      if (on === shown) return;
      shown = on;
      setVisible(on);
      live.current.onShown(on);
    };
    const setDim = (on: boolean) => {
      if (on === dimOn) return;
      dimOn = on;
      if (dim.current) {
        dim.current.style.opacity = on ? '0.72' : '0';
        // The panels stop taps, never their container: it also spans the hole
        for (const panel of panels.current) if (panel) panel.style.pointerEvents = on ? 'auto' : 'none';
      }
    };

    const draw = (view: Rect, r: Rect) => {
      const W = view.w;
      const H = view.h;
      const out = 40;
      // Whole device pixels, so the edges stay crisp; the panels overlap under one shared opacity, so no seams show
      const px = window.devicePixelRatio || 1;
      const snap = (v: number) => Math.round(v * px) / px;
      const x0 = snap(r.x);
      const y0 = snap(r.y);
      const x1 = snap(r.x + r.w);
      const y1 = snap(r.y + r.h);
      const boxes: Array<[number, number, number, number]> = [
        [-out, -out, W + out * 2, y0 + out],
        [-out, y1, W + out * 2, H - y1 + out],
        [-out, y0 - 1, x0 + out, y1 - y0 + 2],
        [x1, y0 - 1, W - x1 + out, y1 - y0 + 2],
      ];
      boxes.forEach(([x, y, w, h], i) => {
        const el = panels.current[i];
        if (el) el.style.transform = `translate(${x}px, ${y}px) scale(${Math.max(0, w) / PANEL}, ${Math.max(0, h) / PANEL})`;
      });
      const spots: Array<[number, number, number]> = [[x0, y0, 0], [x1 - CORNER, y0, 90], [x1 - CORNER, y1 - CORNER, 180], [x0, y1 - CORNER, 270]];
      spots.forEach(([x, y, turn], i) => {
        const el = corners.current[i];
        if (el) el.style.transform = `translate(${x}px, ${y}px) rotate(${turn}deg)`;
      });
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const p = live.current;
      if (p.closing) {
        setDim(false);
        show(false);
        return;
      }
      count += 1;
      if (count % 6 === 1) covered = isCovered();

      if (p.step.key !== stepKey) {
        stepKey = p.step.key;
        missingSince = 0;
        reported = 0;
        arrived = false;
        revealed = false;
      }
      unfitSince = p.active && !covered ? 0 : unfitSince || now;
      if (unfitSince) {
        if (covered || now - unfitSince > UNFIT_MS) {
          setDim(false);
          show(false);
          hole = null;
          bubbleAt = null;
          missingSince = 0;
          arrived = false;
          // Nothing to draw: look again a few times a second instead of on every frame
          cancelAnimationFrame(frame);
          count = 0;
          idle = window.setTimeout(() => { frame = requestAnimationFrame(tick); }, IDLE_MS);
        }
        return;
      }

      const viewport = window.visualViewport;
      const screen: Rect = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
      const inset = safe.current?.getBoundingClientRect();
      const view: Rect = {
        x: inset?.left ?? 0,
        y: Math.max(inset?.top ?? 0, viewport?.offsetTop ?? 0),
        w: inset?.width ?? screen.w,
        h: 0,
      };
      view.h = Math.min(inset?.bottom ?? screen.h, (viewport?.offsetTop ?? 0) + (viewport?.height ?? screen.h)) - view.y;

      const el = findAnchor(p.step.anchors);
      if (el !== anchorName) {
        // Another element of the same step (a card opened over the graph): glide to it as to a new one
        anchorName = el;
        anchorRef.current = el;
        clip = el ? clipOf(el) : null;
        arrived = false;
        revealed = false;
      } else if (el && count % 30 === 0) {
        clip = clipOf(el);
      }
      if (el && clip && !revealed) {
        revealed = true;
        reveal(el, clip, view, !still);
      }
      const part = el && clip ? visiblePart(el, clip, screen) : null;

      if (!part) {
        missingSince = missingSince || now;
        const waited = now - missingSince;
        litRef.current = null;
        // The old place must not stay lit over a new screen: the hole closes where it was
        if (hole) hole = mix(hole, { x: hole.x + hole.w / 2, y: hole.y + hole.h / 2, w: 0, h: 0 }, still ? 1 : 0.22);
        else hole = { x: screen.w / 2, y: screen.h / 2, w: 0, h: 0 };
        draw(screen, hole);
        show(false);
        setDim(waited < DIM_ALONE_MS);
        if (waited > DIM_ALONE_MS && reported === 0) {
          reported = 1;
          p.onMissing(false);
        } else if (waited > GIVE_UP_MS && reported === 1) {
          reported = 2;
          p.onMissing(true);
        }
        return;
      }
      missingSince = 0;

      const box = bubble.current;
      if (!box) return;
      const placed = placeBubble(pad(part, PAD), { w: box.offsetWidth, h: box.offsetHeight }, view);
      if (!arrived) {
        arrived = true;
        start = now;
        // The first light closes in from the whole screen
        from = hole && dimOn ? hole : pad(screen, 40);
        bubbleFrom = shown ? bubbleAt : null;
        ringAt = '';
        ring.current?.setAttribute('data-on', 'false');
      }
      setDim(true);
      const k = still ? 1 : Math.min(1, (now - start) / GLIDE_MS);
      const e = ease(k);
      hole = from && k < 1 ? mix(from, placed.lit, e) : placed.lit;
      litRef.current = hole;
      draw(screen, hole);

      // The bubble glides with the light. When it changes sides it would cross the lit area: it
      // goes at once and comes back near its new place.
      const flips = bubbleFrom != null && bubbleFrom.side !== placed.side;
      const rise = placed.side === 'bottom' ? 10 : placed.side === 'top' ? -10 : 0;
      const bx = bubbleFrom && k < 1 ? bubbleFrom.x + (placed.x - bubbleFrom.x) * e : placed.x;
      const by = bubbleFrom && k < 1 ? bubbleFrom.y + (placed.y - bubbleFrom.y) * e : placed.y + (bubbleFrom ? 0 : rise * (1 - e));
      const fade = !bubbleFrom ? Math.max(0, k * 1.6 - 0.6) : flips ? Math.max(0, (e - 0.6) / 0.4) : 1;
      box.style.transform = `translate(${bx}px, ${by}px)`;
      box.style.opacity = String(fade);
      bubbleAt = { x: bx, y: by, side: placed.side };
      if (tail.current) {
        const vertical = placed.side === 'top' || placed.side === 'bottom';
        const tx = vertical ? placed.tail : placed.side === 'right' ? 0 : box.offsetWidth;
        const ty = vertical ? (placed.side === 'bottom' ? 0 : box.offsetHeight) : placed.tail;
        tail.current.style.transform = `translate(${tx - 6}px, ${ty - 6}px) rotate(45deg)`;
      }

      // The edge of the light, once it stands still (its size is set only when it changes)
      if (k >= 1 && ring.current) {
        const { x, y, w, h } = placed.lit;
        const next = `${x}|${y}|${w}|${h}`;
        if (next !== ringAt) {
          ringAt = next;
          const style = ring.current.style;
          style.transform = `translate(${x}px, ${y}px)`;
          style.width = `${w}px`;
          style.height = `${h}px`;
          style.setProperty('--so-pulse-x', String((w + 18) / w));
          style.setProperty('--so-pulse-y', String((h + 18) / h));
        }
        ring.current.setAttribute('data-on', 'true');
      }
      show(true);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(idle);
    };
  }, []);

  // Each step is read out: the focus goes to its card (a new element per step)
  useEffect(() => {
    if (visible) card.current?.focus({ preventScroll: true });
  }, [visible, step.key]);

  useEffect(() => () => {
    // Not when the person has already moved on (a tap on the lit link)
    if (before?.isConnected && document.activeElement === document.body) before.focus({ preventScroll: true });
  }, [before]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        live.current.onSkip();
        return;
      }
      if (event.key !== 'Tab') return;
      // Tab goes round the bubble and the lit element; the dimmed rest is out of reach, as for a finger
      const items = [...focusables(card.current), ...focusables(anchorRef.current)];
      if (items.length === 0) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : index + 1;
      items[next % items.length]!.focus({ preventScroll: true });
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || root.current?.contains(target)) return;
      const lit = litRef.current;
      const inside = lit != null && event.clientX >= lit.x && event.clientX <= lit.x + lit.w && event.clientY >= lit.y && event.clientY <= lit.y + lit.h;
      if (inside || anchorRef.current?.contains(target)) live.current.onLitTap();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('click', onClick, true);
    };
  }, [visible]);

  return createPortal(
    // Above the tab bar (z-40), under the sheets (z-50): a sheet opened by the lit element is on top
    // Clipped, not just hidden: a hidden box can still be scrolled (by a focus, a screen reader), and the light would
    // slide off its element. Browsers without `clip` keep `hidden`.
    <div ref={root} className="pointer-events-none fixed inset-0 z-[45] overflow-hidden overflow-clip">
      <div ref={safe} className="invisible absolute inset-x-0 bottom-[var(--sa-bottom)] top-[var(--sa-top)]" aria-hidden />
      <div ref={dim} className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-base ease-so motion-reduce:transition-none" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <i
            key={i}
            ref={(el) => { panels.current[i] = el; }}
            className="pointer-events-none absolute left-0 top-0 block origin-top-left touch-none bg-scene will-change-transform"
            style={{ width: PANEL, height: PANEL, transform: i === 0 ? 'scale(60)' : 'scale(0)' }}
          />
        ))}
        {[0, 1, 2, 3].map((i) => (
          <svg
            key={i}
            ref={(el) => { corners.current[i] = el; }}
            width={CORNER}
            height={CORNER}
            viewBox="0 0 16 16"
            className="pointer-events-none absolute left-0 top-0 fill-scene will-change-transform"
          >
            <path d="M0 0H16A16 16 0 0 0 0 16Z" />
          </svg>
        ))}
      </div>
      <div ref={ring} data-on="false" className={cn('so-guide-ring absolute left-0 top-0', !visible && 'invisible')} aria-hidden>
        {step.pulse ? <i className="so-guide-pulse" /> : null}
      </div>
      <div
        ref={bubble}
        className={cn('absolute left-0 top-0 w-[min(20rem,calc(100vw-24px))] opacity-0 will-change-transform', visible ? 'pointer-events-auto' : 'invisible')}
      >
        <i ref={tail} className="absolute left-0 top-0 block h-3 w-3 rounded-[3px] bg-surface" aria-hidden />
        <div
          key={step.key}
          ref={card}
          role="dialog"
          aria-labelledby={titleId}
          aria-describedby={textId}
          tabIndex={-1}
          data-guide-bubble={step.key}
          className="relative max-h-[calc(100dvh-24px)] overflow-y-auto rounded-xl bg-surface p-4 text-ink shadow-sheet outline-none ring-1 ring-line"
        >
          <div className="so-fade-in">
            <h2 id={titleId} className="break-words text-body-l font-extrabold">{title}</h2>
            <p id={textId} className="mt-1 break-words text-body-s font-semibold text-ink-muted">{text}</p>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <Button variant="text" className="-ms-2 min-h-11 px-2" onClick={props.onSkip}>{t('guide.skip')}</Button>
            <span className="ms-auto text-label font-semibold tabular-nums text-ink-muted">{t('path.of', { count: at, goal: total })}</span>
            {step.mustTap ? (
              // For a keyboard or a screen reader, which cannot tap the lit scene: it does the same tap
              <span className="sr-only focus-within:not-sr-only">
                <Button size="sm" className="h-11 px-4" onClick={() => anchorRef.current?.click()}>{t('guide.next')}</Button>
              </span>
            ) : (
              <Button size="sm" className="h-11 px-3.5" onClick={props.onNext}>{t(last ? 'guide.done' : 'guide.next')}</Button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
