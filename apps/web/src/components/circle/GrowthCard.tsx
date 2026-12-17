import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { raiseActionError } from '../../lib/errors';
import { useGrowth } from '../../hooks/useGrowth';
import { Button } from '../ui2/Button';
import { NetworkBar } from './NetworkBar';
import { NetworkPotential } from './NetworkPotential';
import { quietLine } from './growth';

/**
 * The network block on the «Сеть» tab: the potential scale, the bar to 10 000, how many of my people bring
 * nobody new yet, and "Remind them". No money here.
 */
export function GrowthCard({ people, first }: { people: number | null; first: number | null }) {
  const { t, i18n } = useTranslation();
  const utils = trpc.useUtils();
  const growth = useGrowth();
  const data = growth.data;
  const remind = trpc.growth.remind.useMutation({
    onSettled: () => void utils.growth.firstHandshake.invalidate(),
    onError: (error) => raiseActionError(error),
  });
  const date = useMemo(() => new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'long' }), [i18n.language]);

  // The dot comes from the network figure (also its saved copy, so a cold start or offline shows it at once);
  // the growth query only adds the quiet line and the button
  const real = first ?? data?.total ?? 0;
  const line = data ? quietLine(data.quiet, data.total) : { kind: 'none' as const };
  const sentNow = remind.data?.status === 'sent';
  const availableAt = remind.data && 'availableAt' in remind.data ? remind.data.availableAt : data?.availableAt ?? null;

  return (
    <section className="rounded-xl bg-surface p-4 shadow-card" aria-label={t('circle.growth.potentialTitle')}>
      <NetworkPotential real={real} />
      {people != null ? <NetworkBar people={people} className="mt-4" /> : null}
      {line.kind !== 'none' ? (
        <div className="mt-3">
          <p className="text-caption font-semibold text-ink-muted">
            {line.kind === 'percent'
              ? t('circle.growth.quietPercent', { percent: line.percent })
              : t('circle.growth.quietCount', { count: line.count, total: line.total })}
          </p>
          {sentNow ? (
            <p className="mt-2 text-caption font-bold text-care" role="status">{t('circle.growth.remindSent')}</p>
          ) : null}
          {availableAt ? (
            <p className="mt-2 text-label font-semibold text-ink-muted">
              {t('circle.growth.remindAgain', { date: date.format(new Date(availableAt)) })}
            </p>
          ) : data && data.remindable === 0 ? (
            <p className="mt-2 text-label font-semibold text-ink-muted">{t('circle.growth.remindDone')}</p>
          ) : (
            <Button
              variant="secondary"
              size="md"
              className="mt-2"
              disabled={remind.isPending}
              onClick={() => remind.mutate()}
            >
              {t('circle.growth.remind')}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}
