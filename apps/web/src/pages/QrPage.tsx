import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LiveQr } from '../components/add/LiveQr';
import { ConfirmSheet } from '../components/add/ConfirmSheet';
import { announceJoin, sliceSize } from '../components/circle/joining';
import { EnableShakeButton } from '../components/shake/EnableShakeButton';
import { useBanner } from '../components/ui2/Banner';
import { Screen } from '../components/ui2/Screen';
import { refreshNetwork } from '../lib/refreshNetwork';
import { trpc } from '../lib/trpc';

const SCAN_WATCH_MS = 4_000;
const CLAIM_BATCH_SIZE = 60;

export function QrPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const banner = useBanner();
  const pending = useRef(new Set<string>());
  const [claimedIds, setClaimedIds] = useState<ReadonlySet<string>>(() => new Set());
  // People who read a code: each sent a request, confirmed here one at a time (or later from the feed)
  const [toConfirm, setToConfirm] = useState<Array<{ pendingId: string; name: string }>>([]);
  const [connected, setConnected] = useState(0);

  useEffect(() => {
    let stopped = false;
    let checking = false;
    const poll = async () => {
      if (checking || document.hidden || pending.current.size === 0) return;
      checking = true;
      try {
        const ids = [...pending.current];
        for (let i = 0; i < ids.length; i += CLAIM_BATCH_SIZE) {
          const settled = await utils.client.invite.liveClaims.query({ inviteIds: ids.slice(i, i + CLAIM_BATCH_SIZE) });
          if (stopped) return;
          const claims = settled.filter(({ id, claimed }) => pending.current.delete(id) && claimed);
          if (claims.length === 0) continue;
          setClaimedIds((previous) => new Set([...previous, ...claims.map(({ id }) => id)]));
          // A request to confirm; already connected (they had asked first and this confirmed it): announce
          const asks = claims.flatMap(({ person, pendingId }) => (person && pendingId ? [{ pendingId, name: person.name }] : []));
          if (asks.length) {
            setToConfirm((queue) => [...queue, ...asks.filter((a) => !queue.some((q) => q.pendingId === a.pendingId))]);
          }
          const joined = claims.filter(({ person, connected: done }) => person && done);
          if (joined.length) {
            setConnected((n) => n + joined.length);
            const before = sliceSize(utils);
            void refreshNetwork(utils);
            const person = joined.at(-1)!.person!;
            void announceJoin(utils, person, before);
            banner.show({ kicker: t('common.appName'), title: t('circle.join.title', { name: person.name }) });
          }
        }
      } catch {
        // Keep unsettled tokens and retry at the next poll.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => void poll(), SCAN_WATCH_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [utils, banner, t]);

  return (
    <Screen title={t('add.myQr')} back={{ label: t('nav.add'), to: '/add' }} width="column" fill>
      <LiveQr
        claimedIds={claimedIds}
        connected={connected}
        onIssued={(id) => pending.current.add(id)}
        onScan={() => navigate('/add/scan')}
        onDone={() => navigate('/add')}
      >
        <EnableShakeButton className="mt-2 w-full" />
      </LiveQr>
      <ConfirmSheet
        key={toConfirm[0]?.pendingId ?? 'none'}
        person={toConfirm[0] ?? null}
        via="qr"
        onConfirmed={() => setConnected((n) => n + 1)}
        onClose={() => setToConfirm((queue) => queue.slice(1))}
      />
    </Screen>
  );
}
