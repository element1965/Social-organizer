import { useTranslation } from 'react-i18next';
import { isTelegramWebApp } from '@so/tg-adapter';
import { trpc } from '../../lib/trpc';
import { useConnectTelegram } from '../../hooks/useConnectTelegram';

/**
 * "Already used Social Organizer through Telegram? Connect it": one quiet line for an account made with Google,
 * Apple or e-mail. The person may have a network under their Telegram; connecting now folds this empty account into
 * that one. It works only while the account is empty, so it stands on the name step of the first run and on the empty
 * network's start card. Nothing inside the Mini App or once Telegram is connected.
 */
export function TelegramOffer() {
  const { t } = useTranslation();
  const me = trpc.user.me.useQuery();
  const telegram = useConnectTelegram();
  if (isTelegramWebApp() || !me.data || me.data.platformAccounts.some((account) => account.platform === 'TELEGRAM')) return null;
  return (
    <button
      type="button"
      onClick={telegram.connect}
      disabled={telegram.isPending}
      className="so-focus mt-2 block min-h-11 w-full rounded-md text-center text-caption font-semibold text-ink-muted"
    >
      {t('intro.haveTelegramLink')}
    </button>
  );
}
