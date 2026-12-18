import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { isTelegramWebApp } from '@so/tg-adapter';
import { linkLanguage } from '@so/i18n/languages';
import { QRCodeCanvas } from 'qrcode.react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../lib/trpc';
import { getLastLoginMethod, useAuth, type LoginMethod } from '../hooks/useAuth';
import { Avatar, Button, Pill } from '../components/ui2';
import { NetFigure } from '../components/figures';
import { PathFigure } from '../components/ui2/PathFigure';
import { BrandLine, LanguageCorner, OnboardingFrame, StepText } from '../components/onboarding/OnboardingFrame';
import { SignInFlow } from '../components/onboarding/SignInFlow';
import {
  homePath,
  introPath,
  isFirstRunPending,
  readPendingInvite as readPending,
  setPendingInvite as setPending,
  signedUpFromInvite,
} from '../components/onboarding/flow';
import { useNetLabels } from '../components/onboarding/figureLabels';
import {
  CheckGlyph,
  ClockGlyph,
  Note,
  OfflineGlyph,
  ShareGlyph,
  Spinner,
  StateTile,
  TextButton,
} from '../components/onboarding/states';
import { buildWebInviteUrl } from '../lib/inviteUrl';
import { refreshNetwork } from '../lib/refreshNetwork';
import { inviteSrcParam, safeAddressee, type InviteSrcParam } from '@so/shared';
import { clearInviteSrc, firstOpenOf, readInviteSrc, rememberInviteSrc } from '../lib/inviteSrc';
import { SITE_ORIGIN, storeLinks, useDevice } from '../lib/device';
import { QR_LOGO_LEVEL, qrLogo } from '../lib/qrLogo';
import { IconApple, IconPlay } from '../components/site/icons';
import i18n, { freshLinkLanguage, readSavedLanguage, saveLanguage } from '../lib/i18n';

/** Thin-space thousands, as everywhere in the app ("1 240"). */
const num = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** Errors that mean the link itself is dead. */
type TrpcLikeError = { message?: string; data?: { code?: string } | null } | null | undefined;
/** Why a link is dead: each case has its own screen (SO-24 п.5). */
type DeadReason = 'deleted' | 'used' | 'notFound' | 'retired' | 'expired';
/** The person's own one-time link again, after their request through it expired unanswered */
const REQUEST_EXPIRED = 'INVITE_REQUEST_EXPIRED';
function deadReason(err: TrpcLikeError, usedByOther = false, requestExpired = false): DeadReason {
  if (requestExpired || err?.message === REQUEST_EXPIRED) return 'expired';
  if (usedByOther || err?.message === 'Invite already used') return 'used';
  if (err?.message === 'INVITER_DELETED') return 'deleted';
  // An old reusable link after LEGACY_SLUG_INVITES was switched off
  if (err?.message === 'INVITE_RETIRED') return 'retired';
  return 'notFound';
}

export { safeAddressee };

/** The web app on a phone or computer (not the installed app or the Telegram Mini App): installing is offered. */
function offersInstall(): boolean {
  try {
    return !Capacitor.isNativePlatform() && !isTelegramWebApp();
  } catch {
    return false;
  }
}
function inTelegram(): boolean {
  try {
    return isTelegramWebApp();
  } catch {
    return false;
  }
}
/** Not found, inviter deleted, expired (all NOT_FOUND on the API) or already used by someone else. */
function isDeadError(err: TrpcLikeError): boolean {
  if (!err) return false;
  return err.data?.code === 'NOT_FOUND' || err.message === 'Invite already used' || err.message === REQUEST_EXPIRED;
}

/**
 * Invite (screens.md §12, onboarding.html №1, 9). A guest sees who calls them and signs in right here;
 * a signed-in person opening someone's link gets the same screen with "We know each other".
 * After sign-in through the invite the request is sent automatically and a new person goes on to the intro.
 */
