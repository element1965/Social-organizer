import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';

/** One grey bar of a placeholder, the look of the Circle's pending figures (HandshakeRows, NetStats). */
export function SkeletonBar({ className }: { className?: string }) {
  return <span aria-hidden className={cn('block animate-pulse rounded-sm bg-line motion-reduce:animate-none', className)} />;
}

export type SkeletonShape = 'rows' | 'card' | 'form';

type SkeletonProps = {
  /** One shape, or several stacked in order (a card above rows) */
  variant: SkeletonShape | SkeletonShape[];
  /** rows: how many */
  count?: number;
  /** rows: a round avatar at the start of each row */
  avatar?: boolean;
  /** Without its own surface, for a spot that already sits on one */
  bare?: boolean;
  className?: string;
};

const WIDTHS = ['w-3/5', 'w-1/2', 'w-2/3'];

/**
 * A quiet placeholder shaped like the content that will come: rows of a list, a card with a big number, or a
 * form. It holds about the room of that content, so nothing jumps when it arrives. Read out once as "Loading".
 */
export function Skeleton({ variant, count = 3, avatar = true, bare = false, className }: SkeletonProps) {
  const { t } = useTranslation();
  const shapes = Array.isArray(variant) ? variant : [variant];
  return (
    <div role="status" className={cn('flex flex-col gap-3', className)}>
      <span className="sr-only">{t('common.loading')}</span>
      {shapes.map((shape, index) => {
        if (shape === 'rows') {
          return (
            <div key={index} aria-hidden className={cn('divide-y divide-line-soft overflow-hidden', !bare && 'rounded-lg bg-surface shadow-card')}>
              {Array.from({ length: count }, (_, row) => (
                <div key={row} className="flex min-h-row items-center gap-3 px-4 py-2">
                  {avatar ? <SkeletonBar className="h-10 w-10 shrink-0 rounded-full" /> : null}
                  <span className="min-w-0 flex-1">
                    <SkeletonBar className={cn('h-3.5', WIDTHS[row % WIDTHS.length])} />
                    <SkeletonBar className="mt-2 h-3 w-1/3" />
                  </span>
                </div>
              ))}
            </div>
          );
        }
        if (shape === 'card') {
          return (
            <div key={index} aria-hidden className={cn('p-4', !bare && 'rounded-xl bg-surface shadow-card')}>
              <SkeletonBar className="h-5 w-1/2" />
              <SkeletonBar className="mt-2.5 h-3.5 w-3/4" />
              <SkeletonBar className="mt-4 h-9 w-32" />
            </div>
          );
        }
        return (
          <div key={index} aria-hidden className={cn(!bare && 'rounded-xl bg-surface p-4 shadow-card')}>
            <SkeletonBar className="h-3.5 w-28" />
            <SkeletonBar className="mt-2 h-14 w-full rounded-lg" />
            <SkeletonBar className="mt-5 h-14 w-full rounded-lg" />
          </div>
        );
      })}
    </div>
  );
}
