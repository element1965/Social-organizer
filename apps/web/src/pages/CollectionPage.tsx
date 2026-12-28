import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatUnbrokenNumber, MAX_CHAT_LINK_LENGTH, MIN_COLLECTION_AMOUNT, MIN_OBLIGATION_AMOUNT, REGULAR_CYCLE_DAYS } from '@so/shared';
import { IconClock, IconPen, IconQr, IconShare } from '../components/collection/icons';
import { MyParticipationCard, NeedSummaryCard } from '../components/collection/NeedCards';
import { NeedCourse } from '../components/collection/NeedCourse';
import { PreviousCycles } from '../components/collection/PreviousCycles';
import { ParticipantList, type ParticipantRow } from '../components/collection/ParticipantList';
import { MarkableParticipantList } from '../components/collection/PaidMarks';
import { QrSheet } from '../components/collection/QrSheet';
import { SupportEntry } from '../components/support/SupportEntry';
import { amountIssue, asDate, chatLinkIssue, firstName, formatDay, isHttpsUrl, parseWhole, relativePast, shortUrl } from '../components/collection/text';
import { Button } from '../components/ui2/Button';
import { Card } from '../components/ui2/Card';
import { formatIsolatedMoney, formatMoney } from '../components/ui2/format';
import { Input } from '../components/ui2/Input';
import { Screen } from '../components/ui2/Screen';
import { Skeleton } from '../components/ui2/Skeleton';
import { Sheet } from '../components/ui2/Sheet';
import { useShellMode } from '../components/ui2/shell-mode';
import { useAuth } from '../hooks/useAuth';
import { useNicknames } from '../hooks/useNicknames';
import { MessengerButtons } from '../components/share/MessengerButtons';
import { buildSosInviteUrl } from '../lib/inviteUrl';
import { shareLink } from '../lib/share';
import { cn } from '../lib/utils';
import { trpc } from '../lib/trpc';
import { useOffline } from '../lib/connectivity';
import { useDeclineNeed, useExpiryTick } from '../hooks/useEvents';
import { useSmartBack } from '../components/profile/useSmartBack';
import { OfflineHint } from '../components/offline/OfflineNotice';
import { ActionError } from '../components/errors/ActionError';
import { isDefinitiveLoadError, NeedLoadError } from '../components/errors/ErrorState';
import { errorKind, invalidFields } from '../lib/errors';
import { foldHidden } from '../components/person/PathChain';
import { FirstParticipation } from '../components/collection/FirstParticipation';
import { isFirstRunPending } from '../components/onboarding/flow';


/**
 * Desktop dialog is a two-column grid, so the first child sits on the left (the destructive one).
 * A phone sheet stacks, so the quiet action stays on top and the destructive one follows.
 */
function sheetPair(desktop: boolean, action: ReactNode, dismiss: ReactNode, destructive: boolean) {
  if (!desktop && destructive) {
    return (
      <>
        {dismiss}
        {action}
      </>
    );
  }
  return (
    <>
      {action}
      {dismiss}
    </>
  );
}

export function CollectionPage() {
  const { id } = useParams<{ id: string }>();
  return <CollectionScreen key={id} id={id} />;
}

