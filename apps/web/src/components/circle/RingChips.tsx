import { useMemo, type CSSProperties, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { Chip } from '../ui2/Chip';
import type { Ring } from './circle-store';
import { IconAim } from './icons';
import { CHECKPOINT, localDigits } from './growth';

const DOT: Record<Ring, string> = { 1: 'text-node-1', 2: 'text-node-2', 3: 'text-node-3' };

type RingChipsProps = {
  /** null while there is no figure: placeholders, never 0 */
  counts: Record<Ring, number> | null;
  /** Rings hidden on the graph (switched in People) are marked with a hollow dot. */
  hiddenRings: Ring[];
  /** The far chip ("4th–6th: ~N", useFarRings): the part of the header's people count beyond the 3rd ring */
  farLabel?: string;
  /** The expanded graph: one row of counters, without the caption, the far count and the reference line. */
  compact?: boolean;
  /** "Back to me" button at the end of the row. Omit to hide it. */
  onSelf?: () => void;
  ref?: Ref<HTMLDivElement>;
  className?: string;
  style?: CSSProperties;
  inert?: boolean;
};

/**
 * Ring counters on the scene ("● 9 1st") and the "Back to me" button. A one-word caption above the
 * chips says what the rings are, so "1st / 2nd / 3rd" reads without the intro; aria-labels carry the full text.
 * A tap opens People for the ring; the switch that shows or hides a ring on the graph is in that list.
 * `compact` is the handshake block (HandshakeRows) folded into one row, for the expanded graph.
 */
export function RingChips({ counts, farLabel, hiddenRings, compact = false, onSelf, ref, className, style, inert }: RingChipsProps) {
  const { t, i18n } = useTranslation();
  const rings: Ring[] = [1, 2, 3];
  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);

  return (
    <div ref={ref} data-guide="rings" className={className} style={style} inert={inert}>
      {compact ? null : (
        <p className="mb-1 flex items-baseline justify-between gap-3 px-1 text-micro font-bold text-node-2">
          <span aria-hidden>{t('circle.rings.caption')}</span>
          {/* 4th to 6th rings: one rounded count only, nobody there is named */}
          {farLabel ? <span className="truncate">{farLabel}</span> : null}
        </p>
      )}
      <div className={cn('flex gap-2', compact ? 'items-stretch' : 'items-center')}>
        {rings.map((ring) => {
          const hidden = hiddenRings.includes(ring);
          const label = localDigits(t(`circle.rings.chip${ring}`), nf);
          const dot = <i className={cn('h-2 w-2 shrink-0 rounded-full', DOT[ring], hidden ? 'border border-current' : 'bg-current')} aria-hidden />;
          const number = (
            <b className="shrink-0 text-caption font-extrabold tabular-nums tracking-tight text-node-1">
              {counts ? nf.format(counts[ring]) : <span className="inline-block h-3 w-4 animate-pulse rounded-sm bg-node-1/20 align-middle motion-reduce:animate-none" />}
            </b>
          );
          return (
            <Link
              key={ring}
              to={`/people/${ring}`}
              aria-label={counts ? t('circle.rings.open', { ring: t(`circle.rings.full${ring}`), count: counts[ring] }) : t(`circle.rings.full${ring}`)}
              className={cn(
                'so-focus relative inline-flex min-w-[46px] items-center justify-center gap-1 whitespace-nowrap rounded-md border border-node-1/15 bg-scene-2/[0.86] text-micro font-bold text-node-2 backdrop-blur-md before:absolute before:-inset-y-1.5 before:inset-x-0',
                compact ? 'min-h-[34px] px-2 py-1' : 'h-[34px] px-2.5',
              )}
            >
              {compact ? (
                // Where the ring's name does not fit beside a long number (a narrow phone, a large network), it goes
                // under the number; nothing is cut
                <span className="flex min-w-0 flex-wrap items-center justify-center gap-x-1 leading-4">
                  <span className="flex items-center gap-1">{dot}{number}</span>
                  <span>{label}</span>
                </span>
              ) : (
                <>
                  {dot}
                  {number}
                  <span className="min-w-0 truncate">{label}</span>
                </>
              )}
            </Link>
          );
        })}
        {onSelf ? (
          // On a phone only the icon: three counters with three-digit numbers already fill the row
          <Chip
            variant="onscene"
            aria-label={t('circle.toSelf')}
            title={t('circle.toSelf')}
            className="ms-auto shrink-0 text-node-1 backdrop-blur-md max-sm:w-[34px] max-sm:min-w-0 max-sm:px-0 max-sm:before:-start-1 max-sm:before:-end-2"
            onClick={onSelf}
          >
            <IconAim className="h-4 w-4" />
            <span className="max-sm:hidden">{t('circle.toSelf')}</span>
          </Chip>
        ) : null}
      </div>
      {/* A reference beside the real 2nd handshake: what it would be if everyone knew 50 people (a simulation) */}
      {!compact && counts && counts[1] > 0 ? (
        // Wraps instead of cutting the longer reference; the dot stays at the end of its line, never starts one
        <p className="mt-1 px-1 text-micro font-semibold text-node-2">
          <span className="whitespace-nowrap">
            {localDigits(t('circle.rings.chip2'), nf)} <b className="font-extrabold tabular-nums text-node-1">{nf.format(counts[2])}</b>
            {' ·'}
          </span>{' '}
          {localDigits(t('circle.growth.modelSecond', { value: nf.format(counts[1] * CHECKPOINT) }), nf)}{' '}
          <span className="whitespace-nowrap font-bold text-care-scene">{t('circle.growth.simulation')}</span>
        </p>
      ) : null}
    </div>
  );
}
