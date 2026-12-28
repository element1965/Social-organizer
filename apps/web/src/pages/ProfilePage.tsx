import { isTelegramWebApp } from '@so/tg-adapter';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { languageNames, type SupportedLanguage } from '@so/i18n/languages';
import { WEB_ROUTES } from '@so/shared';
import { trpc } from '../lib/trpc';
import { useAuth } from '../hooks/useAuth';
import { useGraphAnimation } from '../hooks/useGraphAnimation';
import { useTheme } from '../hooks/useTheme';
import { usePushNotifications } from '../hooks/usePushNotifications';
import { useNetworkFigure } from '../hooks/useNetworkFigure';
import { Avatar } from '../components/ui2/Avatar';
import { Group, Row } from '../components/ui2/Group';
import { Pill } from '../components/ui2/Pill';
import { Screen } from '../components/ui2/Screen';
import { Segmented } from '../components/ui2/Segmented';
import { formatMoney } from '../components/ui2/format';
import type { NetworksOrigin } from '../components/admin/networks/NetworkSwitch';
import { NetFigureSheet } from '../components/circle/NetFigureSheet';
import { IconInfo } from '../components/circle/icons';
import { AboutSheet } from '../components/profile/AboutSheet';
import { GetAppSheet } from '../components/app/GetApp';
import { isInNativeApp } from '../components/app/getAppPrompt';
import { LogoutSheet } from '../components/onboarding/AccountSheets';
import { LanguageSheet } from '../components/profile/LanguageSheet';
import { QueryState } from '../components/profile/QueryState';
import { countForm } from '../components/profile/collections';
import { ACCOUNT_NOTICE_KEY } from '../components/profile/constants';
import { formatLongDate } from '../components/profile/dates';
import { applyFontScale, storedFontScale } from '../components/profile/fontScale';
import { hasPendingSetting, saveDisplaySetting } from '../lib/pendingSettings';
import { usePrefersReducedMotion } from '../lib/scrollPlay';
import { kyivDayCount } from '../components/admin/adminDay';

function networkKey(count: number, lang: string): 'profile.networkOne' | 'profile.networkFew' | 'profile.networkMany' {
  const form = countForm(count, lang);
  if (form === 'one') return 'profile.networkOne';
  if (form === 'few') return 'profile.networkFew';
  return 'profile.networkMany';
}

type ThemeChoice = 'system' | 'light' | 'dark';

function themeToApi(choice: ThemeChoice): 'SYSTEM' | 'LIGHT' | 'DARK' {
  if (choice === 'system') return 'SYSTEM';
  if (choice === 'light') return 'LIGHT';
  return 'DARK';
}

