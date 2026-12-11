import { TELEGRAM_BOT_URL } from '../../lib/deployment';
import { useState } from 'react';
import { isTelegramWebApp } from '@so/tg-adapter';
import { useIsDark } from '../../hooks/useIsDark';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { languageNames } from '@so/i18n/languages';
import { useTheme } from '../../hooks/useTheme';
import { BrandMark } from '../ui2/BrandMark';
import { LanguageSheet, useCurrentLanguage } from '../profile/LanguageSheet';
import { IconGlobe } from './icons';
import { IconMoon, IconSun } from '../ui2/icons';

export const GITHUB_URL = 'https://github.com/element1965/Social-organizer';
/** Guests have no in-app Help: the support bot answers questions. */
export const HELP_URL = TELEGRAM_BOT_URL;

export type SiteSection = 'how' | 'help' | 'legal' | undefined;

export function SiteBrand({ small }: { small?: boolean } = {}) {
  const { t } = useTranslation();
  return (
    <Link to="/" className="site-brand">
      <BrandMark size={small ? 24 : 30} />
      <span className="site-brand-name">{t('landing.site.brand')}</span>
    </Link>
  );
}

/** Moon / sun button. Same `theme` key as the app's Auto / Light / Dark setting. */
export function ThemeButton() {
  const { t } = useTranslation();
  const setMode = useTheme((s) => s.setMode);
  const dark = useIsDark();
  if (isTelegramWebApp()) return null;
  const label = dark ? t('landing.site.themeLight') : t('landing.site.themeDark');
  return (
    <button type="button" className="site-ibtn" data-theme-toggle aria-label={label} title={label} onClick={() => setMode(dark ? 'light' : 'dark')}>
      {dark ? <IconSun /> : <IconMoon />}
    </button>
  );
}

/** Language chip ("🌐 EN") that opens the shared language sheet. */
export function LanguageSelect() {
  const { t } = useTranslation();
  const current = useCurrentLanguage();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="site-lang" aria-haspopup="dialog" aria-label={`${t('landing.site.language')}: ${languageNames[current]}`} onClick={() => setOpen(true)}>
        <IconGlobe />
        <span className="code">{current}</span>
      </button>
      <LanguageSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Sign-in link; keeps the `redirect` the guest came with. */
export function useLoginHref(): string {
  const [params] = useSearchParams();
  const redirect = params.get('redirect');
  return redirect ? `/login?redirect=${encodeURIComponent(redirect)}` : '/login';
}

/** Public site header. The read pages keep the language picker on phones. */
export function SiteHeader({ active, onLogin }: { active?: SiteSection; onLogin?: () => void }) {
  const { t } = useTranslation();
  const loginHref = useLoginHref();
  return (
    <header className="site-top">
      <SiteBrand />
      <nav aria-label={t('landing.site.nav')}>
        <Link to="/how" aria-current={active === 'how' ? 'page' : undefined}>
          {t('landing.site.how')}
        </Link>
        <a href={HELP_URL} target="_blank" rel="noopener noreferrer">
          {t('landing.site.help')}
        </a>
        <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
          {t('landing.site.github')}
        </a>
      </nav>
      <div className="right">
        <LanguageSelect />
        <ThemeButton />
        <Link to={loginHref} className="site-btn primary md" onClick={onLogin}>
          {t('landing.site.login')}
        </Link>
      </div>
    </header>
  );
}
