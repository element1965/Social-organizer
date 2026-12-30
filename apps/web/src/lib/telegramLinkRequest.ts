import { create } from 'zustand';

const KEY = 'so.telegramLinkRequest';

function stored(): string | null {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}

/** The "Connect Telegram" request made in this tab, until it ends (TelegramLinkConfirm). */
export const useTelegramLinkRequest = create<{ requestId: string | null; set: (requestId: string | null) => void }>((set) => ({
  requestId: stored(),
  set: (requestId) => {
    try {
      if (requestId) sessionStorage.setItem(KEY, requestId);
      else sessionStorage.removeItem(KEY);
    } catch { /* storage unavailable: the request lives as long as the page */ }
    set({ requestId });
  },
}));
