import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { readPendingInvite, safeInviteToken } from '../components/onboarding/flow';
import { Trans, useTranslation } from 'react-i18next';
import { heroCta, useDevice } from '../lib/device';
import { ChainFigure, JoinFigure, OrbitFigure, type ChainStep, type JoinStep, type OrbitDepth } from '../components/figures';
import { useStoreLinks } from '../components/site/DeviceEntry';
import { Reveal, usePlayOnEnter } from '../components/site/hooks';
import { useLoginHref } from '../components/site/SiteHeader';
import { SitePage } from '../components/site/SitePage';
import { useFigureLabels } from '../components/site/figureLabels';
import { formatIsolatedMoney, formatMoney } from '../components/ui2/format';

const B = { b: <b /> };
/** People per ring when everyone knows six (the example on the page). */
const RING_SIZES = [6, 36, 216] as const;
const SHARE = 15;

/** Rows of the comparison with China's online mutual aid platforms (how.compare.rows). */
const COMPARE_ROWS = 6;

/**
 * "How it works" (`/how`, screens.md §17), in the order things happen: the network is built first (a new person,
 * then how far it reaches), a Need travels inside it, and last the closest real example, China's online mutual aid
 * platforms, side by side with Social Organizer. One markup for 1280 and 390.
 * Each figure plays its sequence when half of it is on screen and again on every return, until the reader
 * picks a step. That first choice stops the sequence. Sections fade in once.
 * Under prefers-reduced-motion figures show their final state.
 */
