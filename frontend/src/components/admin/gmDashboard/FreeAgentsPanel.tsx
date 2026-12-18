import { useTranslation } from 'react-i18next';
import { getAdminPath } from '../../../config/navConfig';
import { isSectionError, type GmDashboardFreeAgents, type GmDashboardSection } from '../../../types/gmDashboard';
import DashboardPanel from './DashboardPanel';

export interface FreeAgentsPanelProps {
  section: GmDashboardSection<GmDashboardFreeAgents>;
}

/** Unsigned players who are active this season. */
export default function FreeAgentsPanel({ section }: FreeAgentsPanelProps) {
  const { t } = useTranslation();
  const failed = isSectionError(section);
  const players = failed ? [] : section.players;

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.freeAgents.title')}
      count={failed ? undefined : players.length}
      error={failed}
      isEmpty={players.length === 0}
      emptyText={t('admin.gmDashboard.freeAgents.empty')}
      viewAllTo={getAdminPath('contracts')}
    />
  );
}
