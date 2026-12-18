import { useTranslation } from 'react-i18next';
import { isSectionError, type GmDashboardQueue, type GmDashboardSection } from '../../../types/gmDashboard';
import DashboardPanel from './DashboardPanel';

export interface QueuesPanelProps {
  section: GmDashboardSection<GmDashboardQueue[]>;
}

/** Approval queues waiting on staff. */
export default function QueuesPanel({ section }: QueuesPanelProps) {
  const { t } = useTranslation();
  const failed = isSectionError(section);
  const queues = failed ? [] : section;
  const total = queues.reduce((sum, queue) => sum + (queue.count ?? 0), 0);

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.queues.title')}
      count={failed ? undefined : total}
      error={failed}
      isEmpty={queues.length === 0}
      emptyText={t('admin.gmDashboard.queues.empty')}
    />
  );
}
