import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { raiseActionError } from '../../lib/errors';
import { useGrowth } from '../../hooks/useGrowth';
import { cn } from '../../lib/utils';
import { Button } from '../ui2/Button';
import { NetworkPotential } from './NetworkPotential';
import { localDigits, quietFigure } from './growth';

/** A real figure in large digits with its name under it; `className` sets its share of the row. */
function Figure({ value, label, className }: { value: ReactNode; label: string; className: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col-reverse justify-end', className)}>
      <dt className="mt-1 text-label font-semibold text-balance text-ink-muted [overflow-wrap:anywhere]">{label}</dt>
      <dd className="whitespace-nowrap text-title font-extrabold tabular-nums text-ink">{value}</dd>
    </div>
  );
}

/**
 * Two cards on the «Сеть» tab. The first holds what is real: how many people are in my network, how many of my
 * people have no connection besides me yet, and "Remind them". The second is the example with the slider, a
 * model, so no real figure stands under its heading. No money here. `people` is null while it is loading, and
 * absent where the screen already shows that figure beside the card (the desktop column).
 */
export function GrowthCard({ people, first }: { people?: number | null; first: number | null }) {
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
  const pf = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'percent' }), [i18n.language]);

  // The dot comes from the network figure (also its saved copy, so a cold start or offline shows it at once);
  // the growth query only adds the quiet figure and the button. Neither known yet: no dot and no figures.
  const real = first ?? data?.total ?? null;
  const quiet = data ? quietFigure(data.quiet, data.total) : { kind: 'none' as const };
  const pressed = remind.data?.status;
  const availableAt = remind.data && 'availableAt' in remind.data ? remind.data.availableAt : data?.availableAt ?? null;
  // A press that reached nobody keeps saying so (instead of the button) until the card is mounted again
  const nobody = pressed === 'nobody' || (!availableAt && data != null && data.remindable === 0);

  // What the last press did, or why there is no button: one live region that is always there, so the answer is read out
  const result = remind.data?.status === 'sent' ? localDigits(t('circle.growth.remindSent', { count: remind.data.sent }), nf) : null;
  const again = availableAt ? t('circle.growth.remindAgain', { date: date.format(new Date(availableAt)) }) : null;

  return (
    <>
      {people !== undefined || quiet.kind !== 'none' ? (
        <section className="mb-3 rounded-xl bg-surface p-4 shadow-card" aria-label={t(people !== undefined ? 'circle.stats.peopleLabel' : 'circle.growth.quietLabel')}>
          <dl className="flex gap-4">
            {people !== undefined ? (
              <Figure
                className="flex-1"
                label={t('circle.stats.peopleLabel')}
                value={people != null
                  ? nf.format(people)
                  : (
                    <>
                      <span className="inline-block h-5 w-12 animate-pulse rounded-sm bg-line align-middle motion-reduce:animate-none" aria-hidden />
                      <span className="sr-only">{t('common.loading')}</span>
                    </>
                  )}
              />
            ) : null}
            {quiet.kind !== 'none' ? (
              <>
                <Figure
                  // The longer name gets more of the row; a line between the two figures
                  className={cn('flex-[1.3]', people !== undefined && 'border-s border-line-soft ps-4')}
                  label={t('circle.growth.quietLabel')}
                  value={quiet.kind === 'percent'
                    ? pf.format(quiet.percent / 100)
                    : t('circle.growth.quietOf', { quiet: nf.format(quiet.count), total: nf.format(quiet.total) })}
                />
              </>
            ) : null}
          </dl>
          {quiet.kind !== 'none' ? (
            <>
              <div role="status">
                {result ? <p className="mt-3 text-label font-bold text-care">{result}</p> : null}
                {again || nobody ? (
                  <p className={result ? 'mt-1 text-label font-semibold text-ink-muted' : 'mt-3 text-label font-semibold text-ink-muted'}>
                    {again ?? t('circle.growth.remindNobody')}
                  </p>
                ) : null}
              </div>
              {!again && !nobody ? (
                <Button
                  variant="secondary"
                  size="md"
                  className="mt-3 w-full"
                  disabled={remind.isPending}
                  onClick={() => remind.mutate()}
                >
                  {t('circle.growth.remind')}
                </Button>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
      <section className="rounded-xl bg-surface p-4 shadow-card" aria-label={t('circle.growth.potentialTitle')}>
        <NetworkPotential real={real} />
      </section>
    </>
  );
}
