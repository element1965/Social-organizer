import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../lib/trpc';
import { useAuth } from '../hooks/useAuth';
import { useTelegramLinkRequest } from '../lib/telegramLinkRequest';
import { Button, Sheet } from './ui2';
import { TelegramLinkWhat } from './onboarding/TelegramLinkWhat';

/**
 * The second answer to "Connect Telegram", in the session that pressed the button. It is asked only when two accounts
 * are to become one; a Telegram without an account is connected by the answer in Telegram alone.
 */
export function TelegramLinkConfirm() {
  const requestId = useTelegramLinkRequest((s) => s.requestId);
  const signedIn = useAuth((s) => s.isAuthenticated);
  const [result, setResult] = useState<'merged' | 'failed' | null>(null);
  if (!result && (!requestId || !signedIn)) return null;
  return <Confirm requestId={requestId} result={result} setResult={setResult} />;
}

function Confirm({ requestId, result, setResult }: {
  requestId: string | null;
  result: 'merged' | 'failed' | null;
  setResult: (result: 'merged' | 'failed' | null) => void;
}) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const setRequest = useTelegramLinkRequest((s) => s.set);
  const login = useAuth((s) => s.login);
  const request = trpc.auth.telegramLinkRequest.useQuery({ requestId: requestId ?? '' }, {
    enabled: !!requestId && !result,
    // Only while the tab is visible; the answer is given in Telegram meanwhile
    refetchInterval: 3000,
    refetchOnWindowFocus: 'always',
    staleTime: 0,
    gcTime: 0,
  });
  const finish = trpc.auth.telegramLinkFinish.useMutation();
  const drop = trpc.auth.telegramLinkDrop.useMutation({ meta: { notifyOnError: false } });
  const state = request.data?.state;

  useEffect(() => {
    if (state !== 'gone' || finish.isPending || result) return;
    // Connected by the answer in Telegram, expired or replaced: the account screens read it again
    setRequest(null);
    void utils.user.me.invalidate();
    void utils.settings.get.invalidate();
  }, [state, finish.isPending, result, setRequest, utils]);

  if (result) {
    const close = () => setResult(null);
    return (
      <Sheet
        open
        onClose={close}
        title={t('settings.connectTelegram')}
        description={t(result === 'merged' ? 'settings.telegramLinkMerged' : 'settings.telegramLinkInvalid')}
        footer={<Button className="w-full" onClick={close}>{t('common.close')}</Button>}
      />
    );
  }
  if (!requestId || request.data?.state !== 'confirm') return null;
  const { kind, telegram, account } = request.data;
  const cancel = () => {
    if (finish.isPending) return;
    drop.mutate({ requestId });
    setRequest(null);
  };
  return (
    <Sheet
      open
      onClose={cancel}
      title={t('settings.tgLinkTitle')}
      footer={
        <>
          <Button variant="secondary" onClick={cancel} disabled={finish.isPending}>{t('common.cancel')}</Button>
          <Button
            loading={finish.isPending}
            onClick={() => finish.mutate({ requestId }, {
              onSuccess: (done) => {
                setResult(done.ok ? 'merged' : 'failed');
                setRequest(null);
                // The session goes on in the account that stays
                if (done.ok) login(done.accessToken, done.refreshToken, done.userId);
                void utils.invalidate();
              },
            })}
          >
            {t('settings.tgLinkConfirm')}
          </Button>
        </>
      }
    >
      <p className="text-body text-ink"><TelegramLinkWhat kind={kind} telegram={telegram} account={account} /></p>
      <p className="mt-3 text-body-s font-semibold text-ink-muted">{t('settings.tgLinkOwnerWarn')}</p>
    </Sheet>
  );
}
