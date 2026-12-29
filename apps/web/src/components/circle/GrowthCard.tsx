import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { raiseActionError } from '../../lib/errors';
import { useGrowth } from '../../hooks/useGrowth';
import { cn } from '../../lib/utils';
import { Button } from '../ui2/Button';
import { NetworkPotential } from './NetworkPotential';
import { localDigits, quietFigure } from './growth';

/**
 * A real figure in large digits with a short name under it; `className` sets its share of the row. The short name
 * leaves out who is counted, so a screen reader gets the full one.
 */
function Figure({ value, label, fullLabel, className }: { value: ReactNode; label: string; fullLabel: string; className: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col-reverse justify-end', className)}>
      <dt className="mt-1 text-label font-semibold text-balance text-ink-muted [overflow-wrap:anywhere]">
        <span aria-hidden>{label}</span>
        <span className="sr-only">{fullLabel}</span>
      </dt>
      <dd className="whitespace-nowrap text-title font-extrabold tabular-nums text-ink">{value}</dd>
    </div>
  );
}

/**
 * The first card under the graph on the «Сеть» tab: how many people are in my network, how many of my people have no
 * connection besides me yet, and "Remind". Real figures only, no money. `people` is null while it is loading.
 */
export function NetworkFiguresCard({ people }: { people: number | null }) {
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

  const quiet = data ? quietFigure(data.quiet, data.total) : { kind: 'none' as const };
  const pressed = remind.data?.status;
  const availableAt = remind.data && 'availableAt' in remind.data ? remind.data.availableAt : data?.availableAt ?? null;
  // A press that reached nobody keeps saying so (instead of the button) until the card is mounted again
  const nobody = pressed === 'nobody' || (!availableAt && data != null && data.remindable === 0);

  // What the last press did, or why there is no button: one live region that is always there, so the answer is read out
  const result = remind.data?.status === 'sent' ? localDigits(t('circle.growth.remindSent', { count: remind.data.sent }), nf) : null;
  const again = availableAt ? t('circle.growth.remindAgain', { date: date.format(new Date(availableAt)) }) : null;

  const showButton = quiet.kind !== 'none' && !again && !nobody;

  return (
    <section className="mb-3 rounded-xl bg-surface px-4 py-3 shadow-card" aria-label={t('circle.stats.peopleLabel')}>
      {/* One row: the figures and the button. A button too long for the row wraps under them at full width. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <dl className="flex min-w-0 flex-[999_1_11rem] gap-3">
          <Figure
            className="flex-1"
            label={t('circle.stats.peopleShortLabel')}
            fullLabel={t('circle.stats.peopleLabel')}
            value={people != null
              ? nf.format(people)
              : (
                <>
                  <span className="inline-block h-5 w-12 animate-pulse rounded-sm bg-line align-middle motion-reduce:animate-none" aria-hidden />
                  <span className="sr-only">{t('common.loading')}</span>
                </>
              )}
          />
          {quiet.kind !== 'none' ? (
            <Figure
              // The longer name gets more of the row; a line between the two figures
              className="flex-[1.6] border-s border-line-soft ps-3"
              label={t('circle.growth.quietShortLabel')}
              fullLabel={t('circle.growth.quietLabel')}
              value={quiet.kind === 'percent'
                ? pf.format(quiet.percent / 100)
                : t('circle.growth.quietOf', { quiet: nf.format(quiet.count), total: nf.format(quiet.total) })}
            />
          ) : null}
        </dl>
        {showButton ? (
          <Button
            variant="secondary"
            size="sm"
            className="flex-[1_0_auto]"
            disabled={remind.isPending}
            onClick={() => remind.mutate()}
          >
            {t('path.remind')}
          </Button>
        ) : null}
      </div>
      {quiet.kind !== 'none' ? (
        <div role="status" className="text-label">
          {result ? <p className="mt-2 font-bold text-care">{result}</p> : null}
          {again || nobody ? (
            <p className={cn('font-semibold text-ink-muted', result ? 'mt-0.5' : 'mt-2')}>
              {again ?? t('circle.growth.remindNobody')}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The example with the slider, under the handshakes: a model, so no real figure stands under its heading.
 * The dot comes from the network figure (also its saved copy, so a cold start or offline shows it at once), else
 * from the growth query. Neither known yet: no dot and no figures.
 */
export function ExampleCard({ first }: { first: number | null }) {
  const { t } = useTranslation();
  const growth = useGrowth();
  return (
    <section className="rounded-xl bg-surface p-4 shadow-card" aria-label={t('circle.growth.potentialTitle')}>
      <NetworkPotential real={first ?? growth.data?.total ?? null} />
    </section>
  );
}
