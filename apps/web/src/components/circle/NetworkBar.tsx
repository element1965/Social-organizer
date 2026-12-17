import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { NETWORK_GOAL, networkShare } from './growth';

/** "Your network: N of 10 000" with a bar; N is everyone in my network up to the 6th handshake. */
export function NetworkBar({ people, className }: { people: number; className?: string }) {
  const { t, i18n } = useTranslation();
  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const label = t('circle.growth.networkBar', { people: nf.format(people), goal: nf.format(NETWORK_GOAL) });
  const share = networkShare(people);
  return (
    <div className={className}>
      <p className="text-body-s font-bold tabular-nums text-ink">{label}</p>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-sm bg-surface-2"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={NETWORK_GOAL}
        aria-valuenow={Math.min(people, NETWORK_GOAL)}
      >
        {/* At least a sliver for one person, so the bar never looks empty when the network is not */}
        <i
          className="block h-full rounded-sm bg-care transition-[width] duration-screen ease-so motion-reduce:transition-none"
          style={{ width: share > 0 ? `max(4px, ${share * 100}%)` : 0 }}
        />
      </div>
    </div>
  );
}
