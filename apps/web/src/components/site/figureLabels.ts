import { useTranslation } from 'react-i18next';
import { formatIsolatedMoney } from '../ui2/format';
import type { ChainFigureLabels, JoinFigureLabels, OrbitFigureLabels } from '../figures';

/** Translated labels for the explainer figures (how.figures in the locales). */
export function useFigureLabels() {
  const { t } = useTranslation();
  const arr = (key: string) => t(key, { returnObjects: true }) as unknown as string[];
  const amount = formatIsolatedMoney(300);
  const orbit: Partial<OrbitFigureLabels> = {
    you: t('how.figures.orbit.you'),
    pills: arr('how.figures.orbit.pills') as [string, string, string],
    aria: t('how.figures.orbit.aria'),
  };
  const chain: Partial<ChainFigureLabels> = {
    asker: t('how.figures.cast.author'),
    askerSub: t('how.figures.chain.askerSub', { amount }),
    mediator: t('how.figures.cast.mediator'),
    mediatorSub: t('how.figures.chain.mediatorSub'),
    you: t('how.figures.chain.you'),
    youSub: t('how.figures.chain.youSub'),
    amount,
    aria: t('how.figures.chain.aria'),
  };
  const join: Partial<JoinFigureLabels> = {
    newcomer: t('how.figures.cast.newcomer'),
    newcomerSub: arr('how.figures.join.newcomerSub') as [string, string],
    you: t('how.figures.join.you'),
    youSub: arr('how.figures.join.youSub') as [string, string],
    link: arr('how.figures.join.link') as [string, string],
    aria: t('how.figures.join.aria'),
  };
  return { orbit, chain, join };
}
