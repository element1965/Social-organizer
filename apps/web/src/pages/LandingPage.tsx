import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { RTL_LANGUAGES } from '@so/i18n/languages';
import { FIRST, NEED_SUM, SECOND, THIRD } from '../components/home/layout';
import { STORIES, useNetwork, type Label, type Network, type StoryId } from '../components/home/useNetwork';
import { usePendingInvite } from '../components/site/DeviceEntry';
import { SiteFooter } from '../components/site/SiteFooter';
import { LanguageSelect, SiteBrand, ThemeButton, useLoginHref } from '../components/site/SiteHeader';
import { IconGlobe } from '../components/site/icons';
import { useDocumentTitle, useSitePhone } from '../components/site/hooks';
import { formatIsolatedMoney } from '../components/ui2/format';
import { useIsDark } from '../hooks/useIsDark';
import { firstTouchCampaign, recordLandingEvent } from '../lib/campaign';
import { SITE_ORIGIN, storeLinks, useDevice } from '../lib/device';
import { usePrefersReducedMotion } from '../lib/scrollPlay';
import appStoreIcon from '../components/home/icons/apple.svg?inline';
import playIcon from '../components/home/icons/google-play-icon.svg?inline';
import telegramIcon from '../components/home/icons/telegram.svg?inline';
import '../components/site/site.css';
import '../components/home/home.css';

/**
 * Home for a guest, in six screens: what it is, how the network grows, the community it becomes, mutual support in
 * an emergency, four plain questions, and the ways in. One network is drawn behind all but the questions (components/home);
 * scrolling moves it from one step to the next. Signed-in users get the circle instead (App.tsx).
 */

const MOTION_PAUSED_KEY = 'so.landing.motionPaused';
const QUESTIONS = [1, 2, 3, 4] as const;
/** Each person in the example adds 50; the numbers are people at that handshake, not a running total. */
const GROWTH = [1, FIRST, SECOND, THIRD] as const;
/** What people do together, in the order of the example groups. Only the first works in the app today. */
const KINDS = ['support', 'craft', 'project', 'initiative'] as const;
/** Sums shown beside a few of those who take part. */
const SUMS = [5, 20, 1, 50, 10, 25, 15, 3] as const;
const ext = { target: '_blank', rel: 'noopener noreferrer' } as const;

type Entry = 'web' | 'play' | 'appstore' | 'telegram';

function storedPause(): boolean {
  try {
    return localStorage.getItem(MOTION_PAUSED_KEY) === 'true';
  } catch {
    return false;
  }
}

function EntryIcon({ entry }: { entry: Entry }) {
  if (entry === 'web') return <IconGlobe />;
  const icon = { play: playIcon, appstore: appStoreIcon, telegram: telegramIcon }[entry];
  return <img className={entry === 'appstore' ? 'mono' : undefined} src={icon} alt="" width={20} height={20} />;
}

const beatsOf = (id: StoryId) => Array.from({ length: STORIES[id].beats }, (_, i) => i + 1);

