import { ANDROID_APP_PACKAGE, NATIVE_AUTH_SCHEME } from './deployment';
/*
 * How the system browser hands a Google or Telegram sign-in back to the native app. The Apple flow does the same on the
 * server (apps/api/src/index.ts, appleRedirect). iOS opens the app by its URL scheme; Android gets an intent://
 * link, which also closes the Chrome Custom Tab. Safari on iOS cannot open intent:// at all.
 */
import { detectDevice } from './device';

export type NativePlatform = 'ios' | 'android';

type NavLike = Parameters<typeof detectDevice>[0];

/** The platform the sign-in started on: the one in the OAuth state, else this browser's device (older states). */
export function nativePlatform(fromState: unknown, nav?: NavLike): NativePlatform {
  if (fromState === 'ios' || fromState === 'android') return fromState;
  return detectDevice(nav) === 'ios' ? 'ios' : 'android';
}

/**
 * socialorganizer://auth-success?… on iOS; the intent:// link on Android. The Android link carries no web
 * fallback: Chrome refuses to open an app when nobody tapped the page (a sign-in confirmed in Chrome's own
 * sheet or in Telegram), and a fallback would then replace the page, with its "open the app" button, by the site.
 */
export function nativeAuthUrl(platform: NativePlatform, path: 'auth-success' | 'auth-error', query: string): string {
  if (platform === 'ios') return `${NATIVE_AUTH_SCHEME}://${path}?${query}`;
  return `intent://${path}?${query}#Intent;scheme=${NATIVE_AUTH_SCHEME};package=${ANDROID_APP_PACKAGE};end`;
}
