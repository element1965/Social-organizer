import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { raiseActionError } from '../../lib/errors';
import { useGrowth } from '../../hooks/useGrowth';
import { Button } from '../ui2/Button';
import { NetworkBar } from './NetworkBar';
import { NetworkPotential } from './NetworkPotential';
import { localDigits, quietLine } from './growth';

/**
 * The network block on the «Сеть» tab: the potential scale, the bar to 10 000, how many of my people have no
 * connection besides me yet, and "Remind them". No money here.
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
  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);

  // The dot comes from the network figure (also its saved copy, so a cold start or offline shows it at once);
  // the growth query only adds the quiet line and the button. Neither known yet: no dot and no figures.
  const real = first ?? data?.total ?? null;
  const line = data ? quietLine(data.quiet, data.total) : { kind: 'none' as const };
  const pressed = remind.data?.status;
  const availableAt = remind.data && 'availableAt' in remind.data ? remind.data.availableAt : data?.availableAt ?? null;
  // A press that reached nobody keeps saying so (instead of the button) until the card is mounted again
  const nobody = pressed === 'nobody' || (!availableAt && data != null && data.remindable === 0);

  // What the last press did, or why there is no button: one live region that is always there, so the answer is read out
  const result = remind.data?.status === 'sent' ? localDigits(t('circle.growth.remindSent', { count: remind.data.sent }), nf) : null;
  const again = availableAt ? t('circle.growth.remindAgain', { date: date.format(new Date(availableAt)) }) : null;

  return (
    <section className="rounded-xl bg-surface p-4 shadow-card" aria-label={t('circle.growth.potentialTitle')}>
      <NetworkPotential real={real} />
      {people != null ? (
        <NetworkBar people={people} className="mt-3" />
      ) : (
        // The bar's own two lines, so the card does not grow when the figure arrives
        <div className="mt-3" aria-hidden>
          <p className="text-body-s">
            <span className="inline-block h-3.5 w-36 animate-pulse rounded-sm bg-line align-middle motion-reduce:animate-none" />
          </p>
          <div className="mt-1.5 h-2 rounded-sm bg-surface-2" />
        </div>
      )}
      {line.kind !== 'none' ? (
        <div className="mt-3">
          <p className="text-caption font-semibold text-ink-muted">
            {line.kind === 'percent'
              ? t('circle.growth.quietPercent', { percent: line.percent })
              : t('circle.growth.quietCount', { count: line.count, total: line.total })}
            {/* The reason only when at least half are quiet, and not right after the reminder went out */}
            {line.why && pressed !== 'sent' ? <> {t('circle.growth.quietWhy')}</> : null}
          </p>
          <div role="status">
            {result ? <p className="mt-2 text-caption font-bold text-care">{result}</p> : null}
            {again ? (
              <p className="mt-2 text-label font-semibold text-ink-muted">{again}</p>
            ) : nobody ? (
              <p className="mt-2 text-label font-semibold text-ink-muted">{t('circle.growth.remindNobody')}</p>
            ) : null}
          </div>
          {!again && !nobody ? (
            <Button
              variant="secondary"
              size="md"
              className="mt-2"
              disabled={remind.isPending}
              onClick={() => remind.mutate()}
            >
              {t('circle.growth.remind')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
