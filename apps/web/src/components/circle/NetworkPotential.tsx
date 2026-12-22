import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui2/Button';
import { Sheet } from '../ui2/Sheet';
import { IconInfo } from './icons';
import { CHECKPOINT, SCALE_MAX, SCALE_MIN, clampScale, localDigits, modelRings, scaleShare, sliderStart } from './growth';

/** The native thumb is 28px wide (styles/typography.css .so-range, both engines): marks sit where its centre can go. */
const THUMB = 28;

/** The point of the track at `share` (0–1): where the thumb's centre is at that value. */
const trackPoint = (share: number) => `calc(${THUMB / 2}px + ${share} * (100% - ${THUMB}px))`;

/** A mark over the track at `share` (0–1), centred on that point in either writing direction. */
function Mark({ share, children, className }: { share: number; children: React.ReactNode; className?: string }) {
  return (
    <span
      className={`pointer-events-none absolute flex w-0 justify-center ${className ?? ''}`}
      style={{ insetInlineStart: trackPoint(share) }}
      aria-hidden
    >
      {children}
    </span>
  );
}

/**
 * "Your network's potential": a 1–150 scale of the first handshake. The dot is the real number of people in
 * my first handshake and does not move; the slider starts there (at 50 for an empty network, whose dot sits at
 * 0) and models the network to the 3rd handshake if everyone knew that many people (k, k², k³), marked as a
 * simulation. A checkpoint sits at 50. `real` is null while the figure is not known yet: no dot, no figures.
 */
export function NetworkPotential({ real }: { real: number | null }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const known = real != null;
  const start = sliderStart(real ?? 0);
  const [value, setValue] = useState(start);
  // The slider follows the real number until the person moves it
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) setValue(start);
  }, [start]);

  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const rings = modelRings(value);
  const dotShare = scaleShare(Math.min(real ?? 0, SCALE_MAX));
  const showFigures = known || moved.current;

  return (
    <div data-guide="potential">
      {/* 22px of text, a 44px hit area (before:) that adds no height */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="so-focus relative -mx-1 flex items-center gap-1.5 rounded-md px-1 text-start before:absolute before:inset-x-0 before:-inset-y-[11px]"
      >
        <b className="text-body font-bold tracking-tight text-ink">{t('circle.growth.potentialTitle')}</b>
        <IconInfo className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
      </button>

      <div className="relative mt-6">
        {/* The real number's label: over its dot in the middle of the scale, flush with the track's edge at either end,
            so it never hangs past the card (two spacers share the free room in the ratio of the dot's place) */}
        {known ? (
          <span className="pointer-events-none absolute inset-x-0 -top-5 flex" aria-hidden>
            <span style={{ flexGrow: dotShare }} />
            <span className="whitespace-nowrap text-micro font-bold tabular-nums text-ink">{t('circle.growth.yours', { value: nf.format(real ?? 0) })}</span>
            <span style={{ flexGrow: 1 - dotShare }} />
          </span>
        ) : null}
        {/* 44px high for the finger, centred on a 28px box: the block keeps its 28px of height */}
        <div className="relative h-7">
          <input
            id={id}
            type="range"
            min={SCALE_MIN}
            max={SCALE_MAX}
            step={1}
            value={value}
            onChange={(event) => {
              moved.current = true;
              setValue(clampScale(Number(event.target.value)));
            }}
            aria-label={t('circle.growth.sliderLabel')}
            aria-valuetext={t('circle.growth.valueText', { value: nf.format(value) })}
            className="so-range absolute inset-x-0 -top-2 block w-full"
            // No fill while the figure is unknown: it would show a value nobody has
            style={{ '--so-range-fill': showFigures ? trackPoint(scaleShare(value)) : '0px' } as CSSProperties}
          />
        </div>
        {/* The real number: a ring drawn above the thumb, so it stays visible when the thumb sits on it */}
        {known ? (
          <Mark share={dotShare} className="top-2 z-10">
            <i className="block h-3 w-3 shrink-0 rounded-full border-[3px] border-ink bg-surface" />
          </Mark>
        ) : null}
        {/* The checkpoint at 50, below the track */}
        <Mark share={scaleShare(CHECKPOINT)} className="top-[18px] flex-col items-center">
          <i className="block h-2 w-px bg-ink-muted" />
          <span className="text-micro font-bold tabular-nums text-ink-muted">{nf.format(CHECKPOINT)}</span>
        </Mark>
        {/* The ends of the scale on the line of the checkpoint's figure */}
        <div className="pointer-events-none -mt-0.5 flex justify-between text-micro font-semibold tabular-nums text-ink-subtle" aria-hidden>
          <span>{nf.format(SCALE_MIN)}</span>
          <span>{nf.format(SCALE_MAX)}</span>
        </div>
      </div>

      {/* What the tiles assume, with the simulation mark on the same line (it wraps as a whole word, no separator) */}
      <p className="mt-3 flex flex-wrap items-baseline justify-between gap-x-2 text-micro font-semibold text-ink-muted">
        <span>{showFigures ? localDigits(t('circle.growth.modelCaption', { count: value }), nf) : null}</span>
        <span className="whitespace-nowrap font-bold text-care">{t('circle.growth.simulation')}</span>
      </p>
      {/* Each column is at least as wide as its figure, so no figure is ever cut; the rest of the room is shared */}
      <dl className="mt-1 grid grid-cols-[repeat(3,minmax(min-content,1fr))] gap-2">
        {([1, 2, 3] as const).map((ring) => (
          // Long ring names (Arabic, Thai, Vietnamese…) wrap; the figure stays whole on the tile's bottom line
          <div key={ring} className="flex min-w-0 flex-col justify-between rounded-md bg-surface-2 px-2 py-1">
            <dt className="text-micro font-semibold text-ink-muted [overflow-wrap:anywhere]"><span aria-hidden>{localDigits(t(`circle.rings.short${ring}`), nf)}</span><span className="sr-only">{t(`circle.rings.full${ring}`)}</span></dt>
            <dd className="whitespace-nowrap text-body font-extrabold tabular-nums tracking-tight text-ink">
              {showFigures ? (
                <bdi>{nf.format(rings[ring - 1] ?? 0)}</bdi>
              ) : (
                <span className="inline-block h-4 w-10 animate-pulse rounded-sm bg-line align-middle motion-reduce:animate-none" aria-hidden />
              )}
            </dd>
          </div>
        ))}
      </dl>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('circle.growth.potentialTitle')}
        description={t('circle.growth.potentialExplain')}
        footer={
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {t('common.close')}
          </Button>
        }
      />
    </div>
  );
}
