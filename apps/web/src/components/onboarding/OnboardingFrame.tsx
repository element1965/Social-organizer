/*
 * One frame for every full-screen step outside the app shell: sign-in, an invite, a public Need, waits, a dead
 * link, "not found". It stands on the landing's ground, so arriving from the landing is one continuous place.
 * On a phone (also the native app and Telegram) the network fills whatever height the words and buttons leave,
 * and the buttons stay at the bottom; from 768 px the step is a column beside the network, under the site header.
 * The network is a still picture here, never WebGL: this is the first screen of someone on a cheap phone.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import { cn } from '../../lib/utils';
import { NetworkPicture } from '../site/NetworkPicture';
import { LanguageSelect, SiteBrand, ThemeButton } from '../site/SiteHeader';
import '../site/site.css';
import { useShellMode } from '../ui2';
import { BrandMark } from '../ui2/BrandMark';
import { IconBack } from '../ui2/icons';
import { Spinner } from './states';

/** True when the step is drawn beside the network under the site header rather than full screen. */
export function usePanelLayout(): boolean {
  return useShellMode() !== 'tabs';
}

export function OnboardingFrame({
  top,
  language = false,
  picture = true,
  aside,
  children,
  foot,
  className,
}: {
  /** The top row: brand line or a back link. */
  top?: ReactNode;
  /** The language picker in the top row of a phone (the site header has it on a wide screen). */
  language?: boolean;
  /** Off on a phone for steps with a field: the keyboard takes the place. A wide screen always has the picture. */
  picture?: boolean;
  /** More to read: beside the step in place of the picture, under the buttons on a phone. */
  aside?: ReactNode;
  children: ReactNode;
  /** Bottom block: buttons. Pinned to the bottom on a phone. */
  foot?: ReactNode;
  className?: string;
}) {
  const wide = usePanelLayout();
  const signedIn = useAuth((s) => s.isAuthenticated);

  if (wide) {
    return (
      <div className="site guest guest-wide">
        <div className="site-wrap flex flex-1 flex-col">
          {aside ? null : <NetworkPicture />}
          <header className="site-top">
            {signedIn ? <BrandLine always /> : <SiteBrand />}
            <div className="right">
              <LanguageSelect />
              <ThemeButton />
            </div>
          </header>
          <main className={cn(aside && 'with-aside')}>
            <div className={cn('guest-step', className)}>
              <div className="mb-3 empty:hidden">{top}</div>
              {children}
              {foot ? <div className="pt-8">{foot}</div> : null}
            </div>
            {aside}
          </main>
        </div>
      </div>
    );
  }
  return (
    <main className={cn('site guest guest-phone', className)}>
      {top || language ? (
        <div className="guest-bar">
          {top}
          {language ? <LanguageSelect /> : null}
        </div>
      ) : null}
      {picture && !aside ? <NetworkPicture small /> : null}
      <div>{children}</div>
      {foot ? <div className={cn('w-full pt-7', !aside && !picture && 'mt-auto')}>{foot}</div> : null}
      {aside}
    </main>
  );
}

/** The same ground while the first answer is on its way. */
export function GuestWait() {
  const { t } = useTranslation();
  return (
    <main className="site guest items-center justify-center" aria-busy>
      <Spinner label={t('common.loading')} />
    </main>
  );
}

/** Brand line: the mark and the name. The site header carries it on a wide screen. */
export function BrandLine({ always = false }: { always?: boolean }) {
  const { t } = useTranslation();
  const wide = usePanelLayout();
  if (wide && !always) return null;
  return (
    <span className="site-brand min-w-0">
      <BrandMark size={always ? 30 : 28} />
      <span className="site-brand-name truncate">{t('common.appName')}</span>
    </span>
  );
}

/** "‹ Back" in the top row of pushed steps (e-mail, code, password). */
export function BackLink({ label, onClick, to }: { label: string; onClick?: () => void; to?: string }) {
  const cls = 'so-focus -ms-1.5 inline-flex min-h-11 items-center gap-0.5 text-body-l font-bold tracking-tight text-care';
  const icon = <IconBack className="h-[22px] w-[22px]" />;
  if (to) {
    return (
      <Link to={to} className={cls}>
        {icon}
        {label}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={cls}>
      {icon}
      {label}
    </button>
  );
}

/** Title and one sentence. The size and weight of the title come from `.guest h1` (site.css). */
export function StepText({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <>
      <h1>{title}</h1>
      {children ? <p className="guest-text">{children}</p> : null}
    </>
  );
}