export function ProfilePage() {
  const { t, i18n } = useTranslation();
  const utils = trpc.useUtils();
  const logout = useAuth((state) => state.logout);
  const mode = useTheme((state) => state.mode);
  const setMode = useTheme((state) => state.setMode);
  const graphAnimation = useGraphAnimation((state) => state.enabled);
  const setGraphAnimation = useGraphAnimation((state) => state.setEnabled);
  const reduceMotion = usePrefersReducedMotion();
  const push = usePushNotifications();

  const me = trpc.user.me.useQuery();
  const settings = trpc.settings.get.useQuery();
  const { figure } = useNetworkFigure();
  const historyCounts = trpc.history.counts.useQuery({ userId: me.data?.id ?? '' }, { enabled: !!me.data }).data;
  const admin = trpc.faq.isAdmin.useQuery();
  const isAdmin = admin.data?.isAdmin === true;
  const conversations = trpc.support.listConversations.useQuery(undefined, { enabled: isAdmin });

  const userId = useAuth((state) => state.userId);
  const refreshSettings = () => void utils.settings.get.invalidate();

  // Theme and larger text are display preferences of this device: they apply at once and stay applied when the
  // account copy cannot be saved (they must work during an outage). The save is quiet and serialised, and the
  // latest choice wins (lib/pendingSettings.ts saveDisplaySetting, called below). No "Not saved".
  // Server-backed switches show the server's value, so after a failure they are where they really are; the
  // failure is told by the app-level notice. Callbacks live on the mutation (not on each call), so they run
  // even if this screen is gone by the time the answer comes.
  const updateSound = trpc.settings.updateSound.useMutation({ onSettled: refreshSettings });
  // One tap, one write: both cycle notices change together (settings.updateNotifyCycles)
  const updateCycles = trpc.settings.updateNotifyCycles.useMutation({ onSettled: refreshSettings });
  const updateChannel = trpc.settings.updateNotifyChannel.useMutation({ onSettled: refreshSettings });
  const updateNewCollections = trpc.settings.updateNotifyNewCollections.useMutation({ onSettled: refreshSettings });
  // The text size in use on this device (it may differ from the account copy while a save is pending)
  const [fontScale, setFontScale] = useState<number | null>(() => storedFontScale());

  const [notesOpen, setNotesOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [appOpen, setAppOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [figureOpen, setFigureOpen] = useState(false);
  const [autosaveNote, setAutosaveNote] = useState(false);

  // The account copy sets the size on a new device, but never over a change of this device still waiting to be saved
  useEffect(() => {
    if (!settings.data || hasPendingSetting(userId, 'fontScale')) return;
    applyFontScale(settings.data.fontScale);
    setFontScale(settings.data.fontScale);
  }, [settings.data, userId]);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(ACCOUNT_NOTICE_KEY) === '1') {
        sessionStorage.removeItem(ACCOUNT_NOTICE_KEY);
        setAutosaveNote(true);
      }
    } catch {
      /* storage unavailable */
    }
  }, []);

  const loading = me.isLoading || settings.isLoading;
  const failed = me.isError || settings.isError || !me.data || !settings.data;

  const retry = () => {
    void me.refetch();
    void settings.refetch();
  };

  if (loading || failed || !me.data || !settings.data) {
    return (
      <Screen title={t('nav.profile')} width="column">
        <QueryState isLoading={loading} isError={failed} error={me.error ?? settings.error} onRetry={retry} shape={['card', 'rows']} className="mt-2" />
      </Screen>
    );
  }

  const profile = me.data;
  const prefs = settings.data;
  const langCode = (i18n.language.split('-')[0] || 'en') as SupportedLanguage;
  const languageLabel = langCode in languageNames ? languageNames[langCode] : langCode;
  // The network figure, the pair from the query shared with the Circle, My intention and the Need screen:
  // people up to the 6th handshake and their declared participation
  const canHelp = figure?.canHelp ?? null;
  const networkPeople = figure?.people ?? 0;
  const cyclesOn = prefs.notifyRenewalReminder && prefs.notifyRenewalStart;
  const soundOn = prefs.soundEnabled;
  const pushState = push.isSupported ? push.isSubscribed : null;
  const newCollectionsOn = prefs.notifyNewCollections;
  const flags = [cyclesOn, newCollectionsOn, soundOn, ...(pushState === null ? [] : [pushState])];
  // One external channel for event notifications (SO-45): the person's choice or the automatic one
  // The picker shows the person's choice. «App» without push still reaches them in Telegram (server fallback).
  const channel = prefs.notifyChannel === 'APP' || prefs.effectiveChannel !== 'TELEGRAM' ? 'APP' : 'TELEGRAM';
  const appWithoutPush = channel === 'APP' && !prefs.hasPush;
  const channelHint = [
    appWithoutPush && prefs.telegramLinked
      ? t('settings.notifyAppFallback')
      : channel === 'TELEGRAM' ? t('settings.notifyChannelHintTelegram') : t('settings.notifyChannelHintApp'),
    prefs.telegramLinked ? null : t('profile.notifyTelegramNotLinked'),
    appWithoutPush && push.isSupported ? t('settings.notifyPushOff') : null,
  ].filter(Boolean).join(' ');
  const onCount = flags.filter(Boolean).length;
  const notesValue = onCount === 0
    ? t('profile.notificationsOff')
    : onCount === flags.length
      ? t('profile.notificationsAll')
      : t('profile.notificationsSome');
  const since = t('profile.memberSince', { date: formatLongDate(profile.createdAt, i18n.language) });
  const supportCount = conversations.data?.length ?? 0;

  const chooseTheme = (next: ThemeChoice) => {
    setMode(next);
    saveDisplaySetting(utils.client, userId, 'theme', themeToApi(next), refreshSettings);
  };

  const setCycles = (enabled: boolean) => updateCycles.mutate({ enabled });

  const signOut = () => {
    logout();
    // A full load, so the shell gate does not send /me to the landing before the sign-in screen opens
    window.location.replace('/login');
  };

  return (
    <Screen title={t('nav.profile')} width="column">
      <Link to="/me/account" className="so-focus mt-2 flex items-center gap-3 rounded-lg bg-surface p-4 shadow-card">
        <Avatar name={profile.name} src={profile.photoUrl} size={64} />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 break-words text-title font-bold text-ink">{profile.name}</span>
          <span className="mt-0.5 block text-label font-semibold text-ink-muted">{since}</span>
        </span>
        <span className="text-body-s font-bold text-care">{t('profile.editCard')}</span>
      </Link>
      {autosaveNote ? <p className="mt-2 px-1 text-label font-semibold text-ink-muted">{t('account.autosaveDropped')}</p> : null}

      <Group title={t('profile.participation')}>
        {/* The agreed name in full, on two lines if needed; a tap explains the sum, as the ⓘ on the Circle does */}
        <Row
          title={t('circle.stats.canHelp')}
          subtitle={figure ? t(networkKey(networkPeople, i18n.language), { count: networkPeople }) : undefined}
          variant="value"
          value={canHelp == null ? undefined : formatMoney(canHelp)}
          chevron={false}
          wrap
          onClick={() => setFigureOpen(true)}
          trailing={<IconInfo className="h-4 w-4 shrink-0 text-ink-subtle" />}
        />
        <Row
          title={t('profile.minimum')}
          guide="intention"
          subtitle={t('circle.start.intentionSub')}
          wrap
          variant="value"
          value={profile.monthlyBudget == null ? t('profile.stakeEmpty') : formatMoney(profile.monthlyBudget)}
          to="/me/stake"
        />
        <Row
          title={t('profile.collections')}
          subtitle={historyCounts ? [
            t('history.notifiedTab', { n: historyCounts.notified }),
            t('history.participationsTab', { n: historyCounts.participations }),
          ].join(' · ') : undefined}
          wrap
          variant="link"
          to="/me/history"
        />
      </Group>

      <Group title={t('settings.title')}>
        {isTelegramWebApp() ? null : (
          <div className="flex min-h-row flex-wrap items-center justify-between gap-2 px-4 py-2">
            <span className="text-body font-body text-ink">{t('nav.theme')}</span>
            <Segmented
              variant="inline"
              label={t('nav.theme')}
              value={mode}
              onChange={chooseTheme}
              options={[
                { value: 'system', label: t('common.themeAuto') },
                { value: 'light', label: t('common.themeLight') },
                { value: 'dark', label: t('common.themeDark') },
              ]}
            />
          </div>
        )}
        <div>
          <Row
            title={t('profile.notifications')}
            variant="value"
            value={notesValue}
            expanded={notesOpen}
            onClick={() => setNotesOpen((open) => !open)}
          />
          {notesOpen ? (
            <div className="border-t border-line-soft">
              <div className="flex min-h-row flex-wrap items-center justify-between gap-2 px-4 py-2">
                <span className="text-body font-body text-ink">{t('profile.notifyChannel')}</span>
                <Segmented
                  variant="inline"
                  label={t('settings.notifyChannelLabel')}
                  value={channel}
                  onChange={(next) => {
                    if (next !== channel && !updateChannel.isPending) updateChannel.mutate({ channel: next });
                  }}
                  options={[
                    { value: 'APP', label: t('settings.notifyChannelApp') },
                    { value: 'TELEGRAM', label: t('settings.notifyChannelTelegram'), disabled: !prefs.telegramLinked },
                  ]}
                />
              </div>
              <p className="px-4 pb-3 text-label font-semibold text-ink-muted">{channelHint}</p>
              <Row
                title={t('settings.notifyNewCollections')}
                variant="toggle"
                checked={newCollectionsOn}
                onCheckedChange={(enabled) => updateNewCollections.mutate({ enabled })}
              />
              <p className="px-4 pb-3 text-label font-semibold text-ink-muted">{t('settings.notifyNewCollectionsHint')}</p>
              <Row
                title={t('profile.notifyCycles')}
                variant="toggle"
                checked={cyclesOn}
                onCheckedChange={setCycles}
              />
              <p className="px-4 pb-3 text-label font-semibold text-ink-muted">{t('profile.notifyCyclesHint')}</p>
              <Row
                title={t('settings.sounds')}
                variant="toggle"
                checked={soundOn}
                onCheckedChange={(enabled) => updateSound.mutate({ soundEnabled: enabled })}
              />
              {push.isSupported ? (
                <Row
                  title={t('settings.push')}
                  variant="toggle"
                  checked={push.isSubscribed}
                  onCheckedChange={(enabled) => {
                    if (enabled) void push.subscribe();
                    else void push.unsubscribe();
                  }}
                />
              ) : null}
              <p className="border-t border-line-soft px-4 py-3 text-label font-semibold text-ink-muted">
                {t('settings.notifyMyEventsHint')}
              </p>
            </div>
          ) : null}
        </div>
        <Row
          title={t('profile.largeType')}
          variant="toggle"
          checked={(fontScale ?? prefs.fontScale) >= 1.1}
          onCheckedChange={(enabled) => {
            const scale = enabled ? 1.25 : 1;
            applyFontScale(scale);
            setFontScale(scale);
            saveDisplaySetting(utils.client, userId, 'fontScale', scale, refreshSettings);
          }}
        />
        <Row
          title={t('profile.graphAnimation')}
          subtitle={t(reduceMotion ? 'profile.graphAnimationReduced' : 'profile.graphAnimationHint')}
          variant="toggle"
          checked={graphAnimation && !reduceMotion}
          disabled={reduceMotion}
          onCheckedChange={setGraphAnimation}
          wrap
        />
        <Row title={t('settings.language')} variant="value" value={languageLabel} onClick={() => setLanguageOpen(true)} />
      </Group>

      <Group title={t('profile.more')}>
        <Row title={t('nav.help')} to="/me/help" variant="link" />
        {isInNativeApp() ? null : <Row title={t('getApp.row')} variant="link" onClick={() => setAppOpen(true)} />}
        <Row title={t('profile.about')} variant="link" onClick={() => setAboutOpen(true)} />
        <Row title={t('settings.logout')} variant="danger" onClick={() => setLogoutOpen(true)} />
      </Group>

      {isAdmin ? (
        <section>
          <div className="mb-1.5 mt-4 flex items-center gap-2 px-1">
            <h2 className="text-label font-bold text-ink-muted">{t('profile.adminsOnly')}</h2>
            <Pill tone="warm">{t('profile.adminBadge')}</Pill>
          </div>
          <Group>
            {me.data?.createdAt ? (
              <Row title={t('adminPerson.projectDay')} value={String(kyivDayCount(me.data.createdAt))} variant="value" chevron={false} />
            ) : null}
            <Row title={t('profile.broadcast')} to="/me/broadcast" variant="link" />
            <Row title={t('profile.statistics')} to="/me/stats" variant="link" />
            <Row
              title={t('adminNet.title')}
              subtitle={t('adminNet.sub')}
              to={WEB_ROUTES.ME_NETWORKS}
              state={{ networksFrom: 'profile' } satisfies NetworksOrigin}
              variant="link"
              wrap
            />
            <Row
              title={t('support.title')}
              to="/support"
              variant="link"
              trailing={supportCount > 0 ? <Pill tone="care">{String(supportCount)}</Pill> : undefined}
            />
          </Group>
        </section>
      ) : null}

      <NetFigureSheet open={figureOpen} onClose={() => setFigureOpen(false)} />
      <LanguageSheet open={languageOpen} onClose={() => setLanguageOpen(false)} />
      <AboutSheet open={aboutOpen} onClose={() => setAboutOpen(false)} />
      <GetAppSheet open={appOpen} onClose={() => setAppOpen(false)} />
      <LogoutSheet open={logoutOpen} onClose={() => setLogoutOpen(false)} onConfirm={signOut} email={profile.email} />
    </Screen>
  );
}
