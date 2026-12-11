import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { recordLandingEvent, firstTouchCampaign } from '../lib/campaign';
import { SitePage } from '../components/site/SitePage';
import { useLoginHref } from '../components/site/SiteHeader';
import { usePendingInvite } from '../components/site/DeviceEntry';
import { Reveal } from '../components/site/hooks';
import { IconApple, IconGlobe, IconPlay } from '../components/site/icons';
import { usePrefersReducedMotion } from '../lib/scrollPlay';
import { storeLinks } from '../lib/device';
import '../components/home/home.css';

/**
 * Home for a guest (landing v3, after Andrei Lubalin's explainer mockup): a narrated film of how a network of people
 * you know shares a big cost, then four short sections with their sources and the call to start a network.
 * The page speaks English or Russian; every other locale reads the English text until it is translated, so the
 * page body takes its words from a fixed `en` / `ru` translator and stays left to right. Header and footer keep
 * the visitor's language. Signed-in users get the circle instead (App.tsx).
 */

const FILM_VERSION = 1;
const PAGE_LANGS = ['en', 'ru'] as const;
type PageLang = (typeof PAGE_LANGS)[number];

const SOURCES = {
  facebook: 'https://arxiv.org/abs/1111.4503',
  filing: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2020/1026/2020102600165.pdf#page=215',
  caixin: 'https://www.caixinglobal.com/2022-01-15/in-depth-how-chinas-health-care-mutual-aid-industry-folded-in-just-three-years-101830427.html',
  rate: 'https://www.federalreserve.gov/releases/G5A/20200102/',
} as const;

const ext = { target: '_blank', rel: 'noopener noreferrer' } as const;

type Step = { title: string; text: string };
type Figure = { value: string; label: string };

export function LandingPage() {
  const { i18n } = useTranslation();
  const resolved = i18n.resolvedLanguage || i18n.language || 'en';
  const lang: PageLang = (PAGE_LANGS as readonly string[]).includes(resolved) ? (resolved as PageLang) : 'en';
  const t = useMemo(() => i18n.getFixedT(lang), [i18n, lang]);
  const list = <T,>(key: string) => t(key, { returnObjects: true }) as unknown as T[];

  const { search } = useLocation();
  const loginHref = useLoginHref();
  const invite = usePendingInvite();
  const links = storeLinks(invite, firstTouchCampaign());
  // A pending invite or an explicit ?redirect= decides where sign-in leads; otherwise a new network starts at /add.
  const startHref = invite || new URLSearchParams(search).has('redirect') ? loginHref : '/login?redirect=%2Fadd';

  const viewed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (viewed.current === search) return;
    viewed.current = search;
    recordLandingEvent('view', search);
  }, [search]);

  const start = (event: 'film_next' | 'cta_start' | 'hero_start') => () => recordLandingEvent(event, search);

  return (
    <SitePage
      title={t('home.meta.title')}
      description={t('home.meta.description')}
      className="home-page"
      onLogin={() => recordLandingEvent('header_signin', search)}
    >
      <div className="home" lang={lang} dir="ltr">
        <section className="home-hero" aria-labelledby="home-title">
          <ul className="home-badges">
            {list<string>('home.badges').map((badge) => <li key={badge}>{badge}</li>)}
          </ul>
          <h1 id="home-title">Social Organizer</h1>
          <p className="sub">{t('home.hero.subtitle')}</p>
          <p className="lead">{t('home.hero.lead')}</p>
        </section>

        <section className="home-film" aria-label={t('home.film.label')}>
          <Film lang={lang} t={t} startHref={startHref} search={search} onStart={start('film_next')} />
          <div className="home-film-foot">
            <details className="home-story">
              <summary>{t('home.story.title')}</summary>
              <ol>
                {list<Step>('home.story.steps').map((step) => (
                  <li key={step.title}>
                    <b>{step.title}</b> {step.text}
                  </li>
                ))}
              </ol>
            </details>
            <Link className="site-btn primary" to={startHref} onClick={start('hero_start')}>
              {t('home.start')}
            </Link>
          </div>
        </section>

        <Section id="network" title={t('home.network.title')} aside={
          <div className="home-figure">
            <span className="value">{t('home.network.figure')}</span>
            <span className="label">{t('home.network.figureLabel')}</span>
          </div>
        }>
          <p>{t('home.network.text')}</p>
          <p className="home-sources">
            <a href={SOURCES.facebook} {...ext}>{t('home.network.link')}</a>
          </p>
        </Section>

        <Section id="participation" title={t('home.participation.title')}>
          <p>{t('home.participation.text')}</p>
        </Section>

        <Section id="regular" title={t('home.regular.title')} aside={
          <div className="home-figure">
            <span className="kind">{t('home.regular.kind')}</span>
            <span className="value">{t('home.regular.amount')}</span>
            <span className="label">{t('home.regular.cycle')}</span>
          </div>
        }>
          <p>{t('home.regular.text')}</p>
        </Section>

        <Section id="xhb" title={t('home.xhb.title')} wide>
          <p>{t('home.xhb.text')}</p>
          <dl className="home-figures">
            {list<Figure>('home.xhb.figures').map((figure) => (
              <div key={figure.value}>
                <dt>{figure.value}</dt>
                <dd>{figure.label}</dd>
              </div>
            ))}
          </dl>
          <p className="home-sources">
            <span>{t('home.xhb.sources')}:</span>{' '}
            <a href={SOURCES.filing} {...ext}>{t('home.xhb.filing')}</a>
            {' · '}
            <a href={SOURCES.caixin} {...ext}>{t('home.xhb.caixin')}</a>
            {' · '}
            <a href={SOURCES.rate} {...ext}>{t('home.xhb.rate')}</a>
          </p>
        </Section>

        <section className="home-cta" aria-labelledby="home-cta">
          <h2 id="home-cta">{t('home.cta.text')}</h2>
          <Link className="site-btn primary" to={startHref} onClick={start('cta_start')}>
            {t('home.start')}
          </Link>
          <p className="home-platforms">
            <span>{t('home.cta.platforms')}</span>
            <Link to={loginHref} onClick={() => recordLandingEvent('web', search)}>
              <IconGlobe aria-hidden="true" /> {t('home.cta.web')}
            </Link>
            <a href={links.play} {...ext} onClick={() => recordLandingEvent('play', search)}>
              <IconPlay aria-hidden="true" /> Google Play
            </a>
            <a href={links.appstore} {...ext} onClick={() => recordLandingEvent('appstore', search)}>
              <IconApple aria-hidden="true" /> App Store
            </a>
          </p>
        </section>
      </div>
    </SitePage>
  );
}

