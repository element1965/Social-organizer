import { SOS_PREVIEW_ID } from '@so/shared';
import { TELEGRAM_MINI_APP_BOT } from '../lib/deployment';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { isTelegramWebApp } from '@so/tg-adapter';
import { MIN_OBLIGATION_AMOUNT } from '@so/shared';
import { asDate, firstName, formatDay, relativePast } from '../components/collection/text';
import { isDefinitiveLoadError, NeedLoadError } from '../components/errors/ErrorState';
import { BackLink, BrandLine, GuestWait, OnboardingFrame, StepText } from '../components/onboarding/OnboardingFrame';
import { SignInFlow } from '../components/onboarding/SignInFlow';
import { Avatar } from '../components/ui2/Avatar';
import { Button } from '../components/ui2/Button';
import { formatMoney } from '../components/ui2/format';
import { useAuth } from '../hooks/useAuth';
import { firstOpenOf } from '../lib/inviteSrc';
import { sosCollectionPath } from '../components/onboarding/flow';
import { trpc } from '../lib/trpc';
import { cn } from '../lib/utils';

// /sos/preview: a sample Need for working on this page, in development builds only. In production the
// address is an ordinary (unknown) id and gets the "not here" state; the sample is not even in the bundle.
const DEMO_COLLECTION = import.meta.env.DEV ? {
  id: SOS_PREVIEW_ID,
  type: 'EMERGENCY' as const,
  status: 'ACTIVE' as const,
  amount: 2000,
  currentAmount: 650,
  currency: 'USD',
  createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
  closedAt: null as string | null,
  suspended: false,
  creator: { id: 'demo', name: 'Андрей Луб', photoUrl: null as string | null },
  _count: { obligations: 7 },
} : null;


/** Old API exposes blockReason; the new one exposes suspended and never the raw reason. */
function isSuspended(collection: { status: string; suspended?: boolean; blockReason?: string | null }): boolean {
  if (typeof collection.suspended === 'boolean') return collection.suspended;
  return collection.status === 'BLOCKED' && collection.blockReason != null;
}

