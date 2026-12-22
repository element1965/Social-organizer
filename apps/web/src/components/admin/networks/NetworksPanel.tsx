import { useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { networkColor, type NetworksData } from '@so/graph-3d/networks';
import { cn } from '../../../lib/utils';
import { IconClose } from '../../circle/icons';
import { IconChevron } from '../../ui2/icons';
import { Input } from '../../ui2/Input';
import { Pill } from '../../ui2/Pill';

/** Networks shown at first, and added by "more". Thousands of pairs would make a list nobody reads. */
const PAGE = 40;
const FOUND_MAX = 40;

export type Choice = { person: number | null; network: number | null };

type PanelProps = {
  data: NetworksData;
  isDark: boolean;
  choice: Choice;
  onChoose: (choice: Choice) => void;
  /** My own position, to mark my network */
  me: number;
};

const ROW = 'so-focus flex min-h-row w-full items-center gap-3 px-3 py-2 text-start transition-colors duration-fast ease-so hover:bg-surface-2 motion-reduce:transition-none';

function useNumber() {
  const { i18n } = useTranslation();
  return useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
}

export function Swatch({ index, isDark, className }: { index: number; isDark: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('h-3 w-3 shrink-0 rounded-full', className)}
      style={{ backgroundColor: networkColor(isDark ? 'dark' : 'light', index) }}
    />
  );
}

/** People, networks, people without connections. The last one also shows where they stand. */
export function NetworksTotals({ data, choice, onChoose }: Pick<PanelProps, 'data' | 'choice' | 'onChoose'>) {
  const { t } = useTranslation();
  const nf = useNumber();
  const alone = data.networks.length;
  const chosen = choice.person === null && choice.network === alone;
  const tile = 'flex min-w-0 flex-col items-center justify-center rounded-md px-1 py-2 text-center';
  const body = (value: number, label: string) => (
    <>
      <span className="text-h3 font-extrabold tabular-nums text-ink">{nf.format(value)}</span>
      <span className="w-full hyphens-auto break-words text-micro font-bold text-ink-muted">{label}</span>
    </>
  );
  return (
    <div className="grid grid-cols-3 gap-1.5">
      <div className={cn(tile, 'bg-surface-2')}>{body(data.people, t('nav.people'))}</div>
      <div className={cn(tile, 'bg-surface-2')}>{body(data.networks.length, t('adminNet.networks'))}</div>
      <button
        type="button"
        disabled={data.alone === 0}
        aria-pressed={chosen}
        onClick={() => onChoose({ person: null, network: chosen ? null : alone })}
        className={cn(tile, 'so-focus border', chosen ? 'border-care bg-care-soft' : 'border-line bg-surface hover:bg-surface-2')}
      >
        {body(data.alone, t('adminNet.alone'))}
      </button>
    </div>
  );
}