function Section({ id, title, aside, wide, children }: {
  id: string;
  title: string;
  aside?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <Reveal as="section" className={wide ? 'home-sec wide' : 'home-sec'} aria-labelledby={'home-' + id}>
      <h2 id={'home-' + id}>{title}</h2>
      <div className="body">{children}</div>
      {aside ? <div className="aside">{aside}</div> : null}
    </Reveal>
  );
}

/**
 * The explainer film: muted autoplay once a third of it is on screen (not with reduced motion), native controls,
 * captions from the narration, a button that turns the sound on and starts the narration from the beginning,
 * and the call to start a network when it ends.
 */
function Film({ lang, t, startHref, search, onStart }: {
  lang: PageLang;
  t: (key: string) => string;
  startHref: string;
  search: string;
  onStart: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduceMotion = usePrefersReducedMotion();
  const [muted, setMuted] = useState(true);
  const [ended, setEnded] = useState(false);
  const played = useRef(false);
  const autoplayed = useRef(false);
  const base = `/videos/explainer-${lang}`;

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.muted = true;
    played.current = false;
    autoplayed.current = false;
    setMuted(true);
    setEnded(false);
  }, [lang]);

  useEffect(() => {
    const video = ref.current;
    if (!video || reduceMotion || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || autoplayed.current) return;
      autoplayed.current = true;
      video.muted = true;
      void video.play().catch(() => { /* autoplay refused: the poster and controls stay */ });
    }, { threshold: 0.3 });
    observer.observe(video);
    return () => observer.disconnect();
  }, [reduceMotion, lang]);

  const soundOn = () => {
    const video = ref.current;
    if (!video) return;
    video.muted = false;
    video.currentTime = 0;
    setEnded(false);
    void video.play().catch(() => {});
    recordLandingEvent('film_sound', search);
  };

  const again = () => {
    const video = ref.current;
    if (!video) return;
    video.currentTime = 0;
    setEnded(false);
    void video.play().catch(() => {});
  };

  return (
    <>
      <div className="home-film-head">
        <p className="label">{t('home.film.label')}</p>
        {muted && !ended ? (
          <button type="button" className="home-sound" onClick={soundOn}>
            <SoundIcon />
            {t('home.film.sound')}
          </button>
        ) : null}
      </div>
      <div className="home-frame">
        <video
          key={lang}
          ref={ref}
          controls
          muted
          playsInline
          preload="metadata"
          poster={`${base}.webp?v=${FILM_VERSION}`}
          onPlay={() => {
            setEnded(false);
            if (played.current) return;
            played.current = true;
            recordLandingEvent('film_play', search);
          }}
          onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
          onEnded={() => {
            setEnded(true);
            recordLandingEvent('film_end', search);
          }}
        >
          <source src={`${base}.mp4?v=${FILM_VERSION}`} type="video/mp4" />
          <track kind="captions" src={`${base}.vtt?v=${FILM_VERSION}`} srcLang={lang} label={t('home.film.captions')} default />
        </video>
        {ended ? (
          <div className="home-end">
            <Link className="site-btn primary" to={startHref} onClick={onStart}>
              {t('home.start')}
            </Link>
            <button type="button" className="site-btn ghost" onClick={again}>
              {t('home.film.again')}
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}

function SoundIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H3v6h3l5 4V5Z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  );
}
