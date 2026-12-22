import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { WEB_ROUTES } from '@so/shared';
import { trpc } from '../lib/trpc';
import { IconNetworks, type NetworksOrigin } from '../components/admin/networks/NetworkSwitch';
import { Avatar } from '../components/ui2/Avatar';
import { EmptyState } from '../components/ui2/EmptyState';
import { Group, Row } from '../components/ui2/Group';
import { Input } from '../components/ui2/Input';
import { Pill } from '../components/ui2/Pill';
import { Screen } from '../components/ui2/Screen';
import { Segmented } from '../components/ui2/Segmented';
import { formatMoney } from '../components/ui2/format';
import { FunnelPanel } from '../components/profile/FunnelPanel';
import { QueryState } from '../components/profile/QueryState';
import { useSmartBack } from '../components/profile/useSmartBack';

export function AdminStatsPage() {
  const { t } = useTranslation();
  const back = useSmartBack(t('common.back'), '/me');
  const admin = trpc.faq.isAdmin.useQuery();
  const isAdmin = admin.data?.isAdmin === true;
  const [tab, setTab] = useState<'people' | 'clusters' | 'funnel'>('people');
  const [search, setSearch] = useState('');
  // The server sends one page: the busiest people, or the ones the search finds. Typing waits a moment.
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  const users = trpc.stats.adminAllUsersStats.useQuery(query ? { search: query } : undefined, {
    enabled: isAdmin,
    placeholderData: (previous) => previous,
  });
  const clusters = trpc.cluster.list.useQuery(undefined, { enabled: isAdmin });

  if (admin.isLoading) {
    return (
      <Screen title={t('profile.statistics')} back={back} width="column">
        <QueryState isLoading className="mt-2" />
      </Screen>
    );
  }
  if (!isAdmin) return <Navigate to="/me" replace />;

  const list = users.data?.rows ?? [];
  const filtered = list.filter((user) => !search.trim() || user.name.toLowerCase().includes(search.trim().toLowerCase()));
  const total = users.data?.total ?? 0;
  const clusterCount = users.data?.clusters ?? 0;
  const invites = users.data?.invites ?? 0;

  return (
    <Screen title={t('profile.statistics')} back={back} width="column">
      <Segmented
        className="mt-2"
        label={t('profile.statistics')}
        value={tab}
        onChange={setTab}
        options={[
          { value: 'people', label: t('profile.peopleTab') },
          { value: 'clusters', label: t('profile.clustersTab') },
          { value: 'funnel', label: t('profile.funnelTab') },
        ]}
      />
      {tab === 'people' ? (
        users.isLoading || users.isError ? (
          <QueryState isLoading={users.isLoading} isError={users.isError} error={users.error} onRetry={() => void users.refetch()} className="mt-4" />
        ) : (
          <>
            <div className="mt-4 grid grid-cols-3 gap-2">
              <Stat value={String(total)} label={t('adminStats.totalUsers')} />
              <Stat value={String(clusterCount)} label={t('adminStats.totalClusters')} />
              <Stat value={String(invites)} label={t('adminStats.totalInvites')} />
            </div>
            <div className="mt-3">
              <Input variant="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('adminStats.search')} aria-label={t('adminStats.search')} />
            </div>
            <div className="mt-3 overflow-hidden rounded-lg bg-surface shadow-card">
              {filtered.length === 0 ? (
                <EmptyState variant="plain" title={t('adminStats.noResults')} />
              ) : (
                filtered.map((user, index) => (
                  <Link
                    key={user.id}
                    to={`/person/${user.id}`}
                    className="so-focus flex items-center gap-3 border-b border-line-soft px-4 py-2.5 last:border-b-0"
                  >
                    <span className="w-6 text-end text-label font-bold text-ink-subtle">{index + 1}</span>
                    <Avatar name={user.name} src={user.photoUrl} size={40} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-body text-ink">{user.name}</span>
                      <span className="block truncate text-label font-semibold text-ink-muted">
                        {`${user.clusterRootName} · ${formatMoney(user.remainingBudget)}`}
                      </span>
                    </span>
                    <span className="text-end">
                      <span className="block text-body font-bold tabular-nums text-ink">{user.inviteCount}</span>
                      <span className="block text-micro font-semibold text-ink-muted">{t('adminStats.invitedCount')}</span>
                    </span>
                  </Link>
                ))
              )}
            </div>
          </>
        )
      ) : tab === 'funnel' ? (
        <FunnelPanel />
      ) : (
        <>
        <Group className="my-4">
          <Row
            icon={<IconNetworks className="h-6 w-6" />}
            title={t('adminNet.title')}
            subtitle={t('adminNet.sub')}
            to={WEB_ROUTES.ME_NETWORKS}
            state={{ networksFrom: 'stats' } satisfies NetworksOrigin}
            variant="link"
            wrap
          />
        </Group>
        {clusters.isLoading || clusters.isError ? (
        <QueryState isLoading={clusters.isLoading} isError={clusters.isError} error={clusters.error} onRetry={() => void clusters.refetch()} avatar={false} className="" />
        ) : (
        <Group>
          {(clusters.data ?? []).length === 0 ? (
            <EmptyState variant="plain" title={t('adminStats.noResults')} />
          ) : (
            (clusters.data ?? []).map((cluster) => (
              <Row
                key={cluster.rootUserId}
                title={cluster.rootUserName}
                subtitle={`${t('cluster.members')} ${cluster.memberCount} · ${t('cluster.budget')} ${formatMoney(cluster.totalBudget)}`}
                to={`/person/${cluster.rootUserId}`}
                variant="link"
                trailing={cluster.isMine ? <Pill tone="care">{t('common.you')}</Pill> : undefined}
              />
            ))
          )}
        </Group>
        )}
        </>
      )}
    </Screen>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-lg bg-surface px-2 py-3 text-center shadow-card">
      <p className="text-h3 font-extrabold tabular-nums text-ink">{value}</p>
      <p className="text-micro font-bold text-ink-muted">{label}</p>
    </div>
  );
}
