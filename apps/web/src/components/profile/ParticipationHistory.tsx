import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { useNicknames } from '../../hooks/useNicknames';
import { EmptyState } from '../ui2/EmptyState';
import { formatMoney } from '../ui2/format';
import { HistoryRow, ShowMore } from './HistoryRow';
import { QueryState } from './QueryState';
import { formatLongDate } from './dates';

type Props = {
  userId: string;
  /** How many Needs there are in all (history.counts), for the "show more" button */
  total: number;
  /** Router state for the Need page: where its back link leads */
  linkState: unknown;
};

/**
 * Closed Needs a person took part in: whose, which kind, when it closed and who else took part. Open to everyone;
 * the sum comes from the server only where the viewer may see it.
 */
export function ParticipationHistory({ userId, total, linkState }: Props) {
  const { t, i18n } = useTranslation();
  const resolve = useNicknames();
  const list = trpc.history.participations.useInfiniteQuery(
    { userId },
    { getNextPageParam: (last) => last.nextCursor },
  );
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  if (!list.data) {
    return <QueryState isLoading={!list.isError} isError={list.isError} error={list.error} onRetry={() => void list.refetch()} count={2} avatar />;
  }
  if (items.length === 0) return <EmptyState className="mt-3" title={t('profile.noPast')} body={t('history.noParticipationsBody')} />;

  return (
    <>
      <ul className="mt-2 list-none divide-y divide-line-soft overflow-hidden rounded-lg bg-surface shadow-card">
        {items.map((item) => {
          const names = item.others.map((person) => resolve(person.id, person.name)).join(', ');
          const more = item.othersCount - item.others.length;
          return (
            <HistoryRow
              key={item.collectionId}
              to={`/collection/${item.collectionId}`}
              state={linkState}
              name={resolve(item.creator.id, item.creator.name)}
              photoUrl={item.creator.photoUrl}
              lines={[
                [
                  t(item.type === 'REGULAR' ? 'profile.every28' : 'profile.once'),
                  item.closedAt ? t('collection.closedOn', { date: formatLongDate(item.closedAt, i18n.language) }) : '',
                ].filter(Boolean).join(' · '),
                names ? t('history.alsoTookPart', { names: more > 0 ? t('circle.feed.stack.names', { names, count: more }) : names }) : null,
              ]}
              value={item.amount == null ? undefined : formatMoney(item.amount)}
            />
          );
        })}
      </ul>
      <ShowMore query={list} left={total - items.length} />
    </>
  );
}
