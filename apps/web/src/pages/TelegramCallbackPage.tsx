import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { trpc } from '../lib/trpc';
import { nativeAuthUrl, type NativePlatform } from '../lib/nativeReturn';
import { readTelegramAuthResult } from '../lib/telegramAuthResult';
import { telegramAuthUrl } from '../lib/telegramReturn';
import { ProviderWait } from '../components/onboarding/ProviderWait';

/** Goes on once the page has loaded: a move before that would replace this page in the history (telegramStartUrl). */
function openAfterLoad(url: string) {
  const go = () => setTimeout(() => window.location.assign(url), 50);
  if (document.readyState === 'complete') go();
  else window.addEventListener('load', go, { once: true });
}

// The app opens this page with ?start=<bot id>, and it goes on to Telegram's login page. Telegram returns here
// in the system browser when the sign-in started in the native app
// (the website gets the same data from the popup, without this page). The tokens go to the app by a deep link.
export function TelegramCallbackPage() {
  const navigate = useNavigate();
  const called = useRef(false);
  /** The deep link back to the app, offered as a button in case the browser does not follow it by itself. */
  const [appLink, setAppLink] = useState<string | null>(null);
  const signIn = trpc.auth.loginWithTelegramWidget.useMutation({ meta: { notifyOnError: false } });

  useEffect(() => {
    if (called.current) return;
    called.current = true;

    const query = new URLSearchParams(window.location.search);
    const p = query.get('p');
    // Only the app starts this flow. In a plain browser a link with someone else's data must sign no one in
    if (p !== 'ios' && p !== 'android') {
      navigate('/login', { replace: true });
      return;
    }
    const platform: NativePlatform = p;
    const botId = query.get('start');
    if (botId && /^\d{1,15}$/.test(botId)) {
      openAfterLoad(telegramAuthUrl(Number(botId), platform, query.get('lang') || 'en'));
      return;
    }
    const toApp = (path: 'auth-success' | 'auth-error', params: string) => {
      const url = nativeAuthUrl(platform, path, params);
      window.location.href = url;
      setTimeout(() => setAppLink(url), 1500);
    };

    const data = readTelegramAuthResult(window.location.hash);
    if (!data) {
      toApp('auth-error', 'reason=cancelled');
      return;
    }
    signIn.mutate(data, {
      onSuccess: (r) => toApp('auth-success', new URLSearchParams({
        at: r.accessToken,
        rt: r.refreshToken,
        uid: r.userId,
        isNew: r.isNew ? '1' : '0',
      }).toString()),
      onError: () => toApp('auth-error', 'reason=failed'),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <ProviderWait provider="telegram" appLink={appLink} />;
}
