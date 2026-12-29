import { cn } from '../../lib/utils';
import { IconHand } from './icons';

/** The hand of the Need tab: a solid tile only in the Need section. */
export function AskMark({ active = false, className }: { active?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        'grid h-[26px] w-[26px] place-items-center rounded-sm',
        active ? 'bg-sos text-sos-on' : 'bg-sos-soft text-sos',
        className,
      )}
    >
      <IconHand className="h-4 w-4" />
    </span>
  );
}