/** Search by name, and the networks, largest first. */
export function NetworksList({ data, isDark, choice, onChoose, me }: PanelProps) {
  const { t } = useTranslation();
  const nf = useNumber();
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const lower = useMemo(() => data.names.map((name) => name?.toLocaleLowerCase() ?? ''), [data]);
  const query = useDeferredValue(search.trim().toLocaleLowerCase());
  const found = useMemo(() => {
    if (!query) return [];
    const out: number[] = [];
    // Names that start with the query first, then the ones that hold it anywhere
    for (const starts of [true, false]) {
      for (let i = 0; i < lower.length && out.length < FOUND_MAX; i++) {
        const at = lower[i]!.indexOf(query);
        if (at >= 0 && (at === 0) === starts) out.push(i);
      }
    }
    return out;
  }, [lower, query]);
  const mine = me >= 0 ? data.networkOf[me] : -1;
  const left = data.networks.length - limit;

  return (
    <>
      <Input
        variant="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={t('adminStats.search')}
        aria-label={t('adminStats.search')}
      />
      {query ? (
        found.length === 0 ? (
          <p role="status" className="py-6 text-center text-body-s font-semibold text-ink-muted">{t('adminStats.noResults')}</p>
        ) : (
          <ul className="mt-2 divide-y divide-line-soft">
            {found.map((person) => (
              <li key={person}>
                <PersonRow data={data} isDark={isDark} person={person} onChoose={onChoose} withNetwork />
              </li>
            ))}
          </ul>
        )
      ) : (
        <>
          <ul className="mt-2 divide-y divide-line-soft" aria-label={t('adminNet.networks')}>
            {data.networks.slice(0, limit).map((network) => {
              const chosen = choice.network === network.index;
              return (
                <li key={network.root}>
                  <button
                    type="button"
                    aria-pressed={chosen}
                    onClick={() => onChoose({ person: null, network: chosen ? null : network.index })}
                    className={cn(ROW, chosen && 'bg-care-soft hover:bg-care-soft')}
                  >
                    <Swatch index={network.index} isDark={isDark} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body-s font-bold text-ink">{data.names[network.root]}</span>
                      <span className="block break-words text-label font-semibold text-ink-muted">
                        {t('adminNet.ties', { name: data.names[network.hub], value: nf.format(data.degree[network.hub]!) })}
                      </span>
                    </span>
                    {mine === network.index ? <Pill tone="care">{t('common.you')}</Pill> : null}
                    <span className="text-body-s font-extrabold tabular-nums text-ink">{nf.format(network.people)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {left > 0 ? (
            <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="so-focus min-h-11 w-full rounded-md text-label font-bold text-care">
              {t('add.showMore', { total: nf.format(left) })}
            </button>
          ) : null}
        </>
      )}
    </>
  );
}

function PersonRow({ data, isDark, person, onChoose, withNetwork = false }: Pick<PanelProps, 'data' | 'isDark' | 'onChoose'> & { person: number; withNetwork?: boolean }) {
  const { t } = useTranslation();
  const nf = useNumber();
  const network = data.networks[data.networkOf[person]!];
  return (
    <button type="button" className={ROW} onClick={() => onChoose({ person, network: null })}>
      {withNetwork ? <Swatch index={network?.index ?? Infinity} isDark={isDark} /> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-s font-bold text-ink">{data.names[person] ?? t('person.deleted')}</span>
        {withNetwork ? (
          <span className="block truncate text-label font-semibold text-ink-muted">
            {network ? t('adminNet.inNetwork', { name: data.names[network.root] }) : t('adminNet.alone')}
          </span>
        ) : null}
      </span>
      <span className="text-label font-bold tabular-nums text-ink-muted">{nf.format(data.degree[person]!)}</span>
    </button>
  );
}

/** The chosen person: who they are, their network, whom they know, and the way to their page. */
export function NetworksPerson({ data, isDark, person, onChoose }: Pick<PanelProps, 'data' | 'isDark' | 'onChoose'> & { person: number }) {
  const { t } = useTranslation();
  const nf = useNumber();
  const network = data.networks[data.networkOf[person]!];
  const neighbours = useMemo(() => data.neighbours(person), [data, person]);
  const name = data.names[person];
  return (
    <section aria-label={name ?? t('person.deleted')}>
      <Heading title={name ?? t('person.deleted')} onClose={() => onChoose({ person: null, network: null })} />
      <button
        type="button"
        onClick={() => onChoose({ person: null, network: network?.index ?? data.networks.length })}
        className={cn(ROW, 'mt-1 rounded-md bg-surface-2')}
      >
        <Swatch index={network?.index ?? Infinity} isDark={isDark} />
        <span className="min-w-0 flex-1 break-words text-body-s font-bold text-ink">
          {network ? t('adminNet.inNetwork', { name: data.names[network.root] }) : t('adminNet.alone')}
        </span>
        <span className="text-body-s font-extrabold tabular-nums text-ink">{nf.format(network?.people ?? data.alone)}</span>
      </button>
      {/* A deleted account has no page */}
      {name != null ? (
        <Link
          to={`/person/${data.ids[person]}`}
          className="so-focus mt-2 flex min-h-11 items-center justify-center gap-1 rounded-md bg-care px-4 text-body-s font-bold text-care-on hover:bg-care-hover"
        >
          {t('shake.openProfile')}
          <IconChevron className="h-[18px] w-[18px]" />
        </Link>
      ) : null}
      <h3 className="mt-3 flex items-baseline justify-between px-3 text-label font-bold text-ink-muted">
        {t('adminPerson.connections')}
        <span className="tabular-nums text-ink">{nf.format(neighbours.length)}</span>
      </h3>
      <ul className="divide-y divide-line-soft">
        {neighbours.map((other) => (
          <li key={other}><PersonRow data={data} isDark={isDark} person={other} onChoose={onChoose} /></li>
        ))}
      </ul>
    </section>
  );
}

/** What is picked out, with the way back to everything. */
export function Heading({ title, lead, onClose, children }: { title: string; lead?: ReactNode; onClose: () => void; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2.5 ps-3">
      {lead}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-title font-bold text-ink">{title}</h2>
        {children}
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label={t('adminNet.everything')}
        title={t('adminNet.everything')}
        className="so-focus grid h-11 w-11 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink"
      >
        <IconClose className="h-5 w-5" />
      </button>
    </div>
  );
}
