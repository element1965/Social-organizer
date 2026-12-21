import { useId, useMemo, type CSSProperties, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { IconChevron } from '../ui2/icons';
import type { Ring } from './circle-store';
import { CHECKPOINT, localDigits } from './growth';

const DOT: Record<Ring, string> = { 1: 'text-node-1', 2: 'text-node-2', 3: 'text-node-3' };
const RINGS: Ring[] = [1, 2, 3];

type HandshakeRowsProps = {
  counts: Record<Ring, number>;
  /** Rings hidden on the graph (switched in People) keep a hollow dot. */
  hiddenRings: Ring[];
  /** "4th–6th: ~N" (useFarRings): the part of the people count beyond the 3rd handshake, beside the title */
  farLabel?: string;
  /** sheet: a card on the feed or the side column; scene: over the graph */
  tone?: 'sheet' | 'scene';
  ref?: Ref<HTMLElement>;
  className?: string;
  style?: CSSProperties;
  inert?: boolean;
};

/**
 * The three handshakes as one block of full-width rows: the name of the handshake, its real count in large
 * digits and a chevron. A tap opens that handshake's list in People, where its ring is shown or hidden on the
 * graph. The 2nd row carries the reference "first × 50 = N" in small type, marked as a simulation.
 */
export function HandshakeRows({ counts, hiddenRings, farLabel, tone = 'sheet', ref, className, style, inert }: HandshakeRowsProps) {
  const { t, i18n } = useTranslation();
  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const scene = tone === 'scene';
  const benchmarkId = useId();

  return (
    <section ref={ref} className={className} style={style} inert={inert} aria-label={t('circle.rings.caption')}>
      <div className={cn('mb-1.5 flex items-baseline justify-between gap-3 px-1 text-label font-bold', scene ? 'text-node-2' : 'text-ink-muted')}>
        <h2 aria-hidden>{t('circle.rings.caption')}</h2>
        {/* 4th to 6th handshakes: one rounded count only, nobody there is named */}
        {farLabel ? <span className="min-w-0 truncate font-semibold">{farLabel}</span> : null}
      </div>
      <ul
        className={cn(
          'overflow-hidden rounded-lg',
          scene
            ? 'divide-y divide-node-1/10 border border-node-1/15 bg-scene-2/[0.86] backdrop-blur-md'
            : 'divide-y divide-line-soft bg-surface shadow-card',
        )}
      >
        {RINGS.map((ring) => {
          const hidden = hiddenRings.includes(ring);
          const label = localDigits(t(`circle.rings.full${ring}`), nf);
          const benchmark = ring === 2 && counts[1] > 0;
          return (
            <li key={ring}>
              <Link
                to={`/people/${ring}`}
                aria-label={t('circle.rings.open', { ring: label, count: counts[ring] })}
                aria-describedby={benchmark ? benchmarkId : undefined}
                className={cn(
                  'so-focus flex min-h-12 w-full items-center gap-3 py-1.5 pe-3 ps-4 text-start transition-colors duration-fast ease-so motion-reduce:transition-none',
                  scene ? 'active:bg-scene-3' : 'active:bg-surface-2',
                )}
              >
                <i className={cn('h-2.5 w-2.5 shrink-0 rounded-full', DOT[ring], hidden ? 'border-2 border-current' : 'bg-current')} aria-hidden />
                <span className="min-w-0 flex-1" aria-hidden>
                  <span className={cn('block break-words text-body-s font-bold', scene ? 'text-node-1' : 'text-ink')}>{label}</span>
                  {/* A reference beside the real 2nd handshake: what it would be if everyone knew 50 people */}
                  {benchmark ? (
                    <span id={benchmarkId} className={cn('mt-0.5 block break-words text-micro font-semibold', scene ? 'text-node-2' : 'text-ink-muted')}>
                      {localDigits(t('circle.growth.modelSecond', { value: nf.format(counts[1] * CHECKPOINT) }), nf)}
                      {' '}
                      {/* The separator stays with the mark, so a wrapped line never ends on a lone dot */}
                      <span className="whitespace-nowrap">
                        {'· '}
                        <span className={scene ? 'text-care-scene' : 'text-care'}>{t('circle.growth.simulation')}</span>
                      </span>
                    </span>
                  ) : null}
                </span>
                <b
                  className={cn('shrink-0 text-title font-extrabold tabular-nums', scene ? 'text-node-1' : 'text-ink')}
                  aria-hidden
                >
                  {nf.format(counts[ring])}
                </b>
                <IconChevron className={cn('h-[18px] w-[18px] shrink-0', scene ? 'text-node-2' : 'text-ink-subtle')} />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
