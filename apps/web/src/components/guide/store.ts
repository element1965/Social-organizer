import { create } from 'zustand';
import type { GuideRoute, StepKey } from './steps';

export type GuideRun = {
  route: GuideRoute;
  key: StepKey;
  /** Requests to connect that were already waiting when the person asked for the hints again: they do not stop them. */
  known: readonly string[];
};

type GuideState = {
  /** "Show the tips again" was tapped (Help, or an old /intro link): the run starts on the home screen. */
  asked: boolean;
  run: GuideRun | null;
  /** The overlay is fading out. */
  closing: boolean;
  ask: () => void;
};

/** The running guide. The Circle reads it to leave its own first-time hints for later. */
export const useGuide = create<GuideState>((set) => ({
  asked: false,
  run: null,
  closing: false,
  ask: () => set({ asked: true }),
}));
