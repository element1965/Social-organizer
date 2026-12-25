/*
 * Telegram sign-in from the native app. Telegram's login page opens in the system browser and comes back to
 * TELEGRAM_RETURN_URL with the signed data in the fragment (#tgAuthResult=, the redirect protocol of
 * telegram-widget.js). The server checks the signature in loginWithTelegramWidget, as for the website's popup.
 */
import { WEB_APP_URL, TELEGRAM_RETURN_URL } from './deployment';

/**
 * What the app opens: our own page first, which then goes on to Telegram. Telegram's last page calls
 * window.close() right after it starts the return, and a browser obeys when the window has a single page in its
 * history: the sign-in would be lost. With our page before it the call is ignored.
 */
export function telegramStartUrl(botId: number, platform: string, lang: string): string {
  return `${TELEGRAM_RETURN_URL}?${new URLSearchParams({ p: platform, start: String(botId), lang }).toString()}`;
}

/** Telegram's login page; `platform` returns with the result and picks the way back to the app. */
export function telegramAuthUrl(botId: number, platform: string, lang: string): string {
  const params = new URLSearchParams({
    bot_id: String(botId),
    origin: new URL(WEB_APP_URL).origin,
    request_access: 'write',
    lang,
    return_to: `${TELEGRAM_RETURN_URL}?p=${encodeURIComponent(platform)}`,
  });
  return `https://oauth.telegram.org/auth?${params.toString()}`;
}
