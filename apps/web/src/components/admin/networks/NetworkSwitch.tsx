import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { cn } from '../../../lib/utils';
import { IconCircle } from '../../ui2/icons';
import { useShellMode } from '../../ui2/shell-mode';
import { Svg } from '../../ui2/Svg';

const PILL =
  'so-focus inline-flex min-h-11 max-w-full items-center gap-2 rounded-md border border-node-1/15 bg-scene-2/80 ps-3 pe-3.5 text-caption font-bold text-node-1 backdrop-blur-md hover:bg-scene-3';

/** Where the map was opened from, so its way back leads there. */
export type NetworksOrigin = { networksFrom?: 'stats' | 'profile' } | null;

/** From the map of every network to my own graph. */
export function MyNetworkLink({ className }: { className?: string }) {
  const { t } = useTranslation();
  const phone = useShellMode() === 'tabs';
  return (
    <Link to={phone ? '/?graph=1' : '/'} className={cn(PILL, className)}>
      <IconCircle className="h-[18px] w-[18px] shrink-0" />
      <span className="min-w-0 break-words leading-tight">{t('adminNet.mine')}</span>
    </Link>
  );
}

/** Three networks that do not touch: three people, two, one. */
export function IconNetworks({ className }: { className?: string }) {
  return (
    <Svg className={className} strokeWidth={1.6}>
      <path d="M4.5 12.5 8 4.5l5.5 5.5zM19.5 9.5v8" />
      {[[4.5, 12.5], [8, 4.5], [13.5, 10], [19.5, 9.5], [19.5, 17.5], [9.5, 19]].map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="2.2" fill="currentColor" stroke="none" />
      ))}
    </Svg>
  );
}
