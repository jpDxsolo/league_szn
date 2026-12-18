import { useTranslation } from 'react-i18next';
import {
  isSectionError,
  type GmDashboardFreeAgent,
  type GmDashboardFreeAgents,
  type GmDashboardPlayer,
  type GmDashboardSection,
  type GmDashboardUnavailableReason,
} from '../../../types/gmDashboard';
import { formatMatchDate } from '../../../utils/dateUtils';
import { DISCIPLINE_STATUS_KEYS } from '../../discipline/disciplineStatus';
import Badge from '../../ui/Badge';
import Button from '../../ui/Button';
import { contractsViewPath } from '../contractsViews';
import DashboardPanel from './DashboardPanel';
import PlayerCell from './PlayerCell';

export interface FreeAgentsPanelProps {
  section: GmDashboardSection<GmDashboardFreeAgents>;
  /** Opens the offer composer for this player. */
  onOffer: (player: GmDashboardPlayer) => void;
}

const unavailableKey = (reason: GmDashboardUnavailableReason): string => (
  reason === 'injured' ? 'admin.gmDashboard.freeAgents.injured' : DISCIPLINE_STATUS_KEYS[reason]
);

/** Unsigned players who wrestled or checked in this season, ready for an offer. */
export default function FreeAgentsPanel({ section, onOffer }: FreeAgentsPanelProps) {
  const { t, i18n } = useTranslation();
  const failed = isSectionError(section);
  const players = failed ? [] : section.players;

  const row = (agent: GmDashboardFreeAgent) => {
    const record = agent.seasonRecord;
    const checkedInOnly = agent.reasons.includes('checkedIn') && !agent.reasons.includes('played');
    return (
      <li key={agent.player.playerId} className="gmd-row">
        <div className="gmd-row__main">
          <PlayerCell player={agent.player} />
          <span className="gmd-row__meta">
            <span className="gmd-record" title={t('admin.gmDashboard.freeAgents.recordTitle')}>
              {record ? `${record.wins}-${record.losses}-${record.draws}` : '—'}
            </span>
            <span>
              {agent.lastMatchDate
                ? t('admin.gmDashboard.freeAgents.lastMatch', { date: formatMatchDate(agent.lastMatchDate, i18n.language) })
                : t('admin.gmDashboard.freeAgents.noMatches')}
            </span>
            {checkedInOnly && <Badge tone="primary">{t('admin.gmDashboard.freeAgents.checkedIn')}</Badge>}
            {agent.unavailableReason && <Badge tone="loss">{t(unavailableKey(agent.unavailableReason))}</Badge>}
          </span>
        </div>
        <Button size="sm" variant="secondary" onClick={() => onOffer(agent.player)}>
          {t('admin.gmDashboard.freeAgents.offer')}
        </Button>
      </li>
    );
  };

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.freeAgents.title')}
      count={failed ? undefined : players.length}
      error={failed}
      isEmpty={players.length === 0}
      emptyText={t('admin.gmDashboard.freeAgents.empty')}
      viewAllTo={contractsViewPath('freeAgents')}
    >
      <ul className="gmd-list gmd-list--scroll">{players.map(row)}</ul>
    </DashboardPanel>
  );
}
