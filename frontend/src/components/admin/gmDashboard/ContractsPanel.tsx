import { useTranslation } from 'react-i18next';
import { getAdminPath } from '../../../config/navConfig';
import { isSectionError, type GmDashboardContracts, type GmDashboardSection } from '../../../types/gmDashboard';
import DashboardPanel from './DashboardPanel';

export interface ContractsPanelProps {
  section: GmDashboardSection<GmDashboardContracts>;
}

/** Contracts that need the GM: counters, open offers, expiring and recently ended deals. */
export default function ContractsPanel({ section }: ContractsPanelProps) {
  const { t } = useTranslation();
  const failed = isSectionError(section);
  const contracts = failed ? null : section;
  const total = contracts
    ? contracts.waitingOnGm.length + contracts.waitingOnPlayer.length
      + contracts.expiringSoon.length + contracts.recentlyEnded.length
    : 0;

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.contracts.title')}
      count={contracts?.waitingOnGm.length}
      error={failed}
      isEmpty={total === 0}
      emptyText={t('admin.gmDashboard.contracts.empty')}
      viewAllTo={getAdminPath('contracts')}
      wide
    />
  );
}