export function InvitePage() {
  const { token = '' } = useParams<{ token: string }>();
  const [search] = useSearchParams();
  // The i18next instance itself, not useTranslation's wrapper: the wrapper is a new object after every
  // language change, which would rerun the effects below and loop between the two languages.
  useTranslation();
  const [languageReadyFor, setLanguageReadyFor] = useState<string | null>(null);
  // A `?lang=` this session has already applied (Back to an old entry) gives way to the saved choice
  const linkedLanguage = freshLinkLanguage(search.get('lang'));
  const addressee = safeAddressee(search.get('to'));
  // Which way the link travelled (funnel only): `?src=` of the shared address, or the bot's Mini App
  const srcParam = inviteSrcParam(search.get('src'));
  const src: InviteSrcParam | undefined = srcParam ?? readInviteSrc() ?? (inTelegram() ? 'tg' : undefined);
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  const logout = useAuth((s) => s.logout);
  const isRealUser = isAuthenticated;
  // A newcomer decided by the sign-in path (flow.ts), read once before effects can clear anything
  const userId = useAuth((s) => s.userId);
  const firstRun = isFirstRunPending(userId);

  // Signing in from this invite is the "yes", so it is accepted without asking again.
  const [cameThroughInvite, setCameThroughInvite] = useState(() => !!token && readPending() === token);

  // Signed in right on this page without a reload (native Google/Apple return to the same route, so the page
  // is not mounted again): that sign-in came through the invite too, and a new account goes on to the intro.
  const [guestHere, setGuestHere] = useState(!isAuthenticated);
  if (!isAuthenticated && !guestHere) setGuestHere(true);
  if (isAuthenticated && guestHere) {
    setGuestHere(false);
    if (token) setCameThroughInvite(true);
  }

  const invite = trpc.invite.getByToken.useQuery({ token }, { enabled: !!token });
  const inviterLanguage = linkLanguage(invite.data?.inviter.language);
  const inviteLoaded = !!invite.data;
  // The language borrowed from the inviter for this visit, and the visitor's own language to give back.
  const borrowedLanguage = useRef<{ own: string; borrowed: string } | null>(null);
  const tokenNow = useRef(token);
  tokenNow.current = token;
  // Use the inviter's language as this visit's default without saving it as the visitor's choice.
  useEffect(() => {
    if (!inviteLoaded || languageReadyFor === token) return;
    let active = true;
    const chosen = linkedLanguage ?? readSavedLanguage();
    const language = chosen ?? inviterLanguage;
    const own = i18n.language;
    // Decided before the switch: a locale already loaded (English always is) changes the language at once
    if (!chosen && language && language !== own) {
      borrowedLanguage.current = { own: borrowedLanguage.current?.own ?? own, borrowed: language };
    }
    const switching = language && language !== own ? i18n.changeLanguage(language) : Promise.resolve();
    void switching.then(() => {
      if (active) setLanguageReadyFor(token);
    });
    return () => { active = false; };
  }, [inviteLoaded, inviterLanguage, languageReadyFor, linkedLanguage, token]);

  // Leaving the page gives the visitor's language back, unless they chose one here (the picker or `?lang=`
  // saves it) or have just signed up from this invite: a newcomer goes on in the language they signed up in, and
  // it is saved like a pick, so the next start shows the language the account got. Saved only when the account
  // has that language (a sign-up made elsewhere on the site may have taken another one). Any account that existed
  // before gets its own language back, a stale first-run flag or not (flow.ts, signedUpFromInvite).
  // Read from the stores at cleanup: sign-in can log in and leave in one step. A layout-effect cleanup runs
  // before the next screen paints, so it never shows once in the inviter's language.
  useLayoutEffect(() => () => {
    const borrowed = borrowedLanguage.current;
    borrowedLanguage.current = null;
    if (!borrowed || readSavedLanguage()) return;
    const auth = useAuth.getState();
    const signedUp = auth.isAuthenticated && signedUpFromInvite(auth.userId, tokenNow.current);
    const accountAgrees = account.current?.id === auth.userId && account.current?.language === borrowed.borrowed;
    if (signedUp && accountAgrees) {
      saveLanguage(borrowed.borrowed);
      return;
    }
    // The last change wins in i18next, so this also cancels a switch still loading its locale
    void i18n.changeLanguage(borrowed.own);
  }, []);

  const me = trpc.user.me.useQuery(undefined, { enabled: isRealUser, retry: 1 });
  // The account's own language, for the cleanup below: the device keeps the invite's language only if it agrees
  const account = useRef<{ id: string; language: string | null } | null>(null);
  account.current = me.data ? { id: me.data.id, language: me.data.language } : null;
  // Save the newcomer's language as soon as the new account confirms it, not only on leaving: the install step
  // opens the store in another tab, and a visitor may never leave this page in the same tab.
  const meId = me.data?.id;
  const meLanguage = me.data?.language;
  useEffect(() => {
    const borrowed = borrowedLanguage.current;
    if (!borrowed || !meId || meLanguage !== borrowed.borrowed || readSavedLanguage()) return;
    if (signedUpFromInvite(meId, token)) saveLanguage(borrowed.borrowed);
  }, [meId, meLanguage, token]);
  const sessionDead = isRealUser && me.error?.data?.code === 'UNAUTHORIZED';

  // A stale session: drop it and show the guest screen
  useEffect(() => {
    if (sessionDead) logout();
  }, [sessionDead, logout]);

  // Keep the invite through every sign-in path (OAuth round-trips, Telegram, reloads)
  useEffect(() => {
    if (!isRealUser && token && invite.data) setPending(token);
  }, [isRealUser, token, invite.data]);

  // The source survives sign-in the same way; a guest opening a live invite is counted once per session
  const opened = trpc.invite.opened.useMutation({ meta: { notifyOnError: false } });
  const countOpen = opened.mutate;
  useEffect(() => {
    if (isRealUser || !token || !inviteLoaded || !firstOpenOf(token)) return;
    // A fresh visit decides the source: one kept from an older link must not label this one
    if (srcParam) rememberInviteSrc(srcParam);
    else clearInviteSrc();
    countOpen({ src: srcParam ?? (inTelegram() ? 'tg' : undefined) });
  }, [isRealUser, token, inviteLoaded, srcParam, countOpen]);

  // A one-time link someone else used. A guest sees it too (the server says 'someone-else' to anyone but the
  // person who used it), so nobody signs up through a spent link; the person who used it can still sign in.
  const usedByOther = !!invite.data?.usedById && (isRealUser
    ? !!me.data && invite.data.usedById !== me.data.id
    : invite.data.usedById === 'someone-else');
  // I used this link and my request expired unanswered: dead for me too ("ask for a new one")
  const requestExpired = isRealUser && !!invite.data && 'requestExpired' in invite.data && invite.data.requestExpired === true;
  const dead = !token || isDeadError(invite.error) || usedByOther || requestExpired;
  // A network/server hiccup is not a dead link: offer a retry and keep the pending token
  const transient = !!invite.error && !dead;

  // A dead invite must not send the home redirect back here
  useEffect(() => {
    if (dead && readPending() === token) setPending(null);
  }, [dead, token]);

  if (dead) return <DeadLink signedIn={isRealUser && !sessionDead} reason={deadReason(invite.error, usedByOther, requestExpired)} />;
  if (transient) return <RetryScreen onRetry={() => void invite.refetch()} busy={invite.isFetching} />;
  if (invite.isLoading || (inviteLoaded && languageReadyFor !== token) || (isRealUser && me.isLoading)) return <Loading />;
  if (!invite.data) return <DeadLink signedIn={isRealUser} reason="notFound" />;

  const inviter = invite.data.inviter;
  const { networkCount, inPersonUntil } = invite.data;
  const heroProps = { name: inviter.name, networkCount, inPersonUntil, token, addressee };

  if (!isRealUser || sessionDead || !me.data) {
    return <SignInFlow top={<BrandLine />} centre redirect={`/invite/${token}`} hero={<InviteHero {...heroProps} />} />;
  }

  return (
    <AcceptView
      token={token}
      inviterId={inviter.id}
      inviterName={inviter.name}
      inviterPhotoUrl={inviter.photoUrl}
      meId={me.data.id}
      firstRun={firstRun || !me.data.onboardingCompleted}
      cameThroughInvite={cameThroughInvite}
      ownState={invite.data.ownState ?? null}
      src={src}
      hero={(showInstruction, pending) => (
        <InviteHero {...heroProps} signedIn showInstruction={showInstruction} pending={pending} />
      )}
    />
  );
}

