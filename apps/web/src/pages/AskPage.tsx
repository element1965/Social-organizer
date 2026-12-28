import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LARGE_AMOUNT_WARNING, MAX_CHAT_LINK_LENGTH, MIN_COLLECTION_AMOUNT, NOTIFICATION_RATIO } from '@so/shared';
import { IconChevron } from '../components/ui2/icons';
import { amountIssue, chatLinkIssue, formatCount, parseWhole } from '../components/collection/text';
import { Button } from '../components/ui2/Button';
import { Group, Row } from '../components/ui2/Group';
import { Input } from '../components/ui2/Input';
import { Meter } from '../components/ui2/Meter';
import { Screen } from '../components/ui2/Screen';
import { Skeleton } from '../components/ui2/Skeleton';
import { Segmented } from '../components/ui2/Segmented';
import { Sheet } from '../components/ui2/Sheet';
import { useShellMode } from '../components/ui2/shell-mode';
import { formatMoney } from '../components/ui2/format';
import { Card } from '../components/ui2/Card';
import { currentAccount, trpc } from '../lib/trpc';
import { actionErrorKey, errorKind, invalidFields } from '../lib/errors';
import { useNetworkFigure } from '../hooks/useNetworkFigure';
import { useAskAccess } from '../hooks/useAskAccess';
import { isAccountChanged } from '../hooks/accountScope';
import { useOffline } from '../lib/connectivity';
import { OfflineHint } from '../components/offline/OfflineNotice';
import { PathToRequestSheet } from '../components/circle/PathToRequest';
import { formatLongDate } from '../components/profile/dates';
import { useAuth } from '../hooks/useAuth';
import { clearAskDraft, readAskDraft, writeAskDraft, type AskDraft, type AskType } from '../lib/askDraft';

const APPS = ['appTelegram', 'appWhatsApp', 'appSignal', 'appViber', 'appDiscord', 'appOther'] as const;


export function AskPage() {
  const { t } = useTranslation();
  const desktop = useShellMode() === 'sidebar';
  const userId = useAuth((s) => s.userId);

  return (
    <Screen
      width="column"
      title={desktop ? t('ask.title') : undefined}
      back={desktop ? { label: t('nav.circle'), to: '/' } : undefined}
    >
      {desktop ? null : (
        <h1 className="max-w-full break-words pt-6 text-h1 font-extrabold text-ink">{t('ask.title')}</h1>
      )}
      <AskBody key={userId} userId={userId} />
    </Screen>
  );
}

/** The person's own closed Needs: their pages stay for good. Nothing while there are none. */
function PastNeeds() {
  const { t, i18n } = useTranslation();
  const past = trpc.collection.myHistory.useQuery();
  if (!past.data?.length) return null;
  return (
    <Group title={t('profile.pastTab')} className="mt-6">
      {past.data.map((need) => (
        <Row
          key={need.id}
          title={t(need.type === 'REGULAR' ? 'ask.every28' : 'ask.once')}
          subtitle={[
            need.closedAt ? t('collection.closedOn', { date: formatLongDate(need.closedAt, i18n.language) }) : '',
            t('collection.participantsCount', { count: need.participantCount }),
          ].filter(Boolean).join(' · ')}
          value={formatMoney(need.currentAmount)}
          variant="value"
          wrap
          to={`/collection/${need.id}`}
          state={{ needOrigin: 'ask' }}
        />
      ))}
    </Group>
  );
}

