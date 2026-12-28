import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../lib/trpc';
import { useAuth } from '../hooks/useAuth';
import { useNicknames } from '../hooks/useNicknames';
import { Screen } from '../components/ui2/Screen';
import { Segmented } from '../components/ui2/Segmented';
import { formatMoney } from '../components/ui2/format';
import { HistoryRow } from '../components/profile/HistoryRow';
import { NotificationHistory } from '../components/profile/NotificationHistory';
import { ParticipationHistory } from '../components/profile/ParticipationHistory';
import { QueryState } from '../components/profile/QueryState';
import { isOpenParticipation } from '../components/profile/collections';
import { useSmartBack } from '../components/profile/useSmartBack';

const LINK_STATE = { needOrigin: 'history' };

/**
 * The person's own history, two kinds: Needs they were told about and closed Needs they took part in. Needs they take
 * part in now stand above the closed ones; their own Needs are on the Need tab.
 */
export function HistoryPage() {
  const { t } = useTranslation();
  const back = useSmartBack(t('common.back'), '/me');
  const userId = useAuth((state) => state.userId) ?? '';
  const counts = trpc.history.counts.useQuery({ userId }, { enabled: !!userId });
  const [tab, setTab] = useState<'notified' | 'participations'>('notified');

  return (
    <Screen title={t('collection.pastCrumb')} back={back} width="column">
      {!counts.data ? (
        <QueryState
          isLoading={!counts.isError}
          isError={counts.isError}
          error={counts.error}
          onRetry={() => void counts.refetch()}
          shape={['card', 'rows']}
        />
      ) : (
        <>
          <Segmented
            className="mt-2"
            fitLabels
            label={t('profile.collections')}
            value={tab}
            onChange={setTab}
            options={[
              { value: 'notified', label: t('history.notifiedTab', { n: counts.data.notified }) },
              { value: 'participations', label: t('history.participationsTab', { n: counts.data.participations }) },
            ]}
          />
          {tab === 'notified' ? (
            <NotificationHistory total={counts.data.notified} linkState={LINK_STATE} />
          ) : (
            <>
              <OpenParticipations selfId={userId} />
              <ParticipationHistory userId={userId} total={counts.data.participations} linkState={LINK_STATE} />
            </>
          )}
        </>
      )}
    </Screen>
  );
}

/** Needs I take part in that are not closed yet: not history, but this is where a person looks for them. */
function OpenParticipations({ selfId }: { selfId: string }) {
  const { t } = useTranslation();
  const resolve = useNicknames();
  const participating = trpc.collection.myParticipating.useQuery();
  const needs = new Map<string, { amount: number; need: NonNullable<typeof participating.data>[number]['collection'] }>();
  for (const row of participating.data ?? []) {
    if (!isOpenParticipation(row, selfId)) continue;
    const before = needs.get(row.collection.id)?.amount ?? 0;
    needs.set(row.collection.id, { amount: before + row.amount, need: row.collection });
  }
  if (needs.size === 0) return null;
  return (
    <>
      <h2 className="mb-1.5 mt-4 px-1 text-label font-bold text-ink-muted">{t('profile.openTab')}</h2>
      <ul className="list-none divide-y divide-line-soft overflow-hidden rounded-lg bg-surface shadow-card">
        {[...needs.values()].map(({ amount, need }) => (
          <HistoryRow
            key={need.id}
            to={`/collection/${need.id}`}
            state={LINK_STATE}
            name={resolve(need.creator.id, need.creator.name)}
            photoUrl={need.creator.photoUrl}
            lines={[t(need.type === 'REGULAR' ? 'profile.every28' : 'profile.once')]}
            value={formatMoney(amount)}
          />
        ))}
      </ul>
      <h2 className="mt-4 px-1 text-label font-bold text-ink-muted">{t('profile.pastTab')}</h2>
    </>
  );
}