function InviteHero({
  name,
  networkCount,
  inPersonUntil,
  token,
  addressee = null,
  signedIn = false,
  showInstruction = true,
  pending = true,
}: {
  name: string;
  networkCount: number;
  inPersonUntil: string | Date | null;
  /** For the way back from "How it works" */
  token: string;
  /** The invited person's name from `?to=`, put before the sentence. */
  addressee?: string | null;
  /** Signed-in variant: no "sign in" in the sentence. */
  signedIn?: boolean;
  showInstruction?: boolean;
  /** The acquaintance is not confirmed yet: the line is an invitation, not a handshake. */
  pending?: boolean;
}) {
  const { t } = useTranslation();
  const expiresAt = inPersonUntil ? new Date(inPersonUntil).getTime() : 0;
  const [expiredAt, setExpiredAt] = useState(0);
  const liveQr = expiresAt > Date.now() && expiredAt !== expiresAt;
  useEffect(() => {
    if (!liveQr) return;
    const timer = window.setTimeout(() => setExpiredAt(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt, liveQr]);
  // A meeting QR no longer connects at once: the same request the owner confirms, as with a link
  const message = signedIn ? 'invite.sayKnown' : 'invite.say';
  const isolatedName = `\u2068${firstName(name)}\u2069`;
  return (
    <>
      <div className="relative mt-6 w-full overflow-hidden rounded-xl bg-scene px-4 pb-4 pt-8">
        {networkCount > 0 && (
          <svg aria-hidden viewBox="0 0 110 100" className="pointer-events-none absolute -top-3 start-[calc(25%_-_47px)] h-[100px] w-[110px]" fill="none">
            <circle cx="55" cy="49" r="19" className="stroke-node-2/60" />
            {networkCount > 5 && <circle cx="55" cy="49" r="33" className="stroke-node-2/40" />}
            {networkCount > 20 && <circle cx="55" cy="49" r="48" className="stroke-node-2/25" />}
          </svg>
        )}
        <PathFigure
          names={[name, t('common.you')]}
          scene
          pending={pending}
          lineLabel={pending ? t('invite.invitation') : undefined}
        />
        {networkCount > 0 && (
          <p className="relative mt-2 text-label font-semibold tabular-nums text-node-2">
            {t('invite.network', { count: networkCount, n: num(networkCount), name: firstName(name) })}
          </p>
        )}
      </div>
      <h1 className="mt-4 max-w-full break-words text-h2 font-bold [text-wrap:balance]">
        {addressee ? <><bdi>{addressee}</bdi>{', '}</> : null}
        {t('invite.calls', { name: `\u2068${name}\u2069` })}
      </h1>
      {showInstruction && (signedIn || liveQr) ? (
        <p className="mt-2.5 max-w-[36ch] text-body-s text-ink-muted">
          {t(message, { name: isolatedName, action: t('invite.known') })}
        </p>
      ) : null}
      {/* A guest through a link skips the landing: one tap to the explanation, and a way back to this invite */}
      <Link
        to={`/how?invite=${encodeURIComponent(token)}`}
        className="so-focus mt-1 inline-flex min-h-11 items-center gap-1 text-body-s font-bold text-care"
      >
        {t('invite.howItWorks')}
        <span aria-hidden className="inline-block rtl:-scale-x-100">→</span>
      </Link>
    </>
  );
}

/** Signed in: "We know each other" (or the automatic accept right after signing in through this link). */
function AcceptView({
  token,
  inviterId,
  inviterName,
  inviterPhotoUrl,
  meId,
  firstRun,
  cameThroughInvite,
  ownState,
  src,
  hero,
}: {
  token: string;
  inviterId: string;
  inviterName: string;
  inviterPhotoUrl?: string | null;
  meId: string;
  /** A new account: auto-accept, then the intro (never the result screen). */
  firstRun: boolean;
  cameThroughInvite: boolean;
  /** I used this link before: my request still waits, or the inviter already confirmed it */
  ownState: 'waiting' | 'connected' | null;
  /** Which way the link travelled, sent with the request (funnel only) */
  src?: InviteSrcParam;
  hero: (showInstruction: boolean, pending: boolean) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const logout = useAuth((s) => s.logout);
  const autoTried = useRef(false);
  // A newcomer on the web: after the request is saved, offer the app before the intro (SO-24 п.3)
  const [installStep, setInstallStep] = useState(false);

  const utils = trpc.useUtils();
  const accept = trpc.invite.accept.useMutation({
    meta: { notifyOnError: false },
    onSuccess: (data) => {
      setPending(null);
      clearInviteSrc();
      // Coming back to this link later shows where the request stands, not the confirm button again
      void utils.invite.getByToken.invalidate({ token });
      const r = data as { alreadyConnected?: boolean; pending?: boolean } | undefined;
      // A handshake made at once (an in-person code, an earlier request): the network figure and lists change now
      if (!r?.pending) void refreshNetwork(utils);
      if (!firstRun) return;
      if (r?.pending && !r.alreadyConnected && offersInstall()) setInstallStep(true);
      else navigate(introPath(), { replace: true });
    },
    onError: (err) => {
      if (err.data?.code === 'UNAUTHORIZED') {
        setPending(token);
        logout();
        return;
      }
      // Any other failure is final for this link: drop it so home does not reopen the invite
      setPending(null);
    },
  });

  const userId = useAuth((s) => s.userId);
  const own = inviterId === meId;

  useEffect(() => {
    if (own || autoTried.current) return;
    if (cameThroughInvite || firstRun) {
      autoTried.current = true;
      accept.mutate({ token, viaLink: true, src });
    }
  }, [own, cameThroughInvite, firstRun, accept, token, src]);

  // While the request waits, poll so the screen turns into "You know each other" when the inviter confirms
  // Reopening a link I already used shows where my request stands, without asking to confirm again
  const replay = !firstRun && accept.isIdle ? ownState : null;
  const result = (accept.data as { alreadyConnected?: boolean; pending?: boolean } | undefined)
    ?? (replay ? { pending: replay === 'waiting', alreadyConnected: replay === 'connected' } : undefined);
  const done = accept.isSuccess || !!replay;
  const waiting = done && !!result?.pending;
  const intro = trpc.pending.introStatus.useQuery(undefined, { enabled: waiting && !firstRun, refetchInterval: 5000 });
  const confirmedNow = waiting && intro.data?.state === 'connected' && intro.data.person?.id === inviterId;
  const connected = done && (!!result?.alreadyConnected || confirmedNow || !result?.pending);
  // The inviter confirmed while this screen waited: the handshake exists now
  useEffect(() => {
    if (confirmedNow) void refreshNetwork(utils);
  }, [confirmedNow, utils]);

  if (own) {
    return (
      <OnboardingFrame
        top={<BrandLine />}
        corner={<LanguageCorner />}
        centre
        foot={
          <>
            <Button className="w-full" icon={<ShareGlyph />} onClick={() => navigate('/add')}>
              {t('invite.shareOwn')}
            </Button>
            <TextButton onClick={() => navigate('/', { replace: true })}>{t('invite.toCircle')}</TextButton>
          </>
        }
      >
        <Avatar name={inviterName} src={inviterPhotoUrl} size={88} className="mt-10" />
        <StepText centre title={t('invite.ownTitle')}>{t('invite.ownText')}</StepText>
        {/* Only a one-time link is shown: an old reusable address (slug, id) is no longer handed out */}
        {/^[a-f0-9]{32}$/.test(token) ? (
          <div className="mt-4 flex justify-center">
            <Pill className="max-w-full truncate">{buildWebInviteUrl(token).replace(/^https?:\/\//, '')}</Pill>
          </div>
        ) : null}
      </OnboardingFrame>
    );
  }

  if (installStep) {
    return <InstallStep inviterName={inviterName} token={token} onLater={() => navigate(introPath(), { replace: true })} />;
  }

  if (isDeadError(accept.error)) {
    return <DeadLink signedIn reason={deadReason(accept.error)} />;
  }

  const errorText = accept.error
    ? accept.error.message === 'CONNECTION_LIMIT_SELF'
      ? t('add.limitSelf')
      : accept.error.message === 'CONNECTION_LIMIT_OTHER'
        ? t('add.limitOther')
        : accept.error.message === 'Request declined'
          ? t('person.requestDeclinedFinal')
          : accept.error.message === 'REQUEST_COOLDOWN'
            ? t('person.requestCooldownSoon')
            : accept.error.message === 'REQUEST_EXPIRED_COOLDOWN'
              ? t('person.requestExpiredCooldownSoon')
              : t('invite.failed')
    : '';

  const name = firstName(inviterName);
  let foot: React.ReactNode;
  if (done && !firstRun) {
    foot = (
      <>
        {connected ? (
          <Note tone="care" icon={<CheckGlyph />} role="status">
            <b>{t('invite.connected', { name: inviterName })}</b>
          </Note>
        ) : (
          // Waiting is warm; it turns care when the inviter confirms (polled every 5 s)
          <Note tone="warm" icon={<ClockGlyph />} role="status">
            <b>{t('invite.consentSent')}</b> {t('invite.consentSentText', { name })}
          </Note>
        )}
        <Button className="mt-4 w-full" onClick={() => navigate('/', { replace: true })}>
          {t('invite.toCircle')}
        </Button>
      </>
    );
  } else {
    foot = (
      <>
        {errorText ? (
          <p role="alert" className="mb-3 text-center text-caption font-semibold text-sos">
            {errorText}
          </p>
        ) : null}
        <Button
          className="w-full"
          loading={accept.isPending || (accept.isSuccess && firstRun)}
          onClick={() => {
            accept.reset();
            accept.mutate({ token, viaLink: true, src });
          }}
        >
          {accept.error ? t('common.retry') : t('invite.known')}
        </Button>
        <button
          type="button"
          onClick={() => {
            setPending(null);
            navigate(homePath(userId), { replace: true });
          }}
          className="so-focus mt-2 block min-h-11 w-full text-center text-body-s font-bold text-ink-muted"
        >
          {t('invite.notNow')}
        </button>
      </>
    );
  }

  return (
    <OnboardingFrame top={<BrandLine />} corner={<LanguageCorner />} centre foot={foot}>
      {hero(!done, !connected)}
    </OnboardingFrame>
  );
}

const METHOD_NAME: Record<LoginMethod, string> = { google: 'Google', apple: 'Apple', telegram: 'Telegram', email: 'e-mail' };

/**
 * The request is saved: tell the newcomer it went out, then offer the app with the same sign-in (SO-24 п.3).
 * A phone gets its own store; a computer gets a QR for the phone. "Later" keeps going in the browser.
 * No countdown and no automatic redirect, so coming back from the store never loops.
 */
function InstallStep({ inviterName, token, onLater }: { inviterName: string; token: string; onLater: () => void }) {
  const { t } = useTranslation();
  const device = useDevice();
  const method = getLastLoginMethod();
  const links = storeLinks(token);
  const name = firstName(inviterName);
  const qrValue = `${SITE_ORIGIN}/get?invite=${encodeURIComponent(token)}`;
  const storeCls =
    'so-focus flex h-primary w-full items-center justify-center gap-2.5 rounded-lg bg-ink px-4 text-body-l font-bold text-canvas';

  const store =
    device === 'android' ? (
      <a href={links.play} target="_blank" rel="noopener noreferrer" className={storeCls}>
        <IconPlay />
        {t('landing.start.play')}
      </a>
    ) : device === 'ios' ? (
      <a href={links.appstore} target="_blank" rel="noopener noreferrer" className={storeCls}>
        <IconApple />
        {t('landing.start.appstore')}
      </a>
    ) : null;

  return (
    <OnboardingFrame
      top={<BrandLine />}
      corner={<LanguageCorner />}
      centre
      foot={
        <>
          {store}
          {store ? (
            <TextButton onClick={onLater}>{t('invite.install.later')}</TextButton>
          ) : (
            <Button className="w-full" onClick={onLater}>
              {t('invite.install.continueWeb')}
            </Button>
          )}
        </>
      }
    >
      <div className="mt-10 flex justify-center">
        <StateTile tone="care">
          <CheckGlyph />
        </StateTile>
      </div>
      <StepText centre title={t('invite.install.title')}>
        {t('invite.install.text', { name })}
      </StepText>
      <ol className="mx-auto mt-4 w-full max-w-[34ch] space-y-2 text-start text-body-s">
        {method ? (
          <li className="flex items-start gap-2">
            <span aria-hidden className="font-bold text-care">✓</span>
            <span>{t('invite.install.stepSignedIn', { method: METHOD_NAME[method] })}</span>
          </li>
        ) : null}
        <li className="flex items-start gap-2">
          <span aria-hidden className="font-bold text-care">✓</span>
          <span>{t('invite.install.stepSaved')}</span>
        </li>
        <li className="flex items-start gap-2">
          <span aria-hidden className="font-bold text-ink-muted">→</span>
          <span>
            {method ? t('invite.install.stepSame', { method: METHOD_NAME[method] }) : t('invite.install.stepSameAny')}
          </span>
        </li>
      </ol>
      {device === 'desktop' ? (
        <div className="mx-auto mt-5 flex w-full max-w-[34ch] items-center gap-3 text-start">
          <QRCodeCanvas
            value={qrValue}
            size={112}
            marginSize={2}
            level={QR_LOGO_LEVEL}
            imageSettings={qrLogo(112)}
            role="img"
            aria-label={t('landing.start.qrAria')}
            className="shrink-0"
          />
          <span className="text-body-s text-ink-muted">{t('invite.install.qrText')}</span>
        </div>
      ) : null}
    </OnboardingFrame>
  );
}

/** A dead link, with its own reason: the inviter deleted the account, someone else used it, or it does not exist. */
function DeadLink({ signedIn, reason }: { signedIn: boolean; reason: DeadReason }) {
  const userId = useAuth((s) => s.userId);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const labels = useNetLabels();
  return (
    <OnboardingFrame
      top={<BrandLine />}
      foot={
        <>
          <Button className="w-full" onClick={() => navigate(signedIn ? homePath(userId) : '/', { replace: true })}>
            {t('invite.openApp')}
          </Button>
          {signedIn ? null : (
            <Button variant="ghost" className="mt-2.5 w-full" onClick={() => navigate('/login')}>
              {t('invite.signIn')}
            </Button>
          )}
        </>
      }
    >
      <div className="mt-4 flex h-[240px] items-center justify-center">
        <NetFigure step={0} labels={labels} className="h-full w-auto" />
      </div>
      <StepText title={t(`invite.dead.${reason}Title`)}>{t(`invite.dead.${reason}Text`)}</StepText>
    </OnboardingFrame>
  );
}

/** getByToken failed for a transient reason: keep the invite and let the person try again. */
function RetryScreen({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  const { t } = useTranslation();
  return (
    <OnboardingFrame
      top={<BrandLine />}
      foot={
        <Button className="w-full" loading={busy} onClick={onRetry}>
          {t('common.retry')}
        </Button>
      }
    >
      {/* An icon, not the circle picture, so it is not mistaken for a dead link */}
      <StateTile slot>
        <OfflineGlyph />
      </StateTile>
      <StepText title={t('invite.loadFailedTitle')}>{t('invite.loadFailedText')}</StepText>
    </OnboardingFrame>
  );
}

function Loading() {
  return (
    <main className="grid min-h-[100dvh] place-items-center bg-canvas">
      <Spinner label="…" />
    </main>
  );
}
