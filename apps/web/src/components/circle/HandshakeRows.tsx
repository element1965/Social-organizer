import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { IconChevron } from '../ui2/icons';
import type { Ring } from './circle-store';
import { CHECKPOINT, localDigits } from './growth';

const DOT: Record<Ring, string> = { 1: 'text-node-1', 2: 'text-node-2', 3: 'text-node-3' };
const RINGS: Ring[] = [1, 2, 3];

type HandshakeRowsProps = {
  /** null while there is no figure (loading, nothing live or saved): placeholders, never 0 */
  counts: Record<Ring, number> | null;
  /** Rings hidden on the graph (switched in People) keep a hollow dot. */
  hiddenRings: Ring[];
  /** "4th–6th: ~N" (useFarRings): the part of the people count beyond the 3rd handshake, beside the title */
  farLabel?: string;
  className?: string;
};

/**
 * The three handshakes as one block of full-width rows under the heading "Handshakes": "1st", its real count in
 * large digits and a chevron. A tap opens that handshake's list in People, where its ring is shown or hidden on the
 * graph. The 2nd row carries the reference "if everyone knew 50 people: N" in small type, marked as a simulation.
 * A card of the feed and the side column; the expanded graph shows the same counts as one row (RingChips compact).
 */
export function HandshakeRows({ counts, hiddenRings, farLabel, className }: HandshakeRowsProps) {
  const { t, i18n } = useTranslation();
  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const benchmarkId = useId();

  return (
    <section data-guide="rings" className={className} aria-label={t('circle.rings.caption')}>
      <div className="mb-2 flex items-baseline justify-between gap-3 px-1 text-label font-bold text-ink-muted">
        <h2 className="text-title font-extrabold text-ink" aria-hidden>{t('circle.rings.caption')}</h2>
        {/* 4th to 6th handshakes: one rounded count only, nobody there is named */}
        {farLabel ? <span className="min-w-0 truncate font-semibold">{farLabel}</span> : null}
      </div>
      <ul className="divide-y divide-line-soft overflow-hidden rounded-lg bg-surface shadow-card">
        {RINGS.map((ring) => {
          const hidden = hiddenRings.includes(ring);
          const label = localDigits(t(`circle.rings.full${ring}`), nf);
          const benchmark = ring === 2 && counts && counts[1] > 0 ? counts[1] * CHECKPOINT : null;
          return (
            <li key={ring}>
              <Link
                to={`/people/${ring}`}
                aria-label={counts ? t('circle.rings.open', { ring: label, count: counts[ring] }) : label}
                aria-describedby={benchmark != null ? benchmarkId : undefined}
                className="so-focus flex min-h-11 w-full items-center gap-3 py-1 pe-3 ps-4 text-start transition-colors duration-fast ease-so active:bg-surface-2 motion-reduce:transition-none"
              >
                <i className={cn('h-2.5 w-2.5 shrink-0 rounded-full', DOT[ring], hidden ? 'border-2 border-current' : 'bg-current')} aria-hidden />
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3" aria-hidden>
                  <span className="max-w-full shrink-0 break-words text-body font-bold text-ink">
                    {localDigits(t(`circle.rings.short${ring}`), nf)}
                  </span>
                  {/* A reference beside the real 2nd handshake: what it would be if everyone knew 50 people. It goes under the
                      name where there is less than basis-32 of room. */}
                  {benchmark != null ? (
                    <span id={benchmarkId} className="min-w-0 flex-1 basis-32 break-words text-micro font-semibold text-ink-muted">
                      {localDigits(t('circle.growth.modelSecond', { value: nf.format(benchmark) }), nf)}
                      {' '}
                      {/* The mark in its own colour, no separator: a wrapped line never starts with a lone dot */}
                      <span className="whitespace-nowrap font-bold text-care">
                        {t('circle.growth.simulation')}
                      </span>
                    </span>
                  ) : null}
                </span>
                <b className="shrink-0 text-title font-extrabold tabular-nums text-ink" aria-hidden>
                  {counts ? nf.format(counts[ring]) : <span className="inline-block h-5 w-8 animate-pulse rounded-sm bg-line align-middle motion-reduce:animate-none" />}
                </b>
                <IconChevron className="h-[18px] w-[18px] shrink-0 text-ink-subtle" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
