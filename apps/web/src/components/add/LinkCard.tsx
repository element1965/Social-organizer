import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { LinkCardView } from './LinkCardView';
import { useOneTimeInvites } from './useOneTimeInvites';
import { withSrc, type Messenger } from '../../lib/messengerShare';
import { shareLink } from '../../lib/share';

interface LinkCardProps {
  userId: string;
  name: string;
}

/** Sharing a one-time invite: each tap sends a new link for one person (useOneTimeInvites). */
export function LinkCard({ userId, name }: LinkCardProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const invites = useOneTimeInvites(userId);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const shareText = t('add.shareText', { name });

  const share = async () => {
    const url = invites.urlFor('share');
    if (!url) {
      // Still being made (or the server failed): ask again rather than send nothing
      invites.retry();
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const outcome = await shareLink({ title: t('common.appName'), text: shareText, url });
      // Sent or copied: that link is spoken for, the next tap gets a new one
      if (outcome !== 'cancelled') invites.consume('share');
      if (outcome === 'copied') {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const urlFor = (messenger: Messenger) => {
    const url = invites.urlFor(messenger);
    return url ? withSrc(url, messenger) : null;
  };

  return (
    <LinkCardView
      shareText={shareText}
      urlFor={urlFor}
      // The messenger opened with this link: the next tap takes a fresh one
      onMessengerOpen={(messenger) => invites.consume(messenger)}
      onShare={() => void share()}
      shareBusy={busy}
      copied={copied}
      failed={failed || invites.failed}
      onRetry={invites.retry}
      onQr={() => navigate('/add/qr')}
      onScan={() => navigate('/add/scan')}
    />
  );
}
