import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { useNicknames } from '../../hooks/useNicknames';
import { foldHidden } from '../person/PathChain';
import { EmptyState } from '../ui2/EmptyState';
import { IconChevron } from '../ui2/icons';
import { HistoryRow, ShowMore } from './HistoryRow';
import { QueryState } from './QueryState';
import { formatLongDate } from './dates';

/**
 * Needs the person was told about: from whom, through which handshakes, when, and whether they opened it.
 * Their own list only: the server has no way to ask for somebody else's.
 */
export function NotificationHistory({ total, linkState }: { total: number; linkState: unknown }) {
  const { t, i18n } = useTranslation();
  const resolve = useNicknames();
  const list = trpc.history.notifications.useInfiniteQuery({}, { getNextPageParam: (last) => last.nextCursor });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  if (!list.data) {
    return <QueryState isLoading={!list.isError} isError={list.isError} error={list.error} onRetry={() => void list.refetch()} count={3} avatar />;
  }
  if (items.length === 0) return <EmptyState className="mt-3" title={t('history.noNotified')} body={t('history.noNotifiedBody')} />;

  return (
    <>
      <p className="mt-3 px-1 text-label font-semibold text-ink-muted">{t('person.nicknameHint')}</p>
      <ul className="mt-2 list-none divide-y divide-line-soft overflow-hidden rounded-lg bg-surface shadow-card">
        {items.map((item) => {
          // From the author to me; people beyond my visible rings fold into one "…"
          const path = foldHidden(item.path);
          const chain = path.map((node, index) => (
            !node ? '…' : index === path.length - 1 ? t('common.you') : resolve(node.id, node.name)
          ));
          return (
            <HistoryRow
              key={item.collectionId}
              to={`/collection/${item.collectionId}`}
              state={linkState}
              name={resolve(item.creator.id, item.creator.name)}
              photoUrl={item.creator.photoUrl}
              lines={[
                `${t(item.type === 'REGULAR' ? 'profile.every28' : 'profile.once')} · ${formatLongDate(item.notifiedAt, i18n.language)}`,
                chain.length > 1 ? (
                  <span className="flex flex-wrap items-center gap-x-1">
                    <span className="sr-only">{t('person.pathLabel')}: </span>
                    {chain.map((name, index) => (
                      // The arrow stays with the name before it, so a wrapped line starts with a name
                      <span key={index} className="flex min-w-0 max-w-full items-center gap-x-1">
                        <bdi className="min-w-0 truncate">{name}</bdi>
                        {index < chain.length - 1 ? <IconChevron className="h-3 w-3 shrink-0" /> : null}
                      </span>
                    ))}
                  </span>
                ) : null,
              ]}
              note={t(item.opened ? 'history.opened' : 'history.notOpened')}
            />
          );
        })}
      </ul>
      <ShowMore query={list} left={total - items.length} />
    </>
  );
}
