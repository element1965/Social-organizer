import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { Capacitor } from '@capacitor/core';
import { Button, Card, Input } from '../components/ui2';
import { BackLink, BrandLine, OnboardingFrame, StepText } from '../components/onboarding/OnboardingFrame';
import { SignInFlow } from '../components/onboarding/SignInFlow';
import { CheckGlyph, StateTile, TextButton } from '../components/onboarding/states';
import { getLastLoginMethod, type LoginMethod } from '../hooks/useAuth';
import { inviteCodeFromInput, readPendingInvite } from '../components/onboarding/flow';

const METHOD_NAME: Record<LoginMethod, string> = { google: 'Google', apple: 'Apple', telegram: 'Telegram', email: 'e-mail' };

/**
 * Sign-in for new and existing people (screens.md §13, onboarding.html №2–4, auth.html): one screen, buttons by
 * device, e-mail last. The server decides whether the account is new; no password is needed (the password form
 * for old accounts opens only via /login?mode=password).
 * States carried in the URL: ?reason=expired (№21), ?error=cancelled|failed|account_exists (№11–13), ?deleted=1 (№24).
 */
export function LoginPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const redirect = params.get('redirect');
  const expired = params.get('reason') === 'expired';
  const last = getLastLoginMethod();

  if (params.get('deleted') === '1') return <AccountDeleted />;

  const methodName = last && last !== 'email' ? METHOD_NAME[last] : null;
  const viaEmail = last === 'email';

  return (
    <SignInFlow
      // The website's home is the landing page; inside the app there is nothing before sign-in
      top={
        Capacitor.isNativePlatform() ? (
          <BrandLine />
        ) : (
          <BackLink label={t('common.back')} to={redirect ? `/?redirect=${encodeURIComponent(redirect)}` : '/'} />
        )
      }
      redirect={redirect}
      last={last}
      hero={
        <>
          {expired ? (
            <StepText title={t('login.expiredTitle')}>
              {methodName ? (
                <Trans i18nKey="login.expiredTextLast" values={{ method: methodName }} components={{ b: <b /> }} />
              ) : viaEmail ? (
                <Trans i18nKey="login.expiredTextEmail" components={{ b: <b /> }} />
              ) : (
                t('login.expiredText')
              )}
            </StepText>
          ) : (
            <StepText title={t('login.title')}>
              {t('login.text')}
              {methodName || viaEmail ? (
                <>
                  {' '}
                  <Trans
                    i18nKey={viaEmail ? 'login.lastMethodEmail' : 'login.lastMethod'}
                    values={{ method: methodName }}
                    components={{ b: <b /> }}
                  />
                </>
              ) : null}
            </StepText>
          )}
          {/* Nobody to accept yet: the invitation may have come as a code (SO-24 п.1) */}
          {!redirect && !readPendingInvite() ? <InviteCodeEntry /> : null}
        </>
      }
    />
  );
}

/**
 * "I have an invitation code" (SO-24 п.1): for someone who installed the app without opening the link, or got
 * the code from a person in words. Takes the bare code, a personal address or a whole pasted link, and opens
 * the same invite page as the link does, so the request is created only there, after sign-in.
 */
function InviteCodeEntry() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [bad, setBad] = useState(false);

  if (!open) {
    return (
      <TextButton start tone="care" onClick={() => setOpen(true)}>
        {t('login.inviteCode')}
      </TextButton>
    );
  }
  return (
    <form
      className="mt-4 w-full"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const code = inviteCodeFromInput(value);
        if (!code) return setBad(true);
        navigate(`/invite/${encodeURIComponent(code)}`);
      }}
    >
      <Card>
        <Input
          id="invite-code"
          autoFocus
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          label={t('login.inviteCodeLabel')}
          placeholder={t('login.inviteCodePlaceholder')}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            if (bad) setBad(false);
          }}
          error={bad ? t('login.inviteCodeBad') : undefined}
        />
        <Button type="submit" className="mt-4 w-full" disabled={!value.trim()}>
          {t('login.inviteCodeOpen')}
        </Button>
      </Card>
    </form>
  );
}

/** №24: after user.delete, instead of a silent jump to the sign-in screen. */
function AccountDeleted() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <OnboardingFrame
      top={<BrandLine />}
      foot={
        <>
          <Button
            className="w-full"
            // The website's home is the landing page; inside the app there is nothing but sign-in
            onClick={() => navigate(Capacitor.isNativePlatform() ? '/login' : '/', { replace: true })}
          >
            {t('login.deletedHome')}
          </Button>
          <TextButton onClick={() => navigate('/login', { replace: true })}>{t('login.deletedNew')}</TextButton>
        </>
      }
    >
      <StateTile>
        <CheckGlyph />
      </StateTile>
      <StepText title={t('login.deletedTitle')}>{t('login.deletedText')}</StepText>
    </OnboardingFrame>
  );
}