export function SosLandingPage() {
  const { collectionId } = useParams<{ collectionId: string }>();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const isAuthenticated = useAuth((state) => state.isAuthenticated);
  const isPreview = DEMO_COLLECTION != null && collectionId === SOS_PREVIEW_ID;
  const language = i18n.language;
  // A language switch rewrites the page. Keep the reader on this Need, at the same scroll.
  const scrollY = useRef(0);
  const languageSeen = useRef(language);
  useEffect(() => {
    const remember = () => { scrollY.current = window.scrollY; };
    remember();
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, []);
  useLayoutEffect(() => {
    if (languageSeen.current === language) return;
    languageSeen.current = language;
    window.scrollTo(0, scrollY.current);
  }, [language]);

  const fetched = trpc.collection.getPublic.useQuery(
    { id: collectionId ?? '' },
    { enabled: !!collectionId && !isPreview },
  );

  // A copy already loaded stays through a transient failure (no connection, a server hiccup), never through a
  // definitive one: a Need that is gone or closed to this person must not keep offering "Join"
  const collection = isPreview ? DEMO_COLLECTION : isDefinitiveLoadError(fetched.error) ? undefined : fetched.data;
  const loading = !isPreview && fetched.isLoading;

  // A guest who opened a real Need page is counted once per browser session (the admin funnel, source "need").
  // Background bookkeeping: a failure is not the person's concern.
  const opened = trpc.invite.opened.useMutation({ meta: { notifyOnError: false } });
  const countOpen = opened.mutate;
  const loaded = !!fetched.data;
  useEffect(() => {
    if (isPreview || isAuthenticated || !collectionId || !loaded) return;
    if (firstOpenOf(`sos:${collectionId}`)) countOpen({ kind: 'need' });
  }, [isPreview, isAuthenticated, collectionId, loaded, countOpen]);

  // A guest signs in right here, with the author's name and photo on the screen (?join=1, so system Back returns
  // to the Need). A signed-in person, or one inside the Telegram Mini App, goes on to the Need without a reload.
  const join = () => {
    if (!collectionId || isPreview) return;
    const path = sosCollectionPath(collectionId);
    if (isAuthenticated || isTelegramWebApp()) {
      navigate(path);
      return;
    }
    const next = new URLSearchParams(params);
    next.set('join', '1');
    setParams(next);
  };
  const signingIn = params.get('join') === '1' && !isAuthenticated && !isTelegramWebApp() && !isPreview;

  if (signingIn && collection && collectionId && collection.status === 'ACTIVE') {
    const hasGoal = collection.amount != null && collection.amount > 0;
    return (
      <SignInFlow
        top={<BackLink label={t('common.back')} to={`/sos/${encodeURIComponent(collectionId)}`} />}
        redirect={sosCollectionPath(collectionId)}
        hero={
          <>
            <Avatar name={collection.creator.name} src={collection.creator.photoUrl} size={64} className="mb-5" />
            <StepText title={t('sos.signInTitle')}>{t('sos.joinCircle', { name: firstName(collection.creator.name) })}</StepText>
            {hasGoal ? (
              <p className="mt-3 text-body-s font-semibold tabular-nums text-ink">
                {t('sos.reported', { amount: formatMoney(collection.currentAmount) })}
                {' · '}
                {t('sos.needed', { amount: formatMoney(collection.amount ?? 0) })}
              </p>
            ) : null}
          </>
        }
      />
    );
  }

  if (loading) return <GuestWait />;
  if (!collection) {
    // Not there, no connection or a server failure: each says so, with the action that helps
    return (
      <OnboardingFrame top={<BrandLine />} language>
        <NeedLoadError
          error={fetched.error}
          signedIn={isAuthenticated}
          onRetry={() => void fetched.refetch()}
          retrying={fetched.isFetching}
        />
      </OnboardingFrame>
    );
  }
  return (
    <PublicBody
      name={collection.creator.name}
      photoUrl={collection.creator.photoUrl}
      headline={t('sos.headline', { name: firstName(collection.creator.name) })}
      typeLabel={collection.type === 'REGULAR' ? t('collection.monthly') : t('collection.oneTime')}
      status={collection.status}
      amount={collection.amount}
      currentAmount={collection.currentAmount}
      people={collection._count.obligations}
      opened={asDate(collection.createdAt)}
      closed={asDate(collection.closedAt)}
      suspended={isSuspended(collection)}
      language={language}
      telegramUrl={!isPreview && collectionId && TELEGRAM_MINI_APP_BOT && !isTelegramWebApp()
        ? `https://t.me/${TELEGRAM_MINI_APP_BOT}?startapp=sos_${collectionId}`
        : null}
      guest={!isAuthenticated && !isTelegramWebApp()}
      onJoin={join}
    />
  );
}

type PublicBodyProps = {
  name: string;
  photoUrl: string | null;
  headline: string;
  typeLabel: string;
  status: string;
  amount: number | null;
  currentAmount: number;
  people: number;
  opened: Date | null;
  closed: Date | null;
  suspended: boolean;
  language: string;
  telegramUrl: string | null;
  /** Not signed in: the button leads to sign-in first, and the page says so. */
  guest: boolean;
  onJoin: () => void;
};

function PublicBody({
  name,
  photoUrl,
  headline,
  typeLabel,
  status,
  amount,
  currentAmount,
  people,
  opened,
  closed,
  suspended,
  language,
  telegramUrl,
  guest,
  onJoin,
}: PublicBodyProps) {
  const { t } = useTranslation();
  const closedStatus = status === 'CLOSED' || status === 'CANCELLED';
  const adminHold = status === 'BLOCKED' && suspended;
  const goalMet = status === 'BLOCKED' && !suspended;
  const joinable = status === 'ACTIVE';
  const hasGoal = amount != null && amount > 0;
  const percent = hasGoal ? Math.max(0, Math.min(100, (currentAmount / amount) * 100)) : 0;

  let when = typeLabel;
  if (closedStatus && closed) when = `${typeLabel} · ${t('collection.closedOn', { date: formatDay(closed, language) })}`;
  else if (opened) when = `${typeLabel} · ${t('collection.opened', { when: relativePast(opened, language) })}`;

  let footer = '';
  if (closedStatus) footer = t('sos.closedLine');
  else if (adminHold) footer = t('sos.suspendedLine');
  else if (goalMet) footer = t('sos.fullLine');

  return (
    <OnboardingFrame
      top={<BrandLine />}
      language
      aside={joinable ? (
        // What taking part means: an amount named here, the chat, money only between people. On a phone it starts
        // right under the button, so the button is on the first screen and the terms are read before signing in
        <section className="guest-aside" aria-labelledby="sos-next">
          <h2 id="sos-next">{t('sos.nextTitle')}</h2>
          <ol>
            {[
              t('sos.next1', { amount: formatMoney(MIN_OBLIGATION_AMOUNT) }),
              t('sos.next2'),
              t('sos.next3'),
            ].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </section>
      ) : null}
      foot={
        <>
          {joinable ? (
            <>
              <Button className="w-full" aria-describedby="sos-connection" onClick={onJoin}>{t('sos.takePart')}</Button>
              {telegramUrl ? (
                <a href={telegramUrl} className="so-focus mt-1 flex min-h-11 items-center justify-center text-body-s font-bold text-care">
                  {t('sos.openTelegram')}
                </a>
              ) : null}
              {guest ? <p className="mt-2 text-center text-label font-semibold text-ink-muted">{t('sos.joinNext')}</p> : null}
            </>
          ) : (
            <p className="text-body-s font-semibold text-ink">{footer}</p>
          )}
          {/* A guest who does not know the tool yet, or came to a Need that is over, has somewhere to go */}
          <Link to="/how" className={cn('so-focus mt-1 flex min-h-11 items-center gap-1.5 text-body-s font-bold text-ink-muted', joinable && 'justify-center')}>
            {t('invite.howItWorks')}
            <span className="rtl:-scale-x-100" aria-hidden>→</span>
          </Link>
        </>
      }
    >
      <Avatar name={name} src={photoUrl} size={64} className="mb-5" />
      <h1>{headline}</h1>
      <p className="mt-2.5 text-body-s font-semibold text-ink-muted">{when}</p>

      <div className="mt-6">
        {hasGoal ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <b className="text-title font-bold tabular-nums">{t('sos.reported', { amount: formatMoney(currentAmount) })}</b>
              <span className="text-body-s font-semibold tabular-nums text-ink-muted">{t('sos.needed', { amount: formatMoney(amount) })}</span>
            </div>
            <div className="mt-2.5 h-2.5 overflow-hidden rounded-pill bg-line" aria-hidden="true">
              <i className="block h-full rounded-pill bg-care" style={{ width: `${percent}%` }} />
            </div>
          </>
        ) : (
          <p className="text-body-s font-semibold text-ink-muted">{t('collection.noGoal')}</p>
        )}
        <p className="mt-2 text-label font-semibold text-ink-muted">{t('sos.peopleLine', { count: people })}</p>
      </div>
      {joinable ? <p id="sos-connection" className="guest-text">{t('sos.joinCircle', { name: firstName(name) })}</p> : null}
    </OnboardingFrame>
  );
}
