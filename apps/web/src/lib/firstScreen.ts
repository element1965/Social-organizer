export type FirstScreen = 'app' | 'landing' | 'invite' | null;

/**
 * The screen a direct visit opens, when it is one worth loading ahead: the Circle, the guest home or an invite.
 * null: anything else, loaded as the router reaches it. The first script of index.html decides the same way for
 * the preloads.
 */
export function firstScreen(visit: {
  pathname: string;
  search: string;
  session: boolean;
  /** An invite kept from before the sign-in: the home opens it instead of the Circle. */
  pendingInvite: boolean;
  native: boolean;
  telegram: boolean;
}): FirstScreen {
  if (/^\/(?:invite|i)\/[\w-]+$/.test(visit.pathname)) return 'invite';
  if (visit.pathname !== '/' || new URLSearchParams(visit.search).get('invite')) return null;
  if (visit.session) return visit.pendingInvite ? null : 'app';
  // The native app opens the sign-in screen, the Mini App signs the person in
  return visit.native || visit.telegram ? null : 'landing';
}
