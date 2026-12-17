import { SocialIcon } from '../ui/social-icons';
import { Button } from '../ui2/Button';
import { cn } from '../../lib/utils';
import { openMessengerShare, type Messenger } from '../../lib/messengerShare';

const MESSENGERS: Array<{ id: Messenger; icon: string; label: string }> = [
  { id: 'wa', icon: 'whatsapp', label: 'WhatsApp' },
  { id: 'tg', icon: 'telegram', label: 'Telegram' },
];

/**
 * "Send in WhatsApp" and "Send in Telegram": the messenger opens with the text and the link filled in,
 * the person picks the chat. `urlFor` gives the link for each messenger (it may carry `?src=`).
 */
export function MessengerButtons({
  text,
  urlFor,
  className,
  onOpen,
}: {
  text: string;
  /** null while the link is not ready yet (a one-time invite being made): the button waits */
  urlFor: (messenger: Messenger) => string | null;
  className?: string;
  onOpen?: (messenger: Messenger) => void;
}) {
  return (
    <div className={cn('grid grid-cols-2 gap-2.5', className)}>
      {MESSENGERS.map((m) => {
        const url = urlFor(m.id);
        return (
          <Button
            key={m.id}
            variant="secondary"
            className="w-full min-w-0"
            icon={<SocialIcon type={m.icon} className="h-5 w-5 shrink-0" />}
            loading={url === null}
            onClick={() => {
              if (!url) return;
              openMessengerShare(m.id, text, url);
              onOpen?.(m.id);
            }}
          >
            {m.label}
          </Button>
        );
      })}
    </div>
  );
}
