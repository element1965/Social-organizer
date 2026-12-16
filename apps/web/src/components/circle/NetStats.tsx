import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { groupNumber } from '@so/shared';
import { formatIsolatedMoney, formatMoney } from '../ui2/format';
import { IconInfo } from './icons';
import { NetFigureSheet } from './NetFigureSheet';

type NetStatsProps = {
  /** null while the figure is loading or unavailable: a placeholder is shown, never 0 */
  people: number | null;
  /** The network figure's sum: what everyone up to the 6th handshake can still give (useNetworkFigure); null as above */
  canHelp: number | null;
  /** Week delta. Not in the API yet (ux-audit §7.1 p.6): hidden while undefined. */
  weekDelta?: number;
  variant: 'header' | 'scene' | 'card';
  className?: string;
};

/** The network totals with an explanation of the intentions figure. */
export function NetStats({ people, canHelp, weekDelta, variant, className }: NetStatsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // No figure yet (loading, or nothing live or saved): a placeholder, so an empty network (0) stays distinguishable
  const waiting = people == null || canHelp == null;
  const pending = (
    <span className="inline-block h-4 w-16 animate-pulse rounded-sm bg-line align-middle motion-reduce:animate-none" aria-hidden />
  );
  const delta = weekDelta && weekDelta > 0 ? t('circle.stats.weekDelta', { amount: formatIsolatedMoney(weekDelta) }) : null;

  if (people === 0) return null;

  const body =
    variant === 'scene' ? (
      // The name of the sum takes a line of its own under the two numbers: beside the sum it wrapped on a phone (audit A5)
      <span className="block w-full text-start">
        <span className="flex items-end justify-between gap-3">
          <b className="block min-w-0 truncate text-[17px] font-extrabold tracking-tight text-node-1">
            {waiting ? pending : t('circle.stats.people', { count: people ?? 0 })}
          </b>
          <b className="block shrink-0 text-h3 font-extrabold tabular-nums text-node-1">{waiting ? pending : <bdi dir="ltr">{formatMoney(canHelp ?? 0)}</bdi>}</b>
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-1 text-label font-semibold text-node-2">
            {t('circle.stats.canHelp')}
            <IconInfo className="h-3.5 w-3.5 shrink-0" />
          </span>
          {delta ? <span className="shrink-0 text-label font-bold text-care-scene">{delta}</span> : null}
        </span>
      </span>
    ) : (
      <span className={cn('flex items-baseline gap-1.5 text-start text-body font-bold tabular-nums', variant === 'card' ? 'text-ink' : 'text-node-1')}>
        <span>
          {waiting ? pending : t('circle.stats.summary', {
            count: people,
            people: groupNumber(people),
            amount: formatIsolatedMoney(canHelp),
          })}
          {delta ? <span className={cn('block text-label', variant === 'card' ? 'text-care' : 'text-care-scene')}>{delta}</span> : null}
        </span>
        <IconInfo className="h-3.5 w-3.5 shrink-0 self-center" />
      </span>
    );

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={cn(
          'so-focus block w-full',
          variant === 'card' && 'rounded-xl bg-surface p-4 shadow-card',
          variant !== 'card' && 'rounded-md',
          className,
        )}
      >
        {body}
        {waiting ? <span className="sr-only">{t('common.loading')}</span> : null}
      </button>
      <NetFigureSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}
