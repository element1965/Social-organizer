import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { trpc } from '../lib/trpc';
import { nativeAuthUrl, type NativePlatform } from '../lib/nativeReturn';
import { readTelegramAuthResult } from '../lib/telegramAuthResult';
import { ProviderWait } from '../components/onboarding/ProviderWait';

// Telegram's login page returns here in the system browser when the sign-in started in the native app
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

    const p = new URLSearchParams(window.location.search).get('p');
    // Only the app starts this flow. In a plain browser a link with someone else's data must sign no one in
    if (p !== 'ios' && p !== 'android') {
      navigate('/login', { replace: true });
      return;
    }
    const platform: NativePlatform = p;
    const toApp = (path: 'auth-success' | 'auth-error', query: string) => {
      const url = nativeAuthUrl(platform, path, query);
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
