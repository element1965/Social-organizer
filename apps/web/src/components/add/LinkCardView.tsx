import { useTranslation } from 'react-i18next';
import { Button } from '../ui2/Button';
import { Card } from '../ui2/Card';
import { IconQr, IconScan, IconShare } from './icons';
import { MessengerButtons } from '../share/MessengerButtons';
import type { Messenger } from '../../lib/messengerShare';

type LinkCardViewProps = {
  /** The text a messenger button sends with the link. */
  shareText: string;
  /** null while that one-time link is being made */
  urlFor: (messenger: Messenger) => string | null;
  /** A messenger opened with its link */
  onMessengerOpen?: (messenger: Messenger) => void;
  onShare?: () => void;
  shareBusy?: boolean;
  copied?: boolean;
  failed?: boolean;
  onRetry?: () => void;
  onQr?: () => void;
  onScan?: () => void;
};

/**
 * The Add screen's invite card without data access: LinkCard feeds it (and owns the one-time links and sharing),
 * the landing's "In the app" chapter shows it with an example link. No address is shown: every share sends a
 * new link that works for one person.
 */
export function LinkCardView({ shareText, urlFor, onMessengerOpen, onShare, shareBusy, copied, failed, onRetry, onQr, onScan }: LinkCardViewProps) {
  const { t } = useTranslation();
  return (
    <Card className="mt-4">
      <div className="mb-4 border-b border-line-soft pb-4">
        <p className="mb-2 text-label font-bold text-ink-muted">{t('add.inPerson')}</p>
        <div className="grid grid-cols-2 gap-2.5">
          <Button data-guide="my-qr" className="w-full whitespace-normal" variant="secondary" size="md" icon={<IconQr />} onClick={onQr}>
            {t('add.myQr')}
          </Button>
          <Button className="w-full whitespace-normal" variant="secondary" size="md" icon={<IconScan />} onClick={onScan}>
            {t('add.scan')}
          </Button>
        </div>
      </div>
      <p className="text-label font-bold text-ink-muted">{t('add.oneTimeLabel')}</p>
      <p className="mt-2 text-body-s font-semibold text-ink">{t('add.oneTimeNote')}</p>
      <Button data-guide="share-link" className="mt-3 w-full" icon={<IconShare />} loading={shareBusy} onClick={onShare}>
        {copied ? t('common.copied') : t('add.share')}
      </Button>
      {failed ? (
        <p className="mt-2 text-label font-semibold text-sos">
          {t('add.shareError')}{' '}
          {onRetry ? (
            <button type="button" className="so-focus font-bold underline" onClick={onRetry}>
              {t('common.retry')}
            </button>
          ) : null}
        </p>
      ) : null}
      {/* One tap into the messenger most people use; the link says which one it went through */}
      <MessengerButtons className="mt-2.5" text={shareText} urlFor={urlFor} onOpen={onMessengerOpen} />
      <p className="mt-3 text-caption font-semibold text-ink-muted">{t('add.rulesConfirm')}</p>
    </Card>
  );
}
