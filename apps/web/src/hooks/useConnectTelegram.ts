import { TELEGRAM_BOT_USERNAME } from '../lib/deployment';
import { Capacitor } from '@capacitor/core';
import { trpc } from '../lib/trpc';
import { useTelegramLinkRequest } from '../lib/telegramLinkRequest';

/** Drops the listener of an earlier tap: one is enough, for as long as the page lives. */
let stopRereading: (() => void) | null = null;

/**
 * "Connect Telegram": a one-time link code opens the bot's mini app (startapp=link_CODE), which asks the
 * person and then attaches this Telegram to the signed-in account. If the Telegram already has an account with a network and this
 * one is still empty, the server folds this one into it, so the person keeps a single account,
 * after a second confirmation here (TelegramLinkConfirm).
 */
export function useConnectTelegram() {
  const utils = trpc.useUtils();
  const generate = trpc.auth.generateLinkCode.useMutation();

  // The linking happens in Telegram. Back here, the next screen reads the account again instead of reusing it.
  const rereadOnReturn = () => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void utils.user.me.invalidate(undefined, { refetchType: 'none' });
      void utils.settings.get.invalidate(undefined, { refetchType: 'none' });
    };
    stopRereading?.();
    document.addEventListener('visibilitychange', onVisible);
    stopRereading = () => document.removeEventListener('visibilitychange', onVisible);
  };

  const connect = () => {
    // Open the window inside the tap: a popup opened after the request would be blocked
    const win = Capacitor.isNativePlatform() ? null : window.open('', '_blank');
    generate.mutate(undefined, {
      onSuccess: ({ code, requestId }) => {
        useTelegramLinkRequest.getState().set(requestId);
        rereadOnReturn();
        const bot = TELEGRAM_BOT_USERNAME;
        const url = `https://t.me/${bot}?startapp=link_${code}`;
        if (win) win.location.href = url;
        else window.open(url, '_blank');
      },
      onError: () => win?.close(),
    });
  };

  return { connect, isPending: generate.isPending };
}
