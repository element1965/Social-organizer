import { useTranslation } from 'react-i18next';

/** What connecting Telegram does to the two accounts, in the same words on both sides. */
export function TelegramLinkWhat({ kind, telegram, account }: { kind: 'attach' | 'absorb' | 'fold'; telegram: string; account: string }) {
  const { t } = useTranslation();
  const names = { telegram, account };
  if (kind === 'fold') return <>{t('settings.tgLinkFold', names)}</>;
  return (
    <>
      {t('settings.tgLinkAttach', names)}
      {kind === 'absorb' ? ` ${t('settings.tgLinkAbsorbNote')}` : null}
    </>
  );
}
