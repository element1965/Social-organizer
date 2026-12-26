import React from 'react';
import ReactDOM from 'react-dom/client';
import { useAuth } from './hooks/useAuth';
import { App, prepareFirstScreen } from './App';
import { BrandMark } from './components/ui2/BrandMark';
import { captureBootPhase } from './components/ui2/AppLoader';
import { applyStoredFontScale } from './components/profile/fontScale';
import i18n, { i18nReady, loadEnglishFallback } from './lib/i18n';
import { registerServiceWorkerOnLoad } from './lib/serviceWorker';
import { isOffline } from './lib/connectivity';
import { sweepSavedCopy } from './lib/savedCopy';
import { rememberCampaign } from './lib/campaign';
import { whenIdle } from './lib/whenIdle';
import { quietly, unlessQuiet } from './lib/quietly';
import './index.css';

if (!useAuth.getState().isAuthenticated) rememberCampaign(window.location.search);

/** One automatic reload after a stale lazy chunk. The timestamp blocks a loop. */
const PRELOAD_RELOAD_KEY = 'so.preloadReloadAt';
const PRELOAD_RELOAD_WINDOW_MS = 10_000;

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  // No connection: a reload cannot fetch the missing file; the route boundary explains it instead
  if (isOffline()) return;
  unlessQuiet(reloadOnce);
});

function reloadOnce() {
  let recent = false;
  try {
    const previous = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY) || '0');
    const now = Date.now();
    recent = Number.isFinite(previous) && previous > 0 && now - previous < PRELOAD_RELOAD_WINDOW_MS;
    if (!recent) sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now));
  } catch {
    return;
  }
  if (!recent) window.location.reload();
}

function reloadLabel(): string {
  const fallback = 'Reload the page';
  if (!i18n.isInitialized) return fallback;
  return i18n.t('common.reloadPage', { defaultValue: fallback });
}

/** Calm full-page recovery when a render or a lazy chunk fails after the one reload. */
function ReloadScreen() {
  const label = reloadLabel();
  return (
    <div className="grid min-h-dvh place-items-center bg-canvas px-6 text-center text-ink">
      <div className="flex max-w-xs flex-col items-center gap-5">
        <BrandMark size={56} />
        <p className="text-title font-bold">{label}</p>
        <button
          type="button"
          className="so-focus h-12 rounded-lg bg-care px-5 text-body font-bold text-care-on"
          onClick={() => window.location.reload()}
        >
          {label}
        </button>
      </div>
    </div>
  );
}

class AppErrorBoundary extends React.Component<React.PropsWithChildren, { failed: boolean; attempt: number }> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<{ failed: boolean }> {
    // A DOM node that something outside React already took away (a browser extension or translator,
    // a portal torn down with its parent) throws NotFoundError from removeChild. The state is intact:
    // one quiet remount of the tree beats a "Reload the page" screen.
    if (error instanceof DOMException && error.name === 'NotFoundError' && !domRecovered) {
      domRecovered = true;
      return {};
    }
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    if (error instanceof DOMException && error.name === 'NotFoundError' && !this.state.failed) {
      this.setState((s) => ({ attempt: s.attempt + 1 }));
    }
  }

  render() {
    if (this.state.failed) return <ReloadScreen />;
    return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
  }
}

/** The quiet remount after a stray DOM error happens once per page load, so a real loop still reaches the reload screen. */
let domRecovered = false;

applyStoredFontScale();
sweepSavedCopy();
registerServiceWorkerOnLoad();

function render() {
  // Keep the inline loader animation phase so the React loader continues it
  captureBootPhase();
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </React.StrictMode>,
  );
}

/** The first screen's code is waited for this long; the loader of index.html stays meanwhile, as it would anyway. */
const FIRST_SCREEN_WAIT_MS = 3000;
const firstScreenReady = Promise.race([
  prepareFirstScreen(),
  new Promise((resolve) => window.setTimeout(resolve, FIRST_SCREEN_WAIT_MS)),
]);

/** The stylesheet does not hold back the loader (build/start-files.ts, showLoaderFirst), only the first render. */
const stylesReady = new Promise<void>((resolve) => {
  const waiting = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][media="print"]');
  if (!waiting) return resolve();
  const apply = () => {
    // The link's own handler does this too; a content security policy could one day forbid it
    waiting.media = 'all';
    resolve();
  };
  waiting.addEventListener('load', apply);
  waiting.addEventListener('error', apply);
});

// Render after the user's locale arrives (English in its place when it cannot be loaded); if both fail, render
// anyway with the keys themselves rather than a blank page.
void Promise.allSettled([i18nReady, firstScreenReady, stylesReady]).then(() => {
  render();
  // Not needed by the first screen: every locale has every key (scripts/i18n-check.mjs)
  whenIdle(() => void quietly(loadEnglishFallback).catch(() => undefined), 3000);
});