export function LandingPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage || i18n.language || 'en';
  const rtl = RTL_LANGUAGES.includes(lang);
  const dark = useIsDark();
  const { search } = useLocation();
  const loginHref = useLoginHref();
  const invite = usePendingInvite();
  const links = storeLinks(invite, firstTouchCampaign());
  const phone = useSitePhone();
  const device = useDevice();
  const primary: Entry = phone && device !== 'desktop' ? (device === 'ios' ? 'appstore' : 'play') : 'web';
  const still = usePrefersReducedMotion();
  const [paused, setPaused] = useState(storedPause);
  const [drawn, setDrawn] = useState<boolean>();
  const nf = useMemo(() => new Intl.NumberFormat(lang), [lang]);
  const people = useCallback((count: number) => t('circle.stats.peopleShort', { count }), [t]);
  useDocumentTitle(t('home.meta.title'), t('home.meta.description'));

  const viewed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (viewed.current === search) return;
    viewed.current = search;
    recordLandingEvent('view', search);
  }, [search]);

  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const grow = useRef<HTMLElement>(null);
  const together = useRef<HTMLElement>(null);
  const need = useRef<HTMLElement>(null);
  const facts = useRef<HTMLElement>(null);
  const start = useRef<HTMLElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const count = useRef<HTMLElement>(null);
  const told = useRef<HTMLSpanElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const steps = useRef<Partial<Record<StoryId, HTMLDivElement | null>>>({});
  const filled = useRef<Partial<Record<StoryId, string>>>({});
  const beat = useRef(-1);

  /** Every drawn frame: which beat is on, and the two numbers that count with the picture. */
  const onStory = useCallback((story: number, wave: number) => {
    const page = root.current;
    if (!page) return;
    const nearest = Math.round(story);
    if (nearest !== beat.current) {
      beat.current = nearest;
      page.querySelectorAll<HTMLElement>('[data-beat]').forEach((el) => el.classList.toggle('on', Number(el.dataset.beat) === nearest));
    }
    if (count.current && story > 0 && story < 5) {
      const at = Math.min(3, Math.max(0, story - 1));
      const i = Math.min(2, Math.floor(at));
      const from = GROWTH[i]!;
      const to = GROWTH[i + 1]!;
      const text = nf.format(Math.round(from * Math.pow(to / from, at - i)));
      if (count.current.textContent !== text) count.current.textContent = text;
    }
    if (told.current && story > 6 && story < 11) {
      const text = people(Math.round(wave * NEED_SUM));
      if (told.current.textContent !== text) told.current.textContent = text;
    }
    for (const id of Object.keys(STORIES) as StoryId[]) {
      const { first, beats } = STORIES[id];
      const done = Math.min(beats, Math.max(0, story - first + 1)).toFixed(3);
      if (filled.current[id] !== done) steps.current[id]?.style.setProperty('--done', filled.current[id] = done);
    }
  }, [nf, people]);

  const onReady = useCallback((network: Network | null) => {
    setDrawn(!!network);
    const box = labels.current;
    if (!network) {
      // The words stand on the first step of each story, as on a page without the network
      root.current?.querySelectorAll('[data-beat]').forEach((el) => el.classList.toggle('on', !el.previousElementSibling));
      return;
    }
    if (!box) return;
    const node: Record<string, number> = { you: 0, asked: 0, near: network.chain.near, far: network.chain.far };
    const seats = network.taking;
    const list: Label[] = [...box.querySelectorAll<HTMLElement>('[data-label]')].map((el) => {
      const name = el.dataset.label!;
      const seat = Number(el.dataset.seat ?? -1);
      return {
        el,
        node: name === 'kind' ? network.groups[Number(el.dataset.group)]! : seat >= 0 ? seats[Math.floor((seat * seats.length) / SUMS.length)]! : node[name]!,
        outward: name === 'sum',
        side: name === 'sum' || name === 'kind' ? 0 : el.classList.contains('ask') ? -1 : 1,
        from: Number(el.dataset.from),
        to: Number(el.dataset.to),
      };
    });
    network.setLabels(list);
  }, []);

  useNetwork({ root, canvas, stories: { grow, together, need }, facts, start, card }, { playing: !paused && !still, still, rtl, onReady, onStory });

  const toggleMotion = () => setPaused((was) => {
    try {
      localStorage.setItem(MOTION_PAUSED_KEY, String(!was));
    } catch {
      // Private mode: the choice lasts for this visit.
    }
    return !was;
  });

  /** To the opening or straight to the way in: the page dips for a moment instead of flying through every step. */
  const leap = (event: MouseEvent<HTMLAnchorElement>) => {
    const id = event.currentTarget.hash.slice(1);
    const target = document.getElementById(id);
    if (!target || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    const page = document.documentElement;
    const land = () => {
      window.scrollTo({ top: id === 'top' ? 0 : target.getBoundingClientRect().top + window.scrollY, behavior: 'instant' });
      target.querySelector<HTMLElement>('h1, h2')?.focus({ preventScroll: true });
      requestAnimationFrame(() => delete page.dataset.leaping);
    };
    page.dataset.leaping = 'true';
    if (still) land();
    else window.setTimeout(land, 190);
  };

  const enter = (entry: Entry, where: 'hero' | 'start') => {
    const names: Record<Entry, string> = {
      web: t('home.hero.ctaWeb'),
      play: t('landing.start.play'),
      appstore: t('landing.start.appstore'),
      telegram: 'Telegram',
    };
    const props = {
      className: `home-btn${entry === primary ? ' primary' : ''}`,
      onClick: () => {
        if (where === 'hero') recordLandingEvent('hero_start', search);
        recordLandingEvent(entry, search);
      },
    };
    const content = <><EntryIcon entry={entry} /><span>{names[entry]}</span></>;
    return entry === 'web'
      ? <Link key={entry} to={loginHref} {...props}>{content}</Link>
      : <a key={entry} href={links[entry]} {...ext} {...props}>{content}</a>;
  };
  const order = (entries: Entry[]) => [primary, ...entries.filter((entry) => entry !== primary)];
  const title = t('home.hero.title');
  const qr = `${SITE_ORIGIN}/get${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;

  const story = (id: StoryId, ref: RefObject<HTMLElement | null>) => (
    <section className={`home-story ${id}`} id={id} ref={ref} aria-labelledby={`home-${id}`}>
      <div className="pin">
        <div className="home-wrap">
          <h2 id={`home-${id}`}>{t(`home.${id}.title`)}</h2>
          <div className="told">
            {id === 'grow' ? <b className="count" ref={count} aria-hidden="true">{nf.format(1)}</b> : null}
            <ol>
              {beatsOf(id).map((n) => (
                <li key={n} data-beat={STORIES[id].first + n - 1} className={n === 1 ? 'on' : undefined}>
                  <h3>{t(`home.${id}.b${n}.title`)}</h3>
                  {id === 'grow' ? <b className="still">{nf.format(GROWTH[n - 1]!)}</b> : null}
                  <p>{t(`home.${id}.b${n}.text`)}</p>
                </li>
              ))}
            </ol>
            <div className="steps" ref={(el) => void (steps.current[id] = el)} aria-hidden="true">{beatsOf(id).map((n) => <i key={n} style={{ '--n': n - 1 } as CSSProperties} />)}</div>
            {id === 'grow' ? <p className="note">{t('home.grow.note')}</p> : null}
          </div>
        </div>
      </div>
    </section>
  );

  return (
    <div className="home scene-follows-theme" ref={root}>
      <div className="home-scene" aria-hidden="true">
        <canvas ref={canvas} />
        {drawn === false ? <img src={`/landing/app/circle-graph-${dark ? 'dark' : 'light'}.webp`} alt="" /> : null}
        <div className="labels" ref={labels}>
          <span data-label="you" data-from="0.55" data-to="5.5">{t('common.you')}</span>
          <span data-label="asked" data-from="6.6" data-to="10.6" className="ask">{formatIsolatedMoney(NEED_SUM)}</span>
          <span data-label="asked" data-from="7.42" data-to="8.5" className="reached" ref={told}>{people(NEED_SUM)}</span>
          <span data-label="near" data-from="8.6" data-to="9.4" className="care">{t('home.grow.b2.title')}</span>
          <span data-label="far" data-from="8.6" data-to="9.4" className="care">{t('home.grow.b3.title')}</span>
          {SUMS.map((sum, i) => (
            <span key={sum} data-label="sum" data-seat={i} data-from="9.6" data-to="10.6" className="care">{formatIsolatedMoney(sum)}</span>
          ))}
          {KINDS.map((kind, i) => (
            <span key={kind} data-label="kind" data-group={i} data-from="5.6" data-to="6.45" className={i ? 'kind' : 'kind works'}>
              {t(`home.together.kinds.${kind}`)} <small>{t(i ? 'home.together.next' : 'home.together.now')}</small>
            </span>
          ))}
        </div>
      </div>

      <header className="home-top">
        <div className="home-wrap">
          <SiteBrand />
          <div className="right">
            <LanguageSelect />
            <ThemeButton />
            <Link to={loginHref} className="home-btn small" onClick={() => recordLandingEvent('header_signin', search)}>{t('landing.site.login')}</Link>
          </div>
        </div>
      </header>

      <main id="main">
        <section className="home-hero" id="top" aria-labelledby="home-title">
          <div className="home-wrap">
            <div className="words">
              <h1 id="home-title" tabIndex={-1}>
                {title.split(' ').map((word, i) => (
                  <span key={i} className="word" style={{ '--n': i } as CSSProperties}><span>{word}</span>{' '}</span>
                ))}
              </h1>
              <p className="lead">{t('home.hero.lead')}</p>
              <div className="ways">{order(['web', 'play', 'appstore']).map((entry) => enter(entry, 'hero'))}</div>
            </div>
          </div>
        </section>

        {story('grow', grow)}
        {story('together', together)}
        {story('need', need)}

        <section className="home-facts" id="facts" ref={facts} aria-labelledby="home-facts">
          <div className="home-wrap">
            <h2 id="home-facts">{t('home.facts.title')}</h2>
            <dl>
              {QUESTIONS.map((n) => (
                <div key={n}>
                  <dt>{t(`home.facts.q${n}.q`)}</dt>
                  <dd>{t(`home.facts.q${n}.a`)}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="home-start" id="start" ref={start} aria-labelledby="home-start">
          <div className="home-wrap">
            <div className="words">
              <h2 id="home-start" tabIndex={-1}>{t('home.start.title')}</h2>
              <p className="lead">{t('home.start.text')}</p>
              <div className="ways">{order(['web', 'play', 'appstore', 'telegram']).map((entry) => enter(entry, 'start'))}</div>
            </div>
            <div className="card" ref={card}>
              <QRCodeSVG value={qr} level="M" marginSize={0} title={t('landing.start.qrAria')} />
              <p>{t('home.start.qr')}</p>
            </div>
          </div>
        </section>
      </main>

      <nav className="home-dock" aria-label={t('home.dock.label')}>
        <a className="up" href="#top" onClick={leap} aria-label={t('home.dock.top')} title={t('home.dock.top')}>
          <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 16V4M4.8 9.2 10 4l5.2 5.2" /></svg>
        </a>
        {still ? null : (
          <button type="button" onClick={toggleMotion} aria-label={t(paused ? 'landing.motion.play' : 'landing.motion.pause')} title={t(paused ? 'landing.motion.play' : 'landing.motion.pause')}>
            <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true">
              {paused ? <path d="M6 3.8v12.4c0 .6.7 1 1.2.7l9.4-6.2a.8.8 0 0 0 0-1.4L7.2 3.1c-.5-.3-1.2.1-1.2.7Z" /> : <path d="M5 4h3.4v12H5zM11.6 4H15v12h-3.4z" />}
            </svg>
          </button>
        )}
        <a className="qr" href="#start" onClick={leap} aria-label={t('home.dock.end')} title={t('home.dock.end')}>
          <svg className="code" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d="M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3zM12 12h2v2M17 12v2.5M12 17h2M17 17h-.1" strokeLinecap="round" /></svg>
          <svg className="down" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3v10M4.8 8 10 13.2 15.2 8M4 17h12" /></svg>
        </a>
      </nav>

      <div className="home-foot"><div className="home-wrap"><SiteFooter /></div></div>
    </div>
  );
}
