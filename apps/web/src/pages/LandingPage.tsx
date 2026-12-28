import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Closing, Project, Rules } from '../components/home/Closing';
import { Demo } from '../components/home/Demo';
import { Grow } from '../components/home/Grow';
import { ChainFaces, Hero } from '../components/home/Hero';
import { Choice, Motion } from '../components/home/parts';
import { HOME_LANGUAGES, homeLanguage, homeWords } from '../components/home/copy';
import { STACKED, useNetwork, type Face } from '../components/home/useNetwork';
import { useCurrentLanguage, usePickLanguage } from '../components/profile/LanguageSheet';
import { usePendingInvite } from '../components/site/DeviceEntry';
import { SiteBrand, ThemeButton, useLoginHref } from '../components/site/SiteHeader';
import { useDocumentTitle, useMediaQuery } from '../components/site/hooks';
import { firstTouchCampaign, recordLandingEvent } from '../lib/campaign';
import { storeLinks } from '../lib/device';
import { usePrefersReducedMotion } from '../lib/scrollPlay';
import appStoreIcon from '../components/home/icons/apple.svg?inline';
import playIcon from '../components/home/icons/google-play-icon.svg?inline';
import telegramIcon from '../components/home/icons/telegram.svg?inline';
import '../components/site/site.css';
import '../components/home/home.css';

/**
 * Home for a guest, after the author's mockup V6: the words are his (components/home/copy), the look is ours.
 * Night sections (the opening, the example, the way in) show one network drawn behind the page; the light ones between
 * them follow the theme. Signed-in users get the circle instead (App.tsx).
 */

const MOTION_PAUSED_KEY = 'so.landing.motionPaused';

