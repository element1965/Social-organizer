import { useTranslation } from 'react-i18next';
import { Avatar } from '../ui2/Avatar';
import { Group } from '../ui2/Group';
import { IconChevron } from '../ui2/icons';

export interface RequestPerson {
  pendingId: string;
  name: string;
  photoUrl?: string | null;
  at: Date;
}

interface RequestListProps {
  pending: RequestPerson[];
  onConfirm: (person: RequestPerson) => void;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** People who came by my link and wait for my confirmation. Confirmed people are not here: People lists them by handshake. */
export function RequestList({ pending, onConfirm }: RequestListProps) {
  const { t, i18n } = useTranslation();
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);

  const when = (date: Date): string => {
    if (sameDay(date, today)) return t('add.whenToday');
    if (sameDay(date, yesterday)) return t('add.whenYesterday');
    return new Intl.DateTimeFormat(i18n.resolvedLanguage || i18n.language || 'en', { day: 'numeric', month: 'long' }).format(date);
  };

  return (
    <section>
      <div className="mb-1.5 mt-4 flex items-baseline justify-between gap-3 px-1">
        <h2 className="text-label font-bold text-ink-muted">{t('people.confirm')}</h2>
        <span className="text-label font-bold text-warm-ink">{t('add.waiting', { count: pending.length })}</span>
      </div>
      <Group>
        {pending.map((person) => (
          <button
            key={person.pendingId}
            type="button"
            onClick={() => onConfirm(person)}
            className="so-focus flex min-h-row w-full items-center gap-3 px-4 py-2 text-start"
          >
            <Avatar name={person.name} src={person.photoUrl} size={40} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-body text-ink">{person.name}</span>
              <span className="mt-0.5 block truncate text-label font-semibold text-ink-muted">{when(person.at)}</span>
            </span>
            <IconChevron className="h-[18px] w-[18px] shrink-0 text-ink-subtle" />
          </button>
        ))}
      </Group>
    </section>
  );
}
