import { useTranslation } from 'react-i18next';
import { isSectionError, type GmDashboardMatchDay, type GmDashboardSection } from '../../../types/gmDashboard';
import DashboardPanel from './DashboardPanel';

export interface MatchDayPanelProps {
  section: GmDashboardSection<GmDashboardMatchDay>;
}

/** Overdue results and the next event's check-ins. */
export default function MatchDayPanel({ section }: MatchDayPanelProps) {
  const { t } = useTranslation();
  const failed = isSectionError(section);
  const matchDay = failed ? null : section;

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.matchDay.title')}
      count={matchDay?.overdue.length}
      error={failed}
      isEmpty={!matchDay || (matchDay.overdue.length === 0 && matchDay.nextEvent === null)}
      emptyText={t('admin.gmDashboard.matchDay.empty')}
    />
  );
}
