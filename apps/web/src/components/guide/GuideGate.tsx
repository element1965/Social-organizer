import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useGuideSeen, useResendGuideSeen } from './seen';
import { useGuide } from './store';

// Without its code (no connection) the app simply goes on without hints
const GuideRunner = lazy(() => import('./GuideRunner').catch(() => ({ default: () => null })));

/** The guide's own history entry: the same screen once more, so Back closes the guide and nothing else. */
export function isGuideEntry(state: unknown): boolean {
  return (state as { guide?: boolean } | null)?.guide === true;
}

const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

/** In the shell on every screen; loads the guide only for someone who has a route ahead or asked for it again. */
export function GuideGate() {
  const seen = useGuideSeen();
  useResendGuideSeen();
  const active = useGuide((s) => s.asked || s.run != null || s.closing);

  // Back (or Forward) through an entry the guide left behind goes straight past it
  const navigate = useNavigate();
  const navigation = useNavigationType();
  const { key, state } = useLocation();
  const last = useRef({ key, index: historyIndex() });
  useLayoutEffect(() => {
    if (last.current.key === key) return;
    const index = historyIndex();
    const back = index < last.current.index;
    last.current = { key, index };
    if (navigation === 'POP' && isGuideEntry(state) && !useGuide.getState().run) navigate(back ? -1 : 1);
  }, [key, state, navigation, navigate]);

  if (!active && (!seen || seen.joined)) return null;
  return <Suspense fallback={null}><GuideRunner /></Suspense>;
}