function storedPause(): boolean {
  try {
    return localStorage.getItem(MOTION_PAUSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function LandingPage() {
  const { t } = useTranslation();
  const lang = homeLanguage(useCurrentLanguage());
  const pickLanguage = usePickLanguage();
  const words = useMemo(() => homeWords(lang), [lang]);
  const { header, closing } = words.copy;
  const { search } = useLocation();
  const loginHref = useLoginHref();
  const links = storeLinks(usePendingInvite(), firstTouchCampaign());
  const still = usePrefersReducedMotion();
  const stacked = useMediaQuery(STACKED);
  const [paused, setPaused] = useState(storedPause);
  /** Undefined until it is known whether this browser can draw the network. */
  const [drawn, setDrawn] = useState<boolean>();
  const [known, setKnown] = useState(50);
  /** Where the reader is, for the header and the short ways. */
  const [place, setPlace] = useState<'first' | 'between' | 'last'>('first');
  /** The example is on the screen: it has buttons of its own. */
  const [busy, setBusy] = useState(false);
  const [back, setBack] = useState(false);
  useDocumentTitle(t('home.meta.title'), t('home.meta.description'));

  const viewed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (viewed.current === search) return;
    viewed.current = search;
    recordLandingEvent('view', search);
  }, [search]);

  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const faces = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let before = window.scrollY;
    const look = () => {
      // On a phone the short ways lie over the words, so they come only when the reader turns back.
      const y = window.scrollY;
      if (Math.abs(y - before) > 6) {
        setBack(y < before);
        before = y;
      }
      const demo = document.getElementById('demo')?.getBoundingClientRect();
      setBusy(!!demo && demo.top < window.innerHeight && demo.bottom > 0);
      const start = document.getElementById('start')?.getBoundingClientRect().top ?? Infinity;
      setPlace(y < 40 ? 'first' : start < window.innerHeight * 0.5 ? 'last' : 'between');
    };
    look();
    window.addEventListener('scroll', look, { passive: true });
    return () => window.removeEventListener('scroll', look);
  }, []);

  /** The portraits and the numbers of the handshakes go with the network, frame by frame. */
  const onChain = useCallback((at: readonly Face[], shown: number) => {
    const layer = faces.current;
    if (!layer) return;
    const items = layer.children as HTMLCollectionOf<HTMLElement>;
    const links = at.length - 1;
    for (let i = 0; i < items.length; i++) {
      const el = items[i]!;
      const link = i >= at.length;
      const n = link ? i - at.length : i;
      const { x, y, scale } = at[n]!;
      const next = at[n + 1]!;
      // A number stands on its curved link (`bend` in network.ts), clear of the name under the farther face.
      const t = 0.4;
      const off = 0.3 * t * (1 - t);
      const left = link ? x + (next.x - x) * t - (next.y - y) * off : x;
      const top = link ? y + (next.y - y) * t + (next.x - x) * off : y;
      el.style.opacity = Math.min(1, Math.max(0, shown * (links + 1) - (link ? n + 0.6 : n))).toFixed(3);
      el.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0) scale(${(link ? 1 : 0.55 + scale * 0.45).toFixed(3)})`;
    }
  }, []);

  const network = useNetwork({ root, scene, canvas }, { playing: !paused && !still, still, onReady: setDrawn, onChain });
  const onProgress = useCallback((wave: number, part: number) => network.current?.setNeed(wave, part), [network]);

  const toggleMotion = () => setPaused((was) => {
    try {
      localStorage.setItem(MOTION_PAUSED_KEY, String(!was));
    } catch {
      // Private mode: the choice lasts for this visit.
    }
    return !was;
  });

  /** To the opening or straight to the way in: the page dips for a moment instead of flying through everything. */
  const leap = (event: MouseEvent<HTMLAnchorElement>) => {
    const target = document.getElementById(event.currentTarget.hash.slice(1));
    if (!target || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    const page = document.documentElement;
    const land = () => {
      window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY, behavior: 'instant' });
      target.querySelector<HTMLElement>('h1, h2')?.focus({ preventScroll: true });
      requestAnimationFrame(() => delete page.dataset.leaping);
    };
    page.dataset.leaping = 'true';
    if (still) land();
    else window.setTimeout(land, 190);
  };

  // Reduced motion: nothing moves, so there is nothing to pause.
  const { pause, resume } = words.copy.hero;
  const motion = still || !drawn ? null : <Motion paused={paused} label={paused ? resume : pause} onPress={toggleMotion} />;

  const stores = [
    ['appstore', t('landing.start.appstore'), appStoreIcon],
    ['play', t('landing.start.play'), playIcon],
    ['telegram', 'Telegram', telegramIcon],
  ] as const;

  return (
    <div className="home" ref={root} lang={lang} dir="ltr" data-at={place} data-back={(back && !busy) || undefined}>
      <div className="home-scene dark" ref={scene} aria-hidden="true">
        <canvas ref={canvas} />
        {drawn && !stacked ? <ChainFaces words={words} layer={faces} /> : null}
      </div>

      <header className="home-top dark">
        <div className="home-wrap">
          <SiteBrand />
          <p>{header.tagline}</p>
          <div className="right">
            <Choice value={lang} label={t('landing.site.language')} options={HOME_LANGUAGES.map((code) => [code, code.toUpperCase()] as const)} onPick={pickLanguage} />
            <ThemeButton />
            <Link to={loginHref} className="home-btn small" onClick={() => recordLandingEvent('header_signin', search)}>{header.open}</Link>
          </div>
        </div>
      </header>

      <main id="main">
        <Hero words={words} network={network} anchored={drawn !== false && !stacked} picture={drawn === false} motion={motion} />
        <Grow words={words} known={known} onKnown={setKnown} />
        <Demo words={words} known={known} still={still} motion={motion} onProgress={onProgress} />
        <Rules words={words} />
        <Closing
          words={words}
          motion={motion}
          ways={(
            <div className="ways">
              <Link to={loginHref} className="home-btn primary" onClick={() => recordLandingEvent('web', search)}>{closing.open}</Link>
              <div>
                {stores.map(([entry, name, icon]) => (
                  <a key={entry} className="home-btn" href={links[entry]} target="_blank" rel="noopener noreferrer" onClick={() => recordLandingEvent(entry, search)}>
                    <img className={entry === 'appstore' ? 'mono' : undefined} src={icon} alt="" width={20} height={20} /><span>{name}</span>
                  </a>
                ))}
              </div>
            </div>
          )}
        />
      </main>
      <Project
        words={words}
        legal={(
          <nav className="legal" aria-label={t('landing.site.nav')}>
            <Link to="/privacy">{t('landing.site.privacy')}</Link>
            <Link to="/terms">{t('landing.site.terms')}</Link>
            <Link to="/delete-account">{t('landing.site.deleteAccount')}</Link>
          </nav>
        )}
      />

      <nav className="home-dock dark" aria-label={t('home.dock.label')}>
        <a className="up" href="#top" onClick={leap} aria-label={t('home.dock.top')} title={t('home.dock.top')}>
          <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 16V4M4.8 9.2 10 4l5.2 5.2" /></svg>
        </a>
        <a className="end" href="#start" onClick={leap} aria-label={t('home.dock.end')} title={t('home.dock.end')}>
          <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3v10M4.8 8 10 13.2 15.2 8M4 17h12" /></svg>
        </a>
      </nav>
    </div>
  );
}
