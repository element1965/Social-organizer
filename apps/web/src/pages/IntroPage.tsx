import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { trpc } from '../lib/trpc';
import { useAuth } from '../hooks/useAuth';
import { AppLoader } from '../components/ui2/AppLoader';
import { useGuide } from '../components/guide/store';
import { isFirstRunPending, namePath, safePath } from '../components/onboarding/flow';

/**
 * /intro has no screen of its own any more: the guide on the real screens took the place of its pictures.
 * First run (?first=1 from the sign-in path; see components/onboarding/flow.ts): user.completeOnboarding, then the
 * name step (only when the account has no real name yet), carrying ?next=; the guide starts by itself on the home
 * screen. Any other visit (an old link) opens the home screen with the guide.
 */
export function IntroPage() {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const [params] = useSearchParams();
  const userId = useAuth((s) => s.userId);
  const me = trpc.user.me.useQuery();
  const complete = trpc.user.completeOnboarding.useMutation({ meta: { notifyOnError: false } });
  const left = useRef(false);

  // First run comes from the sign-in path, not from user.me (new accounts are created already "onboarded").
  // user.me only covers old accounts that never finished.
  const firstRun = params.get('first') === '1' || isFirstRunPending(userId) || (me.data ? !me.data.onboardingCompleted : me.isError ? false : null);

  useEffect(() => {
    if (firstRun === null || left.current) return;
    left.current = true;
    if (!firstRun) {
      useGuide.getState().ask();
      navigate('/', { replace: true });
      return;
    }
    // Not waited for: nothing here may hold a newcomer back
    complete.mutate();
    utils.user.me.setData(undefined, (old) => (old ? { ...old, onboardingCompleted: true } : old));
    navigate(namePath(safePath(params.get('next')), true), { replace: true });
  }, [firstRun, complete, utils, navigate, params]);

  return <AppLoader />;
}
