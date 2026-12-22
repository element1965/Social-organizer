import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { WEB_ROUTES } from '@so/shared';
import { trpc } from '../../../lib/trpc';
import { cn } from '../../../lib/utils';
import { IconCircle } from '../../ui2/icons';
import { useShellMode } from '../../ui2/shell-mode';
import { Svg } from '../../ui2/Svg';

const PILL =
  'so-focus inline-flex min-h-11 max-w-full items-center gap-2 rounded-md border border-node-1/15 bg-scene-2/80 ps-3 pe-3.5 text-caption font-bold text-node-1 backdrop-blur-md hover:bg-scene-3';

/** Where the map was opened from, so its way back leads there. */
export type NetworksOrigin = { networksFrom?: 'circle' | 'stats' } | null;

/**
 * My network ⇄ GoodWill Net (every network at once), for admins. The same pill in the same corner of both graphs, so it reads as a
 * switch: on my graph it says "GoodWill Net", on the map of all networks "My network".
 */
export function AllNetworksLink({ active = true, className }: { active?: boolean; className?: string }) {
  const { t } = useTranslation();
  // Asked only where the pill can show, and once: everybody else's home screen does not wait for it
  const admin = trpc.faq.isAdmin.useQuery(undefined, { enabled: active, staleTime: Infinity });
  if (admin.data?.isAdmin !== true) return null;
  return (
    <Link to={WEB_ROUTES.ME_NETWORKS} state={{ networksFrom: 'circle' } satisfies NetworksOrigin} className={cn(PILL, className)}>
      <IconNetworks className="h-[18px] w-[18px] shrink-0" />
      <span className="truncate">{t('adminNet.title')}</span>
    </Link>
  );
}

export function MyNetworkLink({ className }: { className?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const phone = useShellMode() === 'tabs';
  const fromCircle = (location.state as NetworksOrigin)?.networksFrom === 'circle';
  return (
    <Link
      to={phone ? '/?graph=1' : '/'}
      onClick={(event) => {
        // Opened from my graph: step back to it instead of stacking another copy
        if (!fromCircle || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(-1);
      }}
      className={cn(PILL, className)}
    >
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
