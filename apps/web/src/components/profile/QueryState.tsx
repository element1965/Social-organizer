import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKind } from '../../lib/errors';
import { Button } from '../ui2/Button';
import { EmptyState } from '../ui2/EmptyState';
import { Skeleton, type SkeletonShape } from '../ui2/Skeleton';

export function QueryState({
  isLoading,
  isError,
  error,
  onRetry,
  shape = 'rows',
  count,
  avatar,
  className = 'mt-3',
  children,
}: {
  isLoading?: boolean;
  isError?: boolean;
  /** The failure, to say why (no connection, too many attempts, the server) */
  error?: unknown;
  onRetry?: () => void;
  /** What the placeholder looks like: the shape of the content that will come */
  shape?: SkeletonShape | SkeletonShape[];
  count?: number;
  avatar?: boolean;
  /** Spacing of the placeholder, the same as the content it stands for */
  className?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  if (isLoading) {
    return <Skeleton variant={shape} count={count} avatar={avatar} className={className} />;
  }
  if (isError) {
    // Without the error object, the browser still knows whether it is offline
    const kind = error ? errorKind(error) : typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'server';
    const body = kind === 'offline' ? t('errors.offline') : kind === 'rateLimit' ? t('errors.rateLimit') : t('errors.server');
    return (
      <EmptyState
        variant="plain"
        title={t('errors.loadFailed')}
        body={body}
        action={onRetry ? (
          <Button variant="secondary" size="md" onClick={onRetry}>
            {t('common.retry')}
          </Button>
        ) : undefined}
      />
    );
  }
  return children;
}
