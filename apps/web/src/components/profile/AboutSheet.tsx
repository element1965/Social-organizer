import { useTranslation } from 'react-i18next';
import { Row } from '../ui2/Group';
import { Sheet } from '../ui2/Sheet';
import { GITHUB_URL } from './constants';
import { openExternal } from './openExternal';

/** "1.1.0 (20261225.d6f9c24)", written into the page by the build (vite.config.ts) and kept left-to-right. */
function appVersion(): string {
  const version = document.querySelector<HTMLMetaElement>('meta[name="app-version"]')?.content ?? '';
  return `\u2066${version}\u2069`;
}

export function AboutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Sheet open={open} onClose={onClose} title={t('profile.about')}>
      <div className="overflow-hidden rounded-lg bg-canvas">
        <Row title={t('profile.terms')} to="/terms" variant="link" />
        <Row title={t('profile.privacy')} to="/privacy" variant="link" />
        <Row title={t('profile.aboutVersion', { version: appVersion() })} />
        <Row title={t('profile.openSource')} variant="link" onClick={() => openExternal(GITHUB_URL)} />
      </div>
    </Sheet>
  );
}
