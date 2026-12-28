import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { Group, Row } from '../ui2/Group';
import { Pill } from '../ui2/Pill';
import { PersonRow } from '../ui2/PersonRow';
import { Sheet } from '../ui2/Sheet';
import { formatMoney } from '../ui2/format';
import { formatLongDate } from '../profile/dates';
import { kyivDayCount } from './adminDay';

type Props = {
  userId: string;
  createdAt: Date | string | null | undefined;
  remainingBudget: number | null | undefined;
};

/**
 * Admin-only block on a person's page: what the old profile showed admins
 * (budget, activity counters, their connections).
 * The caller renders it only for admins; the queries are gated on that too.
 */
export function AdminPersonPanel({ userId, createdAt, remainingBudget }: Props) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const stats = trpc.stats.profile.useQuery({ userId });
  const connections = trpc.connection.listForUser.useQuery({ userId });
  const [connectionsOpen, setConnectionsOpen] = useState(false);

  const people = connections.data ?? [];
  const open = (id: string) => {
    setConnectionsOpen(false);
    navigate(`/person/${id}`);
  };

  return (
    <section className="mt-6">
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <h2 className="text-label font-bold text-ink-muted">{t('profile.adminsOnly')}</h2>
        <Pill tone="warm">{t('profile.adminBadge')}</Pill>
      </div>
      <Group>
        <Row
          title={t('adminPerson.budget')}
          value={formatMoney(Math.round(remainingBudget ?? 0))}
          variant="value"
          chevron={false}
        />
        {createdAt ? (
          <Row
            title={t('adminPerson.registered')}
            value={t('adminPerson.registeredValue', {
              date: formatLongDate(createdAt, i18n.language),
              n: kyivDayCount(createdAt),
            })}
            variant="value"
            chevron={false}
          />
        ) : null}
        <Row
          title={t('adminPerson.connections')}
          value={String(stats.data?.connectionsCount ?? people.length)}
          variant="value"
          chevron={people.length > 0}
          onClick={people.length > 0 ? () => setConnectionsOpen(true) : undefined}
        />
        {stats.data ? (
          <>
            <Row title={t('adminPerson.needsCreated')} value={String(stats.data.collectionsCreated)} variant="value" chevron={false} />
            <Row title={t('adminPerson.needsOpen')} value={String(stats.data.collectionsActive)} variant="value" chevron={false} />
            <Row title={t('adminPerson.needsWithHelp')} value={String(stats.data.collectionsWithHelp)} variant="value" chevron={false} />
            <Row title={t('adminPerson.tookPartIn')} value={String(stats.data.collectionsHelped)} variant="value" chevron={false} />
          </>
        ) : null}
      </Group>

      <Sheet open={connectionsOpen} onClose={() => setConnectionsOpen(false)} title={t('adminPerson.connections')}>
        <div className="-mx-4 divide-y divide-line-soft">
          {people.map((person) => (
            <PersonRow
              key={person.userId}
              name={person.name}
              src={person.photoUrl}
              subtitle={`${t('adminStats.invitedCount')}: ${person.connectionCount}`}
              value={person.remainingBudget != null ? formatMoney(Math.round(person.remainingBudget)) : undefined}
              onClick={() => open(person.userId)}
            />
          ))}
        </div>
      </Sheet>
    </section>
  );
}
