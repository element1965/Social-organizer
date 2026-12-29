import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui2/Button';
import { Card } from '../components/ui2/Card';
import { Screen } from '../components/ui2/Screen';
import { ConfirmSheet } from '../components/add/ConfirmSheet';
import { LinkCard } from '../components/add/LinkCard';
import { RequestList } from '../components/add/RequestList';
import { SuggestList } from '../components/add/SuggestList';
import { QueryState } from '../components/profile/QueryState';
import { ShakeHint } from '../components/shake/ShakeHint';
import { trpc } from '../lib/trpc';

interface ConfirmPerson {
  pendingId: string;
  name: string;
}

export function AddPage() {
  const { t } = useTranslation();
  const me = trpc.user.me.useQuery();
  // A request through my link can arrive while this screen is open: the app-wide pulse re-reads the list
  const incoming = trpc.pending.incoming.useQuery();
  const connections = trpc.connection.list.useQuery();
  const [confirm, setConfirm] = useState<ConfirmPerson | null>(null);

  const pending = (incoming.data ?? []).map((item) => ({
    pendingId: item.id,
    name: item.fromUser.name,
    photoUrl: item.fromUser.photoUrl,
    at: new Date(item.createdAt),
  }));
  // Nicknames the person gave their acquaintances, for "through whom" in the suggestions
  const names = new Map((connections.data ?? []).map((item) => [item.userId, item.displayName || item.name]));

  return (
    <Screen width="column">
      <h1 className="pt-6 text-h1 font-extrabold text-ink">{t('nav.add')}</h1>
      {me.data ? (
        <LinkCard userId={me.data.id} name={me.data.name} />
      ) : me.isError ? (
        <Card className="mt-4">
          <QueryState isError error={me.error} onRetry={() => { void me.refetch(); }} />
        </Card>
      ) : (
        <Card className="mt-4" aria-busy="true">
          <div className="h-40 animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />
        </Card>
      )}
      {/* Only what needs an answer; the people already added are in People, by handshake */}
      {pending.length > 0 ? (
        <RequestList pending={pending} onConfirm={setConfirm} />
      ) : incoming.isError ? (
        <div className="mt-4">
          <p className="text-label font-semibold text-sos">{t('add.loadError')}</p>
          <Button className="mt-3" variant="secondary" onClick={() => { void incoming.refetch(); }}>
            {t('common.retry')}
          </Button>
        </div>
      ) : null}
      <ShakeHint className="mt-4" />
      <SuggestList className="mt-4" names={names} />
      <ConfirmSheet key={confirm?.pendingId ?? 'closed'} person={confirm} onClose={() => setConfirm(null)} />
    </Screen>
  );
}
