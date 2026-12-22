import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useGuide } from '../components/guide/store';
import { Group, Row } from '../components/ui2/Group';
import { Screen } from '../components/ui2/Screen';
import { COMMUNITY_URL } from '../components/profile/constants';
import { openExternal } from '../components/profile/openExternal';
import { useSmartBack } from '../components/profile/useSmartBack';

export function HelpPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const askGuide = useGuide((s) => s.ask);
  const back = useSmartBack(t('common.back'), '/me');
  return (
    <Screen title={t('nav.help')} back={back} width="column">
      <Group>
        <Row title={t('help.faq')} to="/me/help/faq" variant="link" />
        <Row title={t('help.assistant')} subtitle={t('help.assistantHint')} to="/me/help/assistant" variant="link" />
        <Row title={t('help.how')} to="/how" variant="link" />
        {/* The guide picks the route that fits the network now and starts on the home screen */}
        <Row
          title={t('guide.replay')}
          variant="link"
          onClick={() => {
            askGuide();
            navigate('/');
          }}
        />
        <Row title={t('help.community')} variant="link" onClick={() => openExternal(COMMUNITY_URL)} />
      </Group>
    </Screen>
  );
}
