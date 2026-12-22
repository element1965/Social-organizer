import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { NETWORK_GOAL, networkShare } from './growth';

type NetworkBarProps = {
  people: number;
  /**
   * full: "Your network: N of 10 000" above the bar. goal: no text line, the goal figure at the bar's end, for a
   * place whose title already says N (the first-connection sheet). The meter's label is the full sentence in both.
   */
  variant?: 'full' | 'goal';
  className?: string;
};

/**
 * "Your network: N of 10 000" with a bar; N is everyone in my network up to the 6th handshake. From the goal on
 * the bar is full and the line says "Your network: N" without the goal.
 */
export function NetworkBar({ people, variant = 'full', className }: NetworkBarProps) {
  const { t, i18n } = useTranslation();
  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const reached = people >= NETWORK_GOAL;
  const label = reached
    ? t('circle.growth.firstTitle', { people: nf.format(people) })
    : t('circle.growth.networkBar', { people: nf.format(people), goal: nf.format(NETWORK_GOAL) });
  const share = networkShare(people);
  const bar = (
    <div
      className={cn('h-2 overflow-hidden rounded-sm bg-surface-2', variant === 'goal' ? 'min-w-0 flex-1' : 'mt-1.5')}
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
  );
  if (variant === 'goal') {
    return (
      <div className={cn('flex items-center gap-3', className)}>
        {bar}
        <span className="shrink-0 text-body-s font-bold tabular-nums text-ink-muted" aria-hidden>{nf.format(NETWORK_GOAL)}</span>
      </div>
    );
  }
  return (
    <div className={className}>
      <p className="text-body-s font-bold tabular-nums text-ink">{label}</p>
      {bar}
    </div>
  );
}
