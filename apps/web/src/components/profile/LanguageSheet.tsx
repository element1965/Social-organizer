import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { languageNames, type SupportedLanguage } from '@so/i18n/languages';
import { useAuth } from '../../hooks/useAuth';
import { trpc } from '../../lib/trpc';
import { saveLanguage as saveOnDevice } from '../../lib/i18n';
import { orderLanguages } from '../../lib/regionLanguages';
import { saveDisplaySetting } from '../../lib/pendingSettings';
import { cn } from '../../lib/utils';
import { Sheet } from '../ui2/Sheet';

/** The current UI language as one of ours (`en` for anything unknown). */
export function useCurrentLanguage(): SupportedLanguage {
  const { i18n } = useTranslation();
  const code = (i18n.resolvedLanguage || i18n.language || 'en').split('-')[0] as SupportedLanguage;
  return code in languageNames ? code : 'en';
}

/** Switches the language on this device, and on the account of whoever is signed in. */
export function usePickLanguage(): (code: SupportedLanguage) => void {
  const { i18n } = useTranslation();
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  const userId = useAuth((s) => s.userId);
  const utils = trpc.useUtils();
  // The language is a display preference of this device: it switches at once and stays when the account copy
  // cannot be saved. That save is quiet and serialised (lib/pendingSettings.ts); a failed one is sent again on
  // the next start or the next pick (the same language included).
  const saveLanguage = (code: SupportedLanguage) =>
    saveDisplaySetting(utils.client, userId, 'language', code, () => void utils.settings.get.invalidate());
  const current = useCurrentLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  return (code) => {
    saveOnDevice(code);
    if (code !== current) void i18n.changeLanguage(code);
    if (isAuthenticated) saveLanguage(code);
    // The picked language replaces the link's `?lang=`: a reload or the next sign-in step must not bring it back.
    // Only the query changes: the hash (`#faq`) and the history state stay.
    const params = new URLSearchParams(location.search);
    if (params.has('lang')) {
      params.delete('lang');
      const search = params.toString();
      navigate(
        { pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash },
        { replace: true, state: location.state },
      );
    }
  };
}

/**
 * Language picker for every surface (profile, public site, sign-in): a sheet on phones, a dialog on wide screens,
 * two columns of native names with the current one marked. The current language, the device's, those most used in
 * the region (lib/regionLanguages.ts), English and Ukrainian come first; the others follow by name. Signed-in users also get the choice saved on the server.
 */
export function LanguageSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const pickLanguage = usePickLanguage();
  const current = useCurrentLanguage();
  // Set when the sheet opens: the list must not jump while it closes after a pick
  const order = useMemo(
    () => orderLanguages(languageNames, current, navigator.languages ?? [navigator.language], Intl.DateTimeFormat().resolvedOptions().timeZone),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open],
  );

  const pick = (code: SupportedLanguage) => {
    onClose();
    pickLanguage(code);
  };

  return (
    <Sheet open={open} onClose={onClose} title={t('settings.language')} bodyClassName="max-h-[60dvh]">
      <div>
        {[order.near, order.rest].map((codes, index) => (
          <div
            key={index}
            className={cn(
              'grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-1 pb-1',
              index === 1 && 'mt-2 border-t border-line pt-3',
            )}
          >
            {codes.map((code) => {
              const selected = code === current;
              return (
                <button
                  key={code}
                  type="button"
                  lang={code}
                  aria-pressed={selected}
                  className={cn(
                    'so-focus flex min-h-12 items-center gap-2 rounded-md px-3 py-1.5 text-start text-body transition-colors',
                    selected ? 'bg-care-soft font-bold text-care' : 'font-semibold text-ink hover:bg-surface-2',
                  )}
                  onClick={() => pick(code)}
                >
                  <span dir="auto" className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {languageNames[code]}
                  </span>
                  {selected ? (
                    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5 flex-none" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
                      <path d="m5 12.5 4.5 4.5L19 7.5" />
                    </svg>
                  ) : (
                    <span className="flex-none text-caption font-bold uppercase text-ink-muted">{code}</span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </Sheet>
  );
}