function CollectionScreen({ id }: { id: string | undefined }) {
  const [searchParams] = useSearchParams();
  const isSos = searchParams.get('sos') === 'true';
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const desktop = useShellMode() === 'sidebar';
  const offline = useOffline();
  const userId = useAuth((state) => state.userId);
  const resolve = useNicknames();
  const utils = trpc.useUtils();
  const { pathname, search, hash, state, key } = useLocation();
  const origin = state as (
    | { needOrigin: 'ask' | 'history' | 'circle' }
    | { needOrigin: 'person'; personId: string; personName: string }
    | null
  );
  const navigationType = useNavigationType();
  const [justCreated, setJustCreated] = useState(false);
  const createdShown = useRef(false);

  useEffect(() => {
    if ((state as { created?: boolean } | null)?.created === true) {
      // Clear the flag before the Need loads. POP also covers reloads and old history entries.
      setJustCreated(navigationType !== 'POP');
      navigate({ pathname, search, hash }, { replace: true, state: null });
    } else if (navigationType !== 'REPLACE') {
      setJustCreated(false);
    }
  }, [key, pathname, search, hash, state, navigationType, navigate]);

  const focusCreated = useCallback((node: HTMLHeadingElement | null) => {
    if (!node || createdShown.current) return;
    createdShown.current = true;
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    node.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' });
    node.focus({ preventScroll: true });
  }, []);
  const circleBack = justCreated
    ? { label: t('nav.circle'), onClick: () => navigate(-1) }
    : { label: t('nav.circle'), to: '/' };
  const originLabel = origin?.needOrigin === 'person' ? origin.personName
    : origin?.needOrigin === 'ask' ? t('nav.ask')
    : origin?.needOrigin === 'history' ? t('collection.pastCrumb')
    : t('nav.circle');
  const originRoute = origin?.needOrigin === 'person' ? `/person/${encodeURIComponent(origin.personId)}`
    : origin?.needOrigin === 'ask' ? '/ask'
    : origin?.needOrigin === 'history' ? '/me/history'
    : '/';
  const smartBack = useSmartBack(originLabel, originRoute);
  const originBack = origin?.needOrigin ? smartBack : null;

  const me = trpc.user.me.useQuery();
  const connections = trpc.connection.list.useQuery();
  const collection = trpc.collection.getById.useQuery({ id: id ?? '' }, { enabled: !!id, refetchInterval: 30_000 });
  const declineNeed = useDeclineNeed();
  const expiresAt = collection.data?.waitingExpiresAt;
  const requestExpiry = useMemo(() => expiresAt ? [new Date(expiresAt).getTime()] : [], [expiresAt]);
  useExpiryTick(requestExpiry);
  const path = trpc.connection.findPath.useQuery(
    { targetUserId: collection.data?.creatorId ?? '' },
    { enabled: !!collection.data && collection.data.creatorId !== userId },
  );

  const refresh = () => {
    if (!id) return;
    utils.collection.getById.invalidate({ id });
    utils.collection.myActive.invalidate();
    utils.collection.myHistory.invalidate();
    utils.collection.course.invalidate({ id });
    utils.history.invalidate();
    // All, not only mounted queries: the Circle is not mounted here, and must not show a stale impulse on return
    utils.collection.myParticipating.invalidate(undefined, { refetchType: 'all' });
    // Joining decides the request: the navigation badge drops at once
    utils.notification.attention.invalidate(undefined, { refetchType: 'all' });
    utils.notification.list.invalidate(undefined, { refetchType: 'all' });
  };

  // Each action of this page says "Not saved" next to its own control (<ActionError>, or the field's own error
  // for input the server's schema refused), so the app-level notice stays quiet for them (`local`). Only a
  // refusal of the current state ("changed") reloads this Need's data; no connection, a server failure or
  // invalid input changes nothing on the server, so nothing is refetched for them.
  const local = {
    onError: (error: unknown) => {
      const kind = errorKind(error);
      // Only this Need's own data: nothing else was written (the broader refresh is for successful writes)
      if ((kind === 'changed' || kind === 'notFound' || kind === 'needClosed') && id) void utils.collection.getById.invalidate({ id });
    },
    meta: { notifyOnError: false },
  } as const;
  const createObligation = trpc.obligation.create.useMutation({ ...local, onSuccess: refresh });
  const updateObligation = trpc.obligation.updateAmount.useMutation({ ...local, onSuccess: refresh });
  const confirmCycle = trpc.obligation.confirmCycle.useMutation({ ...local, onSuccess: refresh });
  const decline = trpc.obligation.unsubscribeFromCollection.useMutation({ ...local, onSuccess: refresh });
  const closeCollection = trpc.collection.close.useMutation({ ...local, onSuccess: refresh });
  const updateChat = trpc.collection.updateChatLink.useMutation({ ...local, onSuccess: refresh });
  const updateGoal = trpc.collection.updateAmount.useMutation({ ...local, onSuccess: refresh });
  // A visitor who came by a Need link (the bot, the public page, a scanned code) asks the author to confirm the
  // acquaintance only by pressing the button: nothing is sent on load. Nothing connects here either, so the
  // network stays as it is; a failure shows on the page with its own Retry.
  const acceptSos = trpc.invite.acceptSos.useMutation({
    ...local,
    onSuccess: () => {
      refresh();
    },
  });
  // A newcomer (first run still pending) is told what happens after their first Participation here, once
  const firstRun = isFirstRunPending(userId);

  const [joinAmount, setJoinAmount] = useState('');
  const [seeded, setSeeded] = useState(false);
  const [joinError, setJoinError] = useState('');
  const [editing, setEditing] = useState(false);
  const [editAmount, setEditAmount] = useState('');
  const [editError, setEditError] = useState('');
  const [otherOpen, setOtherOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<unknown>(null);
  const [closeOpen, setCloseOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [chatEditing, setChatEditing] = useState(false);
  const [chatValue, setChatValue] = useState('');
  const [chatError, setChatError] = useState('');
  const [goalAmount, setGoalAmount] = useState('');
  const [goalError, setGoalError] = useState('');

  useEffect(() => {
    if (seeded || !me.data) return;
    const stake = Math.max(MIN_OBLIGATION_AMOUNT, Math.round(me.data.monthlyBudget || MIN_OBLIGATION_AMOUNT));
    setJoinAmount(String(stake));
    setSeeded(true);
  }, [me.data, seeded]);

  const direct = useMemo(() => new Set((connections.data ?? []).map((person) => person.userId)), [connections.data]);

  // A sheet opens clean: an earlier failure in it is not shown again
  const resetDecline = decline.reset;
  const resetClose = closeCollection.reset;
  useEffect(() => { if (declineOpen) resetDecline(); }, [declineOpen, resetDecline]);
  useEffect(() => { if (closeOpen) resetClose(); }, [closeOpen, resetClose]);

  // A request dropped because another account signed in (lib/trpc.ts) is not a failure: the cache is cleared
  // on the switch and the Need is read again for the new account, so it waits like a first load
  if (!id || collection.isLoading || (!collection.data && errorKind(collection.error) === 'aborted')) {
    return (
      <Screen width="column" back={originBack ?? circleBack}>
        <Skeleton variant={['card', 'rows']} className="mt-2" />
      </Screen>
    );
  }
  // A failed background refresh keeps what is on screen (offline, a server hiccup); a Need that is gone or
  // closed to this account replaces it. With nothing loaded, the reason is told with the action that helps.
  if (!collection.data || isDefinitiveLoadError(collection.error)) {
    return (
      <Screen width="column" back={originBack ?? circleBack}>
        <NeedLoadError
          error={collection.error}
          signedIn
          onRetry={() => void collection.refetch()}
          retrying={collection.isFetching}
        />
      </Screen>
    );
  }

  const data = collection.data;
  const owner = data.creatorId === userId;
  // The server list already drops unsubscribed rows. Filter here too so an older API does not put them back.
  const activeObligations = data.obligations.filter((row) => row.unsubscribedAt == null);
  const myRow = activeObligations.find((row) => row.userId === userId);
  const myObl = myRow?.amount == null ? undefined : { ...myRow, amount: myRow.amount };
  // Intentions cover the amount: the only meaning of BLOCKED
  const goalMet = data.status === 'BLOCKED';
  const closed = data.status === 'CLOSED' || data.status === 'CANCELLED';
  const hasGoal = data.amount != null && data.amount > 0;
  const renewal = data.type === 'REGULAR' && data.cycleNumber > 1 && data.currentCycleStart != null;
  const needsConfirm = !!myObl && data.needsCycleConfirmation;
  const showDecline = !owner && !!myObl && !closed;
  const chatLink = data.chatLink ?? '';
  const canOpenChat = !owner && !!myObl && !needsConfirm && !closed && !editing && isHttpsUrl(chatLink);
  const firstParticipation = createObligation.data;
  const firstHandshake = acceptSos.variables?.collectionId === data.id && acceptSos.data?.firstConnection === true;
  const sosAnswered = acceptSos.variables?.collectionId === data.id && acceptSos.isSuccess;
  const askSosAcquaintance = isSos && !!userId && !owner && !sosAnswered && data.status === 'ACTIVE'
    && connections.isSuccess && !direct.has(data.creatorId);
  const waitsForMe = data.waitingForMe && requestExpiry[0] != null && requestExpiry[0] > Date.now();
  const language = i18n.language;
  const creatorName = resolve(data.creatorId, data.creator.name);
  const intention = me.data?.monthlyBudget;
  const money = new Intl.NumberFormat(language, {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
    maximumFractionDigits: 0,
  });

  // Every active pledge counts until the person declines. Confirming a cycle does not change the total.
  // The others' part comes from the server's total: a viewer who has not joined gets the rows without amounts.
  const mineTotal = activeObligations.filter((row) => row.userId === userId).reduce((sum, row) => sum + (row.amount ?? 0), 0);
  const othersTotal = Math.max(0, data.currentAmount - mineTotal);

  const typeLabel = data.type === 'REGULAR' ? t('collection.monthly') : t('collection.oneTime');
  let subtitle = typeLabel;
  if (closed) {
    const when = asDate(data.closedAt) ?? asDate(data.updatedAt);
    if (when) subtitle = `${typeLabel} · ${t('collection.closedOn', { date: formatDay(when, language) })}`;
  } else if (data.type === 'REGULAR' && data.cycleNumber > 1) {
    subtitle = `${typeLabel} · ${t('collection.cycleOrdinal', { count: data.cycleNumber })}`;
  } else {
    const opened = asDate(data.createdAt);
    if (opened) subtitle = `${typeLabel} · ${t('collection.opened', { when: relativePast(opened, language) })}`;
  }

  // People beyond my visible rings come without a name: one "…" stands for all of them
  const pathPeople = path.data?.path ?? [];
  const pathNames = foldHidden(pathPeople).map((person, index) => (
    !person ? '…' : index === 0 ? t('common.you') : resolve(person.id, person.name)
  ));
  const showPath = !owner && pathNames.length > 1;
  const acquaintance = pathPeople[1];
  const acquaintanceName = acquaintance?.contactable && !acquaintance.hidden
    ? resolve(acquaintance.id, acquaintance.name).trim()
    : '';
  const askAcquaintance = !owner && (data.status === 'ACTIVE' || goalMet)
    && pathPeople.length >= 3 && acquaintance && acquaintance.id !== data.creatorId && acquaintanceName
    ? { id: acquaintance.id, name: acquaintanceName }
    : undefined;
  // The amount is named when the Need is reported. The meter above shows progress towards it.
  const stages = [
    ...(hasGoal ? [t('collection.stageAmountNamed')] : []),
    t('collection.stageChat'),
    t('collection.stageClosed'),
  ];
  const stageDone = Number(hasGoal) + (closed ? 2 : owner || myObl ? 1 : 0);
  const showCloseNote = !owner && !closed && !needsConfirm && !goalMet && hasGoal;

  // The author's closed Needs are listed on the Need tab, the ones a person took part in under Activity
  const back = originBack ?? (closed
    ? owner ? { label: t('nav.ask'), to: '/ask' } : { label: t('collection.pastCrumb'), to: '/me/history' }
    : owner && !justCreated
      ? { label: t('nav.profile'), to: '/me' }
      : circleBack);

  const people: ParticipantRow[] = activeObligations.map((row) => {
    const mine = row.userId === userId;
    let line = mine ? t('collection.youLower') : direct.has(row.userId) ? t('collection.firstHandshake') : undefined;
    // A closed Need waits for nobody
    if (renewal && !closed && row.cycleConfirmed === false) line = mine ? t('collection.waitingYou') : t('collection.waiting');
    else if (renewal && !closed && row.cycleConfirmed === true && !mine) line = t('collection.confirmed');
    return {
      id: row.id,
      userId: row.userId,
      name: resolve(row.userId, row.user.name),
      photoUrl: row.user.photoUrl,
      amount: row.amount,
      paid: row.confirmedAt != null,
      subtitle: line,
      mine,
    };
  });

  const cycleEnd = asDate(data.currentCycleStart);
  const cycleUntil = cycleEnd
    ? formatDay(new Date(cycleEnd.getTime() + REGULAR_CYCLE_DAYS * 24 * 60 * 60 * 1000), language)
    : '';

  // The same sentence as the public page and its link card ("Anna needs assistance")
  const shareText = t('sos.headline', {
    name: firstName(data.creator.name),
  });
  const share = async () => {
    try {
      const outcome = await shareLink({ title: t('collection.share'), text: shareText, url: buildSosInviteUrl(data.id) });
      if (outcome === 'copied') {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      setCopied(false);
    }
  };

  const pledgeMessage = (raw: string) => {
    const issue = amountIssue(raw, MIN_OBLIGATION_AMOUNT);
    if (!issue) return '';
    return issue === 'whole' ? t('collection.whole') : t('collection.minOne');
  };

  // Input the server's schema refused is told at its own field ("check this"), not as a failed action
  const serverFieldError = (error: unknown, field: string, text: string) =>
    errorKind(error) === 'invalid' && (invalidFields(error) ?? []).includes(field) ? text : '';
  const actionErrorBesides = (error: unknown, field: string) =>
    serverFieldError(error, field, 'x') ? null : error;

  const join = () => {
    const message = pledgeMessage(joinAmount);
    const amount = parseWhole(joinAmount);
    if (message || amount == null) {
      setJoinError(message || t('collection.minOne'));
      return;
    }
    setJoinError('');
    const place = () => {
      createObligation.mutate({
        collectionId: data.id,
        amount,
        inputCurrency: 'USD',
        isSubscription: data.type === 'REGULAR',
      });
    };
    // The intention is never changed on the side: a newcomer is asked about it after taking part (FirstParticipation)
    place();
  };

  // A successful decline returns to the Circle. A failure stays on the page.
  const notNow = async () => {
    setLeaving(true);
    setLeaveError(null);
    const error = await declineNeed(data.id);
    setLeaving(false);
    if (!error) navigate('/');
    else setLeaveError(error);
  };

  const saveEdit = () => {
    if (!myObl) return;
    const message = pledgeMessage(editAmount);
    const amount = parseWhole(editAmount);
    if (message || amount == null) {
      setEditError(message || t('collection.minOne'));
      return;
    }
    setEditError('');
    updateObligation.mutate(
      { obligationId: myObl.id, amount, inputCurrency: 'USD' },
      { onSuccess: () => setEditing(false) },
    );
  };

  const confirm = async (amount: number) => {
    if (!myObl) return;
    if (amount < MIN_OBLIGATION_AMOUNT) {
      setEditError(t('collection.minOne'));
      return;
    }
    setEditError('');
    confirmCycle.reset();
    await confirmCycle.mutateAsync({
      collectionId: data.id,
      cycleNumber: data.cycleNumber,
      pledge: amount !== myObl.amount ? { obligationId: myObl.id, amount } : undefined,
    });
    setOtherOpen(false);
    setEditing(false);
  };

  // The same rule the server applies (https, at most MAX_CHAT_LINK_LENGTH characters)
  const saveChat = () => {
    const issue = chatLinkIssue(chatValue);
    if (issue) {
      setChatError(issue === 'tooLong' ? t('errors.linkTooLong', { max: MAX_CHAT_LINK_LENGTH }) : t('ask.chatInvalid'));
      return;
    }
    setChatError('');
    updateChat.mutate(
      { id: data.id, chatLink: chatValue.trim() },
      { onSuccess: () => setChatEditing(false) },
    );
  };

  const saveGoal = () => {
    const issue = amountIssue(goalAmount, MIN_COLLECTION_AMOUNT);
    const amount = parseWhole(goalAmount);
    if (issue || amount == null) {
      setGoalError(issue === 'whole' ? t('ask.whole') : t('ask.minAmount'));
      return;
    }
    setGoalError('');
    updateGoal.mutate({ id: data.id, amount, inputCurrency: 'USD' });
  };

  // The author's chat link: replaced while the Need is open, and on a closed Need also removed or put back
  const chatEditor = chatEditing ? (
    <>
      <Input
        label={t('collection.chatLabel')}
        value={chatValue}
        error={chatError || serverFieldError(updateChat.error, 'chatLink', t('ask.chatInvalid'))}
        inputMode="url"
        dir="ltr"
        autoCapitalize="none"
        onChange={(event) => { setChatValue(event.target.value); setChatError(''); updateChat.reset(); }}
      />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button variant="secondary" className="w-full" onClick={() => setChatEditing(false)}>{t('common.cancel')}</Button>
        <Button className="w-full" loading={updateChat.isPending} onClick={saveChat}>{t('collection.saveAmount')}</Button>
      </div>
      <ActionError error={actionErrorBesides(updateChat.error, 'chatLink')} />
    </>
  ) : (
    <button
      type="button"
      className="so-focus flex w-full items-center gap-3 rounded-lg bg-canvas px-3.5 py-3 text-start"
      onClick={() => { setChatValue(chatLink); setChatError(''); updateChat.reset(); setChatEditing(true); }}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-micro font-semibold text-ink-muted">{t('collection.chatLabel')}</span>
        {/* A link is cut to one line; the hint in its place is a sentence and wraps */}
        <span className={cn('block text-body-s font-extrabold', chatLink ? 'truncate' : 'break-words')}>
          {chatLink ? shortUrl(chatLink) : t('ask.chatPlaceholder')}
        </span>
      </span>
      <IconPen className="h-5 w-5 shrink-0 text-care" />
    </button>
  );

  const sosUrl = buildSosInviteUrl(data.id);
  const withdrawAction = showDecline ? (
    <Button
      variant="textDanger"
      className="mt-2 min-h-11 max-w-full whitespace-normal text-caption"
      onClick={() => setDeclineOpen(true)}
    >
      {t('collection.decline')}
    </Button>
  ) : null;

  return (
    <Screen
      width="column"
      back={back}
      title={desktop ? (owner ? t('collection.yours') : t('collection.title')) : undefined}
    >
      <NeedSummaryCard
        pathNames={showPath ? pathNames : undefined}
        askAcquaintance={askAcquaintance}
        creatorName={creatorName}
        pageHeading={!desktop}
        photoUrl={data.creator.photoUrl}
        onCreator={() => navigate(`/person/${data.creatorId}`)}
        subtitle={subtitle}
        meter={hasGoal ? { mine: mineTotal, others: othersTotal, goal: data.amount ?? 0, showMine: !owner && mineTotal > 0 } : null}
        stages={stages}
        stageDone={stageDone}
        note={showCloseNote ? t('collection.closesNote', { name: firstName(creatorName) }) : null}
      />

      {/* Came by a Need link and not yet acquainted with the author: the request goes only on this press */}
      {askSosAcquaintance ? (
        <div className="mt-3 rounded-xl bg-surface-2 px-4 py-3">
          <p className="text-body-s font-semibold text-ink">{t('collection.sosAsk', { name: firstName(creatorName) })}</p>
          <Button
            variant="secondary"
            className="mt-3 w-full"
            loading={acceptSos.isPending}
            disabled={offline}
            onClick={() => acceptSos.mutate({ collectionId: data.id })}
          >
            {t('collection.sosAskButton')}
          </Button>
        </div>
      ) : null}
      <ActionError
        error={acceptSos.error}
        onRetry={() => acceptSos.mutate({ collectionId: data.id })}
        retrying={acceptSos.isPending}
      />
      {sosAnswered && acceptSos.data?.pending ? (
        <p role="status" className="mt-3 rounded-xl bg-surface-2 px-4 py-3 text-body-s font-semibold text-ink">
          {t('invite.consentSent')} {t('invite.consentSentText', { name: firstName(creatorName) })}
        </p>
      ) : sosAnswered && acceptSos.data?.state === 'unavailable' ? (
        <p role="status" className="mt-3 rounded-xl bg-surface-2 px-4 py-3 text-body-s font-semibold text-ink-muted">
          {t('collection.sosAskUnavailable')}
        </p>
      ) : null}

      {owner && !hasGoal && !closed ? (
        <Card className="mt-3">
          <Input
            variant="money"
            label={t('collection.noGoal')}
            value={goalAmount}
            onValueChange={(value) => { setGoalAmount(value); setGoalError(''); updateGoal.reset(); }}
            error={goalError || serverFieldError(updateGoal.error, 'amount', t('errors.invalid'))}
          />
          <Button className="mt-3 w-full" loading={updateGoal.isPending} onClick={saveGoal}>{t('collection.saveGoal')}</Button>
          <ActionError error={actionErrorBesides(updateGoal.error, 'amount')} />
        </Card>
      ) : null}

      {!owner && !myObl && data.status === 'ACTIVE' ? (
        <Card className="mt-3">
          <Input
            variant="money"
            label={t('collection.yourAmount')}
            value={joinAmount}
            onValueChange={(value) => { setJoinAmount(value); setJoinError(''); createObligation.reset(); }}
            error={joinError || serverFieldError(createObligation.error, 'amount', t('errors.invalid'))}
            hint={intention == null ? undefined : intention === 0 ? (
              <>
                {t('collection.zeroStake', { amount: formatUnbrokenNumber(money, intention) })}
                <span className="block">{t('collection.participationMinimum', { amount: formatUnbrokenNumber(money, MIN_OBLIGATION_AMOUNT) })}</span>
              </>
            ) : t('collection.minStake', { amount: formatMoney(intention) })}
          />
          <p className="mt-2 text-label font-semibold text-ink-muted">{t('collection.beforeParticipation')}</p>
          <Button className="mt-4 w-full" loading={createObligation.isPending} disabled={offline || acceptSos.isPending} onClick={join}>{t('collection.participate')}</Button>
          {offline ? <OfflineHint /> : null}
          <ActionError error={actionErrorBesides(createObligation.error, 'amount')} />
          {waitsForMe ? (
            <Button variant="text" className="mt-2 min-h-11 w-full" loading={leaving} disabled={offline} onClick={notNow}>{t('invite.notNow')}</Button>
          ) : null}
          <ActionError error={leaveError} />
        </Card>
      ) : null}

      {!owner && !myObl && goalMet ? (
        <Card className="mt-3">
          <p className="text-body-s font-semibold text-ink-muted">{t('collection.goalReached')}</p>
        </Card>
      ) : null}

      {needsConfirm && myObl ? (
        <Card className="mt-3">
          <div className="flex items-start gap-3 rounded-lg bg-warm-soft p-3 text-caption font-semibold text-warm-ink">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-surface">
              <IconClock className="h-5 w-5" />
            </span>
            <p>
              <b className="font-extrabold">{t('collection.cycleUntil', { date: cycleUntil })}</b>{' '}
              {t('collection.cycleElse', { amount: formatIsolatedMoney(myObl.amount) })}
            </p>
          </div>
          {otherOpen ? (
            <div className="mt-3">
              <Input
                variant="money"
                label={t('collection.otherAmount')}
                value={editAmount}
                onValueChange={setEditAmount}
                error={editError || serverFieldError(confirmCycle.error, 'pledge', t('errors.invalid'))}
              />
              <Button
                className="mt-3 w-full"
                loading={confirmCycle.isPending}
                onClick={() => {
                  const message = pledgeMessage(editAmount);
                  const amount = parseWhole(editAmount);
                  if (message || amount == null) {
                    setEditError(message || t('collection.minOne'));
                    return;
                  }
                  // A failure shows under the card (ActionError below)
                  confirm(amount).catch(() => undefined);
                }}
              >
                {t('collection.confirmAmount', { amount: formatIsolatedMoney(parseWhole(editAmount) ?? myObl.amount) })}
              </Button>
            </div>
          ) : (
            <div className="mt-3 flex flex-col gap-2.5">
              <Button
                className="w-full"
                loading={confirmCycle.isPending}
                onClick={() => confirm(myObl.amount).catch(() => undefined)}
              >
                {t('collection.confirmAmount', { amount: formatIsolatedMoney(myObl.amount) })}
              </Button>
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => { setEditAmount(String(myObl.amount)); setEditError(''); setOtherOpen(true); }}
              >
                {t('collection.otherAmount')}
              </Button>
              {editError ? <p className="text-label font-semibold text-sos">{editError}</p> : null}
            </div>
          )}
          {withdrawAction}
        </Card>
      ) : null}
      <ActionError error={actionErrorBesides(confirmCycle.error, 'pledge')} />

      {!owner && myObl && !needsConfirm && !closed ? (
        <MyParticipationCard
          amount={myObl.amount}
          editor={editing ? (
            <>
              <Input
                variant="money"
                label={t('collection.yourAmount')}
                value={editAmount}
                onValueChange={setEditAmount}
                error={editError || serverFieldError(updateObligation.error, 'amount', t('errors.invalid'))}
              />
              {/* Two full-size buttons side by side: Cancel is as easy to reach as Save */}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button variant="secondary" className="w-full" onClick={() => setEditing(false)}>{t('common.cancel')}</Button>
                <Button className="w-full" loading={updateObligation.isPending} onClick={saveEdit}>{t('collection.saveAmount')}</Button>
              </div>
              <ActionError error={actionErrorBesides(updateObligation.error, 'amount')} />
            </>
          ) : undefined}
          onChange={() => { setEditAmount(String(myObl.amount)); setEditError(''); updateObligation.reset(); setEditing(true); }}
          onOpenChat={canOpenChat ? () => window.open(chatLink, '_blank', 'noopener,noreferrer') : undefined}
          footer={withdrawAction}
        />
      ) : null}

      {/* A newcomer's first Participation, made just now on this page: what happens next, once */}
      {firstRun && !owner && myObl && firstParticipation?.firstParticipation && firstParticipation.id === myObl.id && !closed ? (
        <FirstParticipation
          authorName={firstName(creatorName)}
          amount={myObl.amount}
          intention={me.data?.monthlyBudget ?? null}
          firstHandshake={firstHandshake}
          hasChat={canOpenChat}
        />
      ) : null}

      {owner && !closed ? (
        <Card className="mt-3">
          {justCreated ? (
            <div className="mb-3">
              <h2 ref={focusCreated} tabIndex={-1} className="so-focus rounded-sm text-body font-extrabold text-ink">
                {t('collection.created.title')}
              </h2>
              <p className="mt-1 text-body-s font-semibold text-ink-muted">{t('collection.created.body')}</p>
            </div>
          ) : null}
          {chatEditor}
          {/* The share button may shrink (minmax(0,1fr)) and carries the short label, so the QR button always keeps its 56 px */}
          <div className="mt-3 grid grid-cols-[minmax(0,1fr)_56px] gap-2.5">
            <Button className="w-full min-w-0" icon={<IconShare />} aria-label={t('collection.share')} onClick={share}>
              {copied ? t('collection.shareCopied') : t('add.share')}
            </Button>
            <Button variant="secondary" className="w-full px-0" aria-label={t('collection.qrSheetTitle')} onClick={() => setQrOpen(true)}>
              <IconQr className="h-5 w-5" />
            </Button>
          </div>
          <MessengerButtons className="mt-2.5" text={shareText} urlFor={() => buildSosInviteUrl(data.id)} />
          <p className="mt-3 text-label font-semibold text-ink-muted">{t('collection.publicWarning')}</p>
        </Card>
      ) : null}

      {closed ? <NeedCourse collectionId={data.id} /> : null}

      {owner && closed ? (
        <Card className="mt-3">
          {chatEditor}
          {chatLink && !chatEditing ? (
            <>
              <Button
                variant="text"
                className="mt-1 min-h-11 px-0"
                loading={updateChat.isPending}
                disabled={offline}
                onClick={() => updateChat.mutate({ id: data.id, chatLink: null })}
              >
                {t('collection.chatRemove')}
              </Button>
              <p className="text-label font-semibold text-ink-muted">{t('collection.chatRemoveHint')}</p>
              <ActionError error={updateChat.error} />
            </>
          ) : null}
        </Card>
      ) : null}

      {owner && !closed ? (
        // The author marks transfers: one tap with undo, or several at once in a sheet
        <MarkableParticipantList
          key={data.id}
          collectionId={data.id}
          cycleNumber={data.cycleNumber}
          people={people}
          onPerson={(userIdToOpen) => navigate(`/person/${userIdToOpen}`)}
          onSaved={refresh}
          onCloseCollection={() => setCloseOpen(true)}
          emptyAction={(
            <Button size="md" variant="secondary" icon={<IconShare />} onClick={share}>
              {copied ? t('collection.shareCopied') : t('add.share')}
            </Button>
          )}
        />
      ) : (
        <ParticipantList people={people} showPaid={owner} onPerson={(userIdToOpen) => navigate(`/person/${userIdToOpen}`)} />
      )}

      {/* A participant can pass an open Need on to others who know its author: the page is public anyway */}
      {!owner && myObl && !closed && data.status === 'ACTIVE' ? (
        <Card className="mt-3">
          <p className="text-body-s font-semibold text-ink">{t('collection.shareNext')}</p>
          <Button className="mt-3 w-full" variant="secondary" icon={<IconShare />} onClick={share}>
            {copied ? t('collection.shareCopied') : t('add.share')}
          </Button>
          <MessengerButtons className="mt-2.5" text={shareText} urlFor={() => buildSosInviteUrl(data.id)} />
        </Card>
      ) : null}

      {owner && data.type === 'REGULAR' ? <PreviousCycles collectionId={data.id} /> : null}

      {owner && !closed ? (
        <Button variant="secondary" className="mt-5 w-full border-sos/40 text-sos hover:bg-sos/10" onClick={() => setCloseOpen(true)}>
          {t('collection.close')}
        </Button>
      ) : null}

      {owner ? null : <SupportEntry about={{ kind: 'need', id: data.id }} />}

      <QrSheet open={qrOpen} url={sosUrl} onClose={() => setQrOpen(false)} />

      <Sheet
        open={declineOpen}
        onClose={() => setDeclineOpen(false)}
        title={t('collection.declineTitle')}
        footer={sheetPair(
          desktop,
          <Button variant="danger" className="w-full" loading={decline.isPending} onClick={() => decline.mutate({ collectionId: data.id }, { onSuccess: () => setDeclineOpen(false) })}>
            {t('collection.decline')}
          </Button>,
          <Button variant="secondary" className="w-full" onClick={() => setDeclineOpen(false)}>{t('collection.stay')}</Button>,
          true,
        )}
      >
        <ActionError error={decline.error} className="mt-0" />
      </Sheet>

      <Sheet
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        title={t('collection.closeTitle')}
        description={hasGoal ? t('collection.closeBody', { current: formatMoney(data.currentAmount), goal: formatMoney(data.amount ?? 0) }) : t('collection.noGoal')}
        footer={sheetPair(
          desktop,
          <Button variant="danger" className="w-full" loading={closeCollection.isPending} onClick={() => closeCollection.mutate({ id: data.id }, { onSuccess: () => setCloseOpen(false) })}>
            {t('collection.close')}
          </Button>,
          <Button variant="secondary" className="w-full" onClick={() => setCloseOpen(false)}>{t('collection.stay')}</Button>,
          true,
        )}
      >
        <ActionError error={closeCollection.error} className="mt-0" />
      </Sheet>

    </Screen>
  );
}
