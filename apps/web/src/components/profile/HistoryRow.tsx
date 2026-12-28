import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Avatar } from '../ui2/Avatar';
import { Button } from '../ui2/Button';

type HistoryRowProps = {
  to: string;
  state?: unknown;
  /** The author of the Need */
  name: string;
  photoUrl: string | null;
  lines: ReactNode[];
  /** A sum, in the figures of the lists of people */
  value?: string;
  /** A quiet word instead of a sum */
  note?: string;
};

/** One Need in a list of history. */
export function HistoryRow({ to, state, name, photoUrl, lines, value, note }: HistoryRowProps) {
  return (
    <li>
      <Link
        to={to}
        state={state}
        className="so-focus flex min-h-row w-full items-start gap-3 px-4 py-3 text-start transition-colors duration-fast ease-so active:bg-surface-2 motion-reduce:transition-none"
      >
        <Avatar name={name} src={photoUrl} size={40} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-3">
            <span className="min-w-0 flex-1 truncate text-body font-body text-ink">{name}</span>
            {value ? <bdi dir="ltr" className="shrink-0 text-body font-extrabold tabular-nums text-ink">{value}</bdi> : null}
          </span>
          {lines.map((line, index) => (line ? (
            <span key={index} className="mt-0.5 block text-pretty break-words text-label font-semibold text-ink-muted">{line}</span>
          ) : null))}
          {note ? <span className="mt-0.5 block text-label font-bold text-ink">{note}</span> : null}
        </span>
      </Link>
    </li>
  );
}

/** The next page of a list, with how many are left. */
export function ShowMore({ query, left }: {
  query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown };
  left: number;
}) {
  const { t } = useTranslation();
  if (!query.hasNextPage) return null;
  return (
    <Button variant="secondary" className="mt-3 w-full" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
      {t('add.showMore', { total: Math.max(1, left) })}
    </Button>
  );
}
