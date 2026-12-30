/*
 * The mini app opened by a "Connect Telegram" link. It says which account is meant and what will happen, and does
 * nothing by itself: "Cancel" closes the mini app. When two accounts are to become one, "Connect" is only the first
 * answer; the second is given where the button was pressed (TelegramLinkConfirm).
 */
import { useTranslation } from 'react-i18next';
import { closeTelegramWebApp } from '@so/tg-adapter';
import type { TelegramLinkAskState } from '../../hooks/useTelegram';
import { Button } from '../ui2';
import { OnboardingFrame, StepText } from './OnboardingFrame';
import { TelegramMark } from './brand';
import { AlertGlyph, Note, StateTile, TextButton } from './states';
import { TelegramLinkWhat } from './TelegramLinkWhat';

export function TelegramLinkAsk({ link, pending, onAgree }: { link: TelegramLinkAskState; pending: boolean; onAgree: () => void }) {
  const { t } = useTranslation();
  if (link.waiting) {
    return (
      <OnboardingFrame foot={<Button className="w-full" onClick={closeTelegramWebApp}>{t('common.close')}</Button>}>
        <StateTile tone="care">
          <TelegramMark />
        </StateTile>
        <StepText title={t('settings.tgLinkWaitTitle')}>{t('settings.tgLinkWaitText')}</StepText>
      </OnboardingFrame>
    );
  }
  return (
    <OnboardingFrame
      picture={false}
      foot={
        <>
          <Button className="w-full" onClick={onAgree} loading={pending}>
            {t('settings.tgLinkConfirm')}
          </Button>
          <TextButton tone="care" onClick={closeTelegramWebApp} disabled={pending}>
            {t('common.cancel')}
          </TextButton>
        </>
      }
    >
      <StateTile tone="care">
        <TelegramMark />
      </StateTile>
      <StepText title={t('settings.tgLinkTitle')}>
        <TelegramLinkWhat kind={link.kind} telegram={link.telegram} account={link.account} />
      </StepText>
      <Note tone="warm" icon={<AlertGlyph />} className="mt-4">
        {t('settings.tgLinkWarn')}
      </Note>
    </OnboardingFrame>
  );
}