function AskBody({ userId }: { userId: string | null }) {
  const { t, i18n } = useTranslation();
  const offline = useOffline();
  const navigate = useNavigate();
  const location = useLocation();
  const utils = trpc.useUtils();
  const access = useAskAccess();
  const { figure, fresh } = useNetworkFigure();
  const mine = trpc.collection.myActive.useQuery(undefined, { enabled: access.data?.allowed === true });
  const create = trpc.collection.create.useMutation({
    trpc: { context: { account: userId ?? '' } },
    meta: { notifyOnError: false },
    onSuccess: (created, submitted) => {
      if (useAuth.getState().userId !== userId) return;
      utils.collection.myActive.invalidate();
      const saved = readAskDraft(userId);
      if (saved.type === submitted.type && parseWhole(saved.amount) === submitted.amount && saved.chat.trim() === submitted.chatLink) {
        clearAskDraft(userId);
      }
      // Reuse the Circle entry when the Need tab was opened from it. Otherwise replace
      // the form with Circle before opening the Need, so Back always lands there.
      const fromCircle = (location.state as { fromCircle?: boolean } | null)?.fromCircle === true;
      if (!fromCircle) navigate('/', { replace: true });
      navigate(`/collection/${created.id}`, { replace: fromCircle, state: { created: true } });
    },
  });

  const [draft, setDraft] = useState(() => readAskDraft(userId));
  const { amount, chat } = draft;
  const [errors, setErrors] = useState<{ amount?: string; chat?: string; form?: string }>({});
  const [howOpen, setHowOpen] = useState(false);
  const [largeOpen, setLargeOpen] = useState(false);
  const amountRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);

  // Another tab switched accounts: this tab re-reads the session and the gate re-keys; never a generic error for it
  if (access.isLoading || isAccountChanged(access.error)) {
    return <Skeleton variant="form" className="mt-4" />;
  }
  if (access.isError || !access.data) {
    return (
      <Card className="mt-4">
        <p className="text-body-s font-semibold text-ink">{t('common.error')}</p>
        <Button className="mt-3 w-full" onClick={() => access.refetch()}>{t('common.retry')}</Button>
      </Card>
    );
  }
  if (!access.data.allowed) {
    return (
      <PathToRequestSheet open onClose={() => navigate('/')}>
        <AskPreview />
        <PastNeeds />
      </PathToRequestSheet>
    );
  }

  const whole = parseWhole(amount);
  const openNeeds = mine.data ?? [];
  const hasOnce = openNeeds.some((need) => need.type === 'EMERGENCY');
  const hasRecurring = openNeeds.some((need) => need.type === 'REGULAR');
  const type: AskType = hasOnce && !hasRecurring ? 'REGULAR'
    : hasRecurring && !hasOnce ? 'EMERGENCY'
    : draft.type;
  const canPrepareNeed = !!mine.data && !(hasOnce && hasRecurring);
  const changeDraft = (change: Partial<AskDraft>) => {
    const next = { ...draft, type, ...change };
    setDraft(next);
    writeAskDraft(userId, next);
  };
  // The network figure is the only source of the people and the sum shown here: the query shared with the Circle,
  // the Profile and My intention (everyone up to the 6th handshake, the people a Need can reach in waves, and their
  // declared participation). askAccess is read only for the gate. Without a figure the hint and the line wait.
  const canHelp = figure?.canHelp ?? null;
  const networkPeople = figure?.people ?? null;
  const overHelp = whole != null && canHelp != null && whole > canHelp;
  const amountHint = canHelp == null
    ? undefined
    : overHelp
      ? t('ask.amountWarn', { amount: formatMoney(canHelp) })
      : t('ask.amountHint', { amount: formatMoney(canHelp) });

  const validate = () => {
    const next: { amount?: string; chat?: string } = {};
    const issue = amountIssue(amount, MIN_COLLECTION_AMOUNT);
    if (issue === 'whole') next.amount = t('ask.whole');
    else if (issue) next.amount = t('ask.minAmount');
    const chatIssue = chatLinkIssue(chat);
    if (chatIssue === 'empty') next.chat = t('ask.chatError');
    else if (chatIssue === 'tooLong') next.chat = t('errors.linkTooLong', { max: MAX_CHAT_LINK_LENGTH });
    else if (chatIssue) next.chat = t('ask.chatInvalid');
    return next;
  };

  const send = () => {
    if (whole == null || !canPrepareNeed || create.isPending || offline || currentAccount() !== userId) return;
    changeDraft({ type });
    setErrors({});
    create.mutate(
      // No free text about the situation: people talk it over in the chat, outside the app
      { type, amount: whole, chatLink: chat.trim(), inputCurrency: 'USD' },
      {
        onError: (error) => {
          const message = error.message;
          if (message.includes('ASK_LOCKED')) setErrors({ form: t('ask.serverLocked') });
          else if (message.includes('already have an active')) {
            void mine.refetch();
            setErrors({ form: t('ask.alreadyOpen') });
          } else if (message.includes('https://') || invalidFields(error)?.includes('chatLink')) setErrors({ chat: t('ask.chatInvalid') });
          else setErrors({ form: t(actionErrorKey(errorKind(error))) });
        },
      },
    );
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canPrepareNeed) return;
    const next = validate();
    if (next.amount || next.chat) {
      setErrors(next);
      (next.amount ? amountRef : chatRef).current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (whole != null && whole > LARGE_AMOUNT_WARNING) {
      setLargeOpen(true);
      return;
    }
    send();
  };

  const waveLimit = whole != null && whole >= MIN_COLLECTION_AMOUNT ? Math.ceil(whole / NOTIFICATION_RATIO) : null;
  // Older figures still feed the separate network line.
  const phoneReach = waveLimit != null && figure && fresh && !figure.far.approx
    ? Math.min(waveLimit, figure.people)
    : waveLimit;

  return (
    <>
      <div className="mt-4 flex flex-col gap-3">
        {openNeeds.map((col) => (
          <OwnCollection key={col.id} col={col} />
        ))}
      </div>
      {!mine.data && (mine.isError ? (
        <Card className="mt-3">
          <p className="text-body-s font-semibold">{t('common.error')}</p>
          <Button className="mt-3 w-full" onClick={() => mine.refetch()}>{t('common.retry')}</Button>
        </Card>
      ) : (
        <Skeleton variant="form" className="mt-3" />
      ))}
      {mine.data && !canPrepareNeed && <p className="mt-3 text-body-s font-semibold text-ink-muted">{t('ask.bothTypesOpen')}</p>}
      {canPrepareNeed && <form onSubmit={onSubmit} className="mt-3 rounded-xl bg-surface p-4 shadow-card" noValidate>
        <div ref={amountRef}>
          <Input
            variant="money"
            label={t('ask.amountLabel')}
            value={amount}
            onValueChange={(value) => {
              changeDraft({ amount: value });
              setErrors((prev) => ({ ...prev, amount: undefined, form: undefined }));
            }}
            error={errors.amount}
            hint={errors.amount ? undefined : amountHint}
          />
        </div>
        <Segmented
          className="mt-4"
          label={t('ask.typeLabel')}
          value={type}
          onChange={(type) => {
            changeDraft({ type });
            setErrors((prev) => ({ ...prev, form: undefined }));
          }}
          options={[
            { value: 'EMERGENCY', label: t('ask.once'), disabled: hasOnce },
            { value: 'REGULAR', label: t('ask.every28'), disabled: hasRecurring },
          ]}
        />
        <p className="mt-2 text-label font-semibold text-ink-muted">
          {type === 'REGULAR' ? t('ask.every28Hint') : t('ask.onceHint')}
        </p>
        <div ref={chatRef} className="mt-4">
          <Input
            label={t('ask.chatLabel')}
            value={chat}
            placeholder={t('ask.chatPlaceholder')}
            className="so-url-placeholder"
            inputMode="url"
            dir="ltr"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            error={errors.chat}
            onChange={(event) => {
              changeDraft({ chat: event.target.value });
              setErrors((prev) => ({ ...prev, chat: undefined, form: undefined }));
            }}
          />
          {errors.chat ? null : (
            <button type="button" className="so-focus mt-1.5 text-label font-bold text-care" onClick={() => setHowOpen(true)}>
              {t('ask.chatHow')}
            </button>
          )}
        </div>
        {phoneReach != null || networkPeople != null ? (
          <div className="mt-4 rounded-lg bg-care-soft px-3.5 py-3">
            {phoneReach != null ? (
              <p className="text-caption font-semibold text-ink">
                {t('ask.reach', {
                  count: phoneReach,
                  people: formatCount(phoneReach, i18n.language),
                })}
              </p>
            ) : null}
            {networkPeople != null ? (
              <p className="text-label font-semibold text-ink-muted">
                {t('ask.reachNetwork', {
                  count: networkPeople,
                  people: (figure?.far.approx ? '≈' : '') + formatCount(networkPeople, i18n.language),
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        {errors.form ? <p className="mt-3 text-label font-semibold text-sos">{errors.form}</p> : null}
        <Button type="submit" className="mt-4 w-full" loading={create.isPending} disabled={offline}>
          {t('ask.submit')}
        </Button>
        {offline ? <OfflineHint /> : null}
      </form>}
      <PastNeeds />

      <Sheet
        open={largeOpen && canPrepareNeed}
        onClose={() => setLargeOpen(false)}
        title={t('ask.largeTitle', { amount: formatMoney(whole ?? 0) })}
        footer={
          <>
            <Button variant="secondary" className="w-full" onClick={() => setLargeOpen(false)}>{t('ask.largeNo')}</Button>
            <Button className="w-full" loading={create.isPending} onClick={() => { setLargeOpen(false); send(); }}>{t('ask.largeYes')}</Button>
          </>
        }
      />

      <Sheet
        open={howOpen}
        onClose={() => setHowOpen(false)}
        title={t('ask.chatSheetTitle')}
        description={t('ask.chatSheetLead')}
        footer={<Button className="w-full" onClick={() => setHowOpen(false)}>{t('ask.chatGotIt')}</Button>}
      >
        <ol className="list-none p-0">
          {(['chatStep1', 'chatStep2', 'chatStep3'] as const).map((key, index) => (
            <li key={key} className="flex items-start gap-3 py-2 text-body-s font-semibold">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-pill bg-ink text-micro font-extrabold text-canvas">{index + 1}</span>
              <span>{t(`ask.${key}`)}</span>
            </li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          {APPS.map((key) => (
            <span key={key} className="grid h-[30px] place-items-center rounded-sm bg-canvas px-2.5 text-micro font-bold text-ink-muted">
              {t(`ask.${key}`)}
            </span>
          ))}
        </div>
      </Sheet>
    </>
  );
}

function OwnCollection({ col }: { col: { id: string; type: AskType; amount: number | null; currentAmount: number; participantCount?: number; _count?: { obligations: number }; status: string } }) {
  const { t } = useTranslation();
  const goal = col.amount ?? 0;
  const ratio = goal > 0 ? Math.min(1, col.currentAmount / goal) : 0;
  const title = goal > 0
    ? t('ask.ownTitle', { current: formatMoney(col.currentAmount), goal: formatMoney(goal) })
    : t('ask.ownNoGoal');
  const people = col.participantCount ?? col._count?.obligations ?? 0;
  const meta = t('collection.participantsCount', { count: people });

  return (
    <Link to={`/collection/${col.id}`} state={{ needOrigin: 'ask' }} className="so-focus flex items-center gap-3 rounded-xl bg-surface p-3 shadow-card">
      <Ring ratio={goal > 0 ? ratio : null} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-body-s font-extrabold tracking-tight">{title}</span>
        <span className="mt-0.5 block text-label font-semibold text-ink-muted">
          {t(col.type === 'REGULAR' ? 'ask.every28' : 'ask.once')} · {meta}
        </span>
      </span>
      <IconChevron className="h-[18px] w-[18px] shrink-0 text-ink-subtle" />
    </Link>
  );
}

function Ring({ ratio }: { ratio: number | null }) {
  const radius = 18;
  const length = 2 * Math.PI * radius;
  const offset = ratio == null ? length : length * (1 - ratio);
  return (
    <span className="relative grid h-11 w-11 shrink-0 place-items-center text-micro font-extrabold text-ink">
      <svg viewBox="0 0 44 44" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="22" cy="22" r={radius} fill="none" strokeWidth="4" className="stroke-line" />
        {ratio == null ? null : (
          <circle
            cx="22"
            cy="22"
            r={radius}
            fill="none"
            strokeWidth="4"
            strokeLinecap="round"
            className="stroke-care"
            strokeDasharray={length}
            strokeDashoffset={offset}
          />
        )}
      </svg>
      {ratio == null ? '—' : `${Math.round(ratio * 100)}%`}
    </span>
  );
}

/** What a collection looks like in the circle: shown under the path while asking is locked. */
function AskPreview() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-4">
      <button type="button" className="so-focus text-start text-label font-bold text-care" onClick={() => setOpen((value) => !value)}>
        {open ? t('ask.previewHide') : t('ask.preview')}
      </button>
      {open ? (
        <div className="mt-2 rounded-lg bg-canvas p-3">
          <p className="text-label font-semibold text-ink-muted">{t('ask.previewCaption')}</p>
          <p className="mt-1 text-h3 font-extrabold tabular-nums">{formatMoney(80)}</p>
          <Meter mine={0} others={40} goal={80} showMine={false} />
        </div>
      ) : null}
    </div>
  );
}
