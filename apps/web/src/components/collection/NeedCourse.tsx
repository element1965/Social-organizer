import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { QueryState } from '../profile/QueryState';
import { formatLongDate, formatLongDateRange } from '../profile/dates';
import { Button } from '../ui2/Button';
import { formatIsolatedMoney } from '../ui2/format';

/** Waves or cycles shown before "more": a long Need must not push the participants off the screen. */
const FEW = 4;

/**
 * "How it went" on the page of a closed Need: started, who was told and when, the intentions against the amount,
 * closed. The same numbers for every viewer; people and their sums stay in the list of participants.
 */
export function NeedCourse({ collectionId }: { collectionId: string }) {
  const { t, i18n } = useTranslation();
  const query = trpc.collection.course.useQuery({ id: collectionId });
  if (query.isLoading || query.isError) {
    return (
      <QueryState isLoading={query.isLoading} isError={query.isError} error={query.error} onRetry={() => void query.refetch()} shape="rows" count={3} />
    );
  }
  const course = query.data;
  if (!course) return null;
  const day = (value: Date | string) => formatLongDate(value, i18n.language);
  const cycles = course.cycles.map((cycle) => ({
    label: t('collection.cycleN', { n: cycle.cycleNumber }),
    date: formatLongDateRange(cycle.startedAt, cycle.endedAt, i18n.language),
    value: `${t('collection.participantsCount', { count: cycle.participantCount })} · ${formatIsolatedMoney(cycle.amount)}`,
  }));
  const waves = (course.waves ?? []).map((wave, index) => ({
    label: t('collection.courseWave', { n: index + 1 }),
    date: day(wave.at),
    value: t('collection.coursePeople', { n: wave.people }),
  }));

  return (
    <section className="mt-3 rounded-xl bg-surface p-4 shadow-card">
      <h2 className="text-body font-bold text-ink">{t('collection.courseTitle')}</h2>
      <ol className="mt-2 list-none divide-y divide-line-soft">
        <Step label={t('collection.courseStarted')} date={day(course.startedAt)} />
        <Steps steps={waves} />
        <Steps steps={cycles} />
        <Step
          label={t('collection.participantsCount', { count: course.participants })}
          value={course.amount
            ? t('circle.feed.mineProgress', { collected: formatIsolatedMoney(course.collected), goal: formatIsolatedMoney(course.amount) })
            : t('circle.feed.mineCollected', { collected: formatIsolatedMoney(course.collected) })}
        />
        <Step label={t('collection.stageClosed')} date={day(course.closedAt)} />
      </ol>
    </section>
  );
}

type StepProps = { label: string; date?: string; value?: string };

function Step({ label, date, value }: StepProps) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 text-body-s">
      <span className="min-w-0 break-words font-bold text-ink">
        {label}
        {date ? <span className="font-semibold text-ink-muted"> · {date}</span> : null}
      </span>
      {value ? <span className="min-w-0 break-words font-semibold text-ink-muted">{value}</span> : null}
    </li>
  );
}

function Steps({ steps }: { steps: StepProps[] }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? steps : steps.slice(0, FEW);
  return (
    <>
      {shown.map((step) => <Step key={step.label} {...step} />)}
      {steps.length > FEW ? (
        <li>
          <Button variant="text" className="min-h-11 px-0" aria-expanded={all} onClick={() => setAll((value) => !value)}>
            {all ? t('circle.feed.stack.less') : t('circle.feed.stack.more', { count: steps.length - FEW })}
          </Button>
        </li>
      ) : null}
    </>
  );
}
