import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { useDocumentTitle } from './hooks';
import { NetworkPicture } from './NetworkPicture';
import { SiteFooter } from './SiteFooter';
import { SiteHeader, type SiteSection } from './SiteHeader';
import './site.css';

/** Frame of every public page: header, content, footer on the light canvas (or dark by theme). */
export function SitePage({
  title,
  description,
  active,
  footer = true,
  picture = false,
  className,
  children,
}: {
  /** Document title. */
  title: string;
  /** Meta description for this page (landing, /how); restored on leave. */
  description?: string;
  active?: SiteSection;
  footer?: boolean;
  /** The network beside the first heading on a wide screen. */
  picture?: boolean;
  className?: string;
  children: ReactNode;
}) {
  useDocumentTitle(title, description);
  return (
    <div className={cn('site', className)}>
      <div className="site-wrap flex flex-1 flex-col">
        {picture ? <NetworkPicture /> : null}
        <SiteHeader active={active} />
        <main id="main" className="flex flex-1 flex-col">
          {children}
        </main>
        {footer ? <SiteFooter /> : null}
      </div>
    </div>
  );
}
