import { useTranslation } from 'react-i18next';
import { isSectionError, type GmDashboardSection, type GmDashboardUnavailable } from '../../../types/gmDashboard';
import DashboardPanel from './DashboardPanel';

export interface UnavailablePanelProps {
  section: GmDashboardSection<GmDashboardUnavailable>;
}

/** Injured and suspended players. */
export default function UnavailablePanel({ section }: UnavailablePanelProps) {
  const { t } = useTranslation();
  const failed = isSectionError(section);
  const count = failed ? 0 : (section.injured?.length ?? 0) + section.suspended.length;

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.unavailable.title')}
      count={failed ? undefined : count}
      error={failed}
      isEmpty={count === 0}
      emptyText={t('admin.gmDashboard.unavailable.empty')}
    />
  );
}
