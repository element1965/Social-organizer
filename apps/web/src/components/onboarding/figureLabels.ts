import { useTranslation } from 'react-i18next';
import type { NetFigureLabels } from '../figures';

/** NetFigure texts from the `intro.figure` locale section. */
export function useNetLabels(): Partial<NetFigureLabels> {
  const { t, i18n } = useTranslation();
  return {
    you: t('intro.figure.you'),
    asker: t('how.figures.cast.author'),
    amount: t('intro.figure.amount'),
    chatTitle: t('intro.figure.chatTitle'),
    rtl: i18n.dir() === 'rtl',
    aria: t('intro.figure.aria'),
  };
}
