import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui2/Button';
import { TelegramOffer } from '../onboarding/TelegramOffer';
import { NetworkPotential } from './NetworkPotential';

type StartCardProps = {
  /** An outgoing request already counts as the first person in progress. */
  waiting: boolean;
};

/**
 * A person with no connections yet: the network is only them. The potential scale with the dot at 0 and
 * the one step that starts the network. No money here.
 */
export function StartCard({ waiting }: StartCardProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <section className="rounded-xl bg-surface p-4 shadow-card">
      <p className="text-body-s font-semibold text-ink">{t('circle.growth.empty')}</p>
      <div className="mt-4">
        <NetworkPotential real={0} />
      </div>
      {waiting ? <p className="mt-3 text-label font-semibold text-ink-muted">{t('circle.start.step2Waiting')}</p> : null}
      <Button className="mt-4 w-full" data-guide="invite" onClick={() => navigate('/add')}>
        {t('circle.invite')}
      </Button>
      <TelegramOffer />
    </section>
  );
}