export function HowPage() {
  const { t } = useTranslation();
  const device = useDevice();
  const labels = useFigureLabels();
  const links = useStoreLinks();
  const loginHref = useLoginHref();
  const arr = (key: string) => t(key, { returnObjects: true }) as unknown as string[];
  // Opened from an invite (the guest skipped the landing): every way out leads back to that invite
  const [params] = useSearchParams();
  const invite = safeInviteToken(params.get('invite')) ?? (params.has('invite') ? readPendingInvite() : null);
  const backToInvite = invite ? `/invite/${encodeURIComponent(invite)}` : null;

  /* 2. handshake rings */
  const [depth, setDepth] = useState<OrbitDepth>(0);
  const orbit = usePlayOnEnter<OrbitDepth>(setDepth, [0, 1, 2], 900);
  const rings = arr('how.orbit.rings');
  const orbitSays = arr('how.orbit.says');
  const reach = RING_SIZES.slice(0, depth + 1).reduce((a, n) => a + n, 0) * SHARE;

  /* 3. path through acquaintances */
  const [chain, setChain] = useState<ChainStep>(0);
  const chainPlay = usePlayOnEnter<ChainStep>(setChain, [0, 1, 2], 1000);
  const chainSays = arr('how.chain.says');

  /* 1. a new person */
  const [join, setJoin] = useState<JoinStep>(0);
  const joinPlay = usePlayOnEnter<JoinStep>(setJoin, [0, 1], 1400);
  const joinSays = arr('how.join.says');
  const rows = Array.from({ length: COMPARE_ROWS }, (_v, i) => arr(`how.compare.rows.${i}`));

  // "Start": the device's own way in (Google Play, App Store, or the browser on a computer).
  const primary = heroCta(device).primary;
  const startHref = primary.id === 'play' ? links.play : primary.id === 'appstore' ? links.appstore : null;

  return (
    <SitePage title={t('how.meta.title')} description={t('how.meta.description')} active="how" className="site-how" picture>
      <Reveal as="section" className="site-hero1" aria-labelledby="how-title">
        {backToInvite ? (
          <Link className="site-btn secondary md mb-6 self-start" to={backToInvite}>
            ← {t('how.backToInvite')}
          </Link>
        ) : null}
        <h1 id="how-title">{t('how.hero.title')}</h1>
        <p className="lead">
          <Trans i18nKey="how.hero.lead" components={B} />
        </p>
      </Reveal>

      <Reveal as="section" className="site-sec" aria-labelledby="join-title">
        <div className="copy">
          <h2 id="join-title">{t('how.join.title')}</h2>
          <p className="lead">{t('how.join.lead')}</p>
          <p className="site-say" aria-live="polite">
            <Trans defaults={joinSays[join] ?? ''} components={B} />
          </p>
        </div>
        <div ref={joinPlay.ref} className="site-fig chain">
          <JoinFigure step={join} labels={labels.join} onSelect={joinPlay.choose} />
        </div>
      </Reveal>

      <Reveal as="section" className="site-sec" aria-labelledby="orbit-title">
        <div className="copy">
          <h2 id="orbit-title">{t('how.orbit.title')}</h2>
          <p className="lead">
            <Trans i18nKey="how.orbit.lead" components={B} />
          </p>
          <div className="site-chips" role="group" aria-label={t('how.orbit.ringsAria')}>
            {rings.map((r, k) => (
              <button key={r} type="button" aria-pressed={k === depth} onClick={() => orbit.choose(k as OrbitDepth)}>
                {r}
              </button>
            ))}
          </div>
          <p className="site-say" aria-live="polite">
            <Trans defaults={orbitSays[depth] ?? ''} components={B} />
          </p>
          <div className="site-sum">
            <b><bdi dir="ltr">{formatMoney(reach)}</bdi></b>
            <span>{t('how.orbit.sumNote', { share: formatIsolatedMoney(SHARE) })}</span>
          </div>
        </div>
        <div ref={orbit.ref} className="site-fig orbit">
          <OrbitFigure depth={depth} labels={labels.orbit} />
        </div>
      </Reveal>

      <Reveal as="section" className="site-sec" aria-labelledby="chain-title">
        <div className="copy">
          <h2 id="chain-title">{t('how.chain.title')}</h2>
          <p className="lead">{t('how.chain.lead')}</p>
          <p className="site-say" aria-live="polite">
            <Trans defaults={chainSays[chain] ?? ''} components={B} />
          </p>
        </div>
        <div ref={chainPlay.ref} className="site-fig chain">
          <ChainFigure step={chain} labels={labels.chain} onSelect={chainPlay.choose} />
        </div>
      </Reveal>

      <Reveal as="section" className="site-sec site-compare-sec" aria-labelledby="compare-title">
        <div className="copy">
          <h2 id="compare-title">{t('how.compare.title')}</h2>
          <p className="lead">
            <Trans i18nKey="how.compare.lead" components={B} />
          </p>
          <p className="site-note">{t('how.compare.note')}</p>
        </div>
        <table className="site-compare">
          <caption className="sr-only">{t('how.compare.caption')}</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">{t('how.compare.them')}</th>
              <th scope="col">{t('how.compare.us')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[0]}>
                <th scope="row">{r[0]}</th>
                <td>{r[1]}</td>
                <td>{r[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>

      <Reveal as="section" className="site-endcta" aria-labelledby="cta-title">
        <div className="site-endcta-copy">
          <h2 id="cta-title">{t('how.cta.title')}</h2>
          {backToInvite ? null : (
            <p className="site-note">
              <Link to="/groups">{t('how.groupsLink')}</Link>
            </p>
          )}
        </div>
        {backToInvite ? (
          <Link className="site-btn primary" to={backToInvite}>
            {t('how.backToInvite')}
          </Link>
        ) : startHref ? (
          <a className="site-btn primary" href={startHref} target="_blank" rel="noopener noreferrer">
            {t('how.cta.start')}
          </a>
        ) : (
          <Link className="site-btn primary" to={loginHref}>
            {t('how.cta.start')}
          </Link>
        )}
        {backToInvite ? null : (
          <Link className="site-btn secondary" to={loginHref}>
            {t('how.cta.web')}
          </Link>
        )}
      </Reveal>
    </SitePage>
  );
}
