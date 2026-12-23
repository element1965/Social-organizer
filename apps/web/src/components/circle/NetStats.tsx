import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { formatIsolatedMoney, formatMoney } from '../ui2/format';
import { IconInfo } from './icons';
import { NetFigureSheet } from './NetFigureSheet';
import { Button } from '../ui2/Button';
import { Sheet } from '../ui2/Sheet';

type NetStatsProps = {
  /** null while the figure is loading or unavailable: a placeholder is shown, never 0 */
  people: number | null;
  /** The network figure's sum (useNetworkFigure); only the landing demo ('scene') shows it, the app screens show people only */
  canHelp?: number | null;
  /** Week delta. Not in the API yet (ux-audit §7.1 p.6): hidden while undefined. */
  weekDelta?: number;
  variant: 'header' | 'scene' | 'card';
  className?: string;
};

/** The network totals: people only on the app screens; the landing demo ('scene') also shows the intentions figure. */
export function NetStats({ people, canHelp, weekDelta, variant, className }: NetStatsProps) {
  const { t, i18n } = useTranslation();
  // The plural form needs the plain number; the reader sees it grouped ("12 345")
  const peopleText = (count: number) => t('circle.stats.people', { count }).replace(String(count), new Intl.NumberFormat(i18n.language).format(count));
  // The app screens write the number itself larger than the words around it, wherever the language puts it
  const peopleLarge = (count: number) => {
    const [before, ...after] = t('circle.stats.people', { count }).split(String(count));
    return (
      <>
        {before}
        <b className="me-1 text-h1 font-extrabold">{new Intl.NumberFormat(i18n.language).format(count)}</b>
        {after.join(String(count))}
      </>
    );
  };
  const [open, setOpen] = useState(false);
  // No figure yet (loading, or nothing live or saved): a placeholder, so an empty network (0) stays distinguishable
  const waiting = people == null || (variant === 'scene' && canHelp == null);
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
            {waiting ? pending : peopleText(people ?? 0)}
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
      // The network screen shows no money: people only, the sheet says who they are
      <span className={cn('flex items-baseline gap-1.5 text-start text-body-l font-bold tabular-nums', variant === 'card' ? 'text-ink' : 'text-node-1')}>
        <span>
          {people == null ? <span className="inline-block text-h1">{pending}</span> : peopleLarge(people)}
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
          // The header line is 34px high: a 44px hit area that adds no height (audit H5)
          variant === 'header' && 'relative before:absolute before:inset-x-0 before:-inset-y-[5px]',
          className,
        )}
      >
        {body}
        {waiting ? <span className="sr-only">{t('common.loading')}</span> : null}
      </button>
      {variant === 'scene' ? (
        <NetFigureSheet open={open} onClose={() => setOpen(false)} />
      ) : (
        <Sheet
          open={open}
          onClose={() => setOpen(false)}
          title={t('circle.stats.peopleLabel')}
          description={t('circle.growth.networkExplain')}
          footer={<Button variant="secondary" onClick={() => setOpen(false)}>{t('common.close')}</Button>}
        />
      )}
    </>
  );
}
