import { WEB_APP_URL } from '../../lib/deployment';

/** Live QR. Uses the current origin so two browsers on the same dev server can read each other. */
export function liveInviteUrl(token: string): string {
  const origin = typeof window === 'undefined' ? WEB_APP_URL : window.location.origin;
  return `${origin}/invite/${encodeURIComponent(token)}`;
}

export function appOrigin(): string {
  return WEB_APP_URL;
}
