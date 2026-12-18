import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui2/Button';
import { Sheet } from '../ui2/Sheet';
import { IconInfo } from './icons';
import { CHECKPOINT, SCALE_MAX, SCALE_MIN, clampScale, localDigits, modelRings, scaleShare } from './growth';

/** The native thumb is 28px wide (styles/typography.css .so-range): marks sit where its centre can go. */
const THUMB = 28;

/** A mark over the track at `share` (0–1), centred on that point in either writing direction. */
function Mark({ share, children, className }: { share: number; children: React.ReactNode; className?: string }) {
  return (
    <span
      className={`pointer-events-none absolute flex w-0 justify-center ${className ?? ''}`}
      style={{ insetInlineStart: `calc(${THUMB / 2}px + ${share} * (100% - ${THUMB}px))` }}
      aria-hidden
    >
      {children}
    </span>
  );
}

/**
 * "Your network's potential": a 1–150 scale of the first handshake. The dot is the real number of people in
 * my first handshake and does not move; the slider starts there and models the network to the 3rd handshake
 * if everyone knew that many people (k, k², k³), marked as a simulation. A checkpoint sits at 50.
 */
export function NetworkPotential({ real }: { real: number }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const start = clampScale(real);
  const [value, setValue] = useState(start);
  // The slider follows the real number until the person moves it
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) setValue(start);
  }, [start]);

  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const rings = modelRings(value);
  const dotShare = scaleShare(Math.min(real, SCALE_MAX));

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="so-focus -mx-1 flex items-center gap-1.5 rounded-md px-1 text-start"
      >
        <b className="text-body font-bold tracking-tight text-ink">{t('circle.growth.potentialTitle')}</b>
        <IconInfo className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
      </button>

      <div className="relative mt-6">
        {/* The real number: a fixed dot over the track with its label above */}
        <Mark share={dotShare} className="-top-5 flex-col items-center">
          <span className="whitespace-nowrap text-micro font-bold tabular-nums text-ink">{t('circle.growth.yours', { value: nf.format(real) })}</span>
        </Mark>
        <Mark share={dotShare} className="top-[9px]">
          <i className="block h-2.5 w-2.5 shrink-0 rounded-full bg-ink ring-2 ring-surface" />
        </Mark>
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
          className="so-range relative block w-full"
        />
        {/* The checkpoint at 50, below the track */}
        <Mark share={scaleShare(CHECKPOINT)} className="top-[18px] flex-col items-center">
          <i className="block h-2 w-px bg-ink-muted" />
          <span className="text-micro font-bold tabular-nums text-ink-muted">{nf.format(CHECKPOINT)}</span>
        </Mark>
        <div className="mt-1 flex justify-between text-micro font-semibold tabular-nums text-ink-subtle" aria-hidden>
          <span>{nf.format(SCALE_MIN)}</span>
          <span>{nf.format(SCALE_MAX)}</span>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-micro font-bold uppercase tracking-wide text-care">{t('circle.growth.simulation')}</span>
      </div>
      <dl className="mt-1 grid grid-cols-3 gap-2">
        {([1, 2, 3] as const).map((ring) => (
          // Long ring names (Arabic, Thai, Vietnamese…) wrap; the figure stays on the tile's bottom line
          <div key={ring} className="flex min-w-0 flex-col justify-between rounded-md bg-surface-2 px-2 py-1.5">
            <dt className="break-words text-micro font-semibold text-ink-muted"><span aria-hidden>{localDigits(t(`circle.rings.short${ring}`), nf)}</span><span className="sr-only">{t(`circle.rings.full${ring}`)}</span></dt>
            <dd className="truncate text-body font-extrabold tabular-nums tracking-tight text-ink">
              <bdi>{nf.format(rings[ring - 1] ?? 0)}</bdi>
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
