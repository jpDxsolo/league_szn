import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { getAdminPath, type AdminTab } from '../../../config/navConfig';
import {
  isSectionError,
  type GmDashboardQueue,
  type GmDashboardQueueKey,
  type GmDashboardSection,
} from '../../../types/gmDashboard';
import DashboardPanel from './DashboardPanel';

/** The admin page that works each queue. Call-up considerations live on Progression. */
export const QUEUE_TABS: Record<GmDashboardQueueKey, AdminTab> = {
  factions: 'factions',
  tagTeams: 'tag-teams',
  transfers: 'transfers',
  storylineRequests: 'storyline-requests',
  gmInterference: 'gm-interference',
  rivalries: 'rivalries',
  videos: 'videos',
  considerations: 'progression',
};

export interface QueuesPanelProps {
  section: GmDashboardSection<GmDashboardQueue[]>;
}

/** Approval queues waiting on staff, each linked to the page that works it. */
export default function QueuesPanel({ section }: QueuesPanelProps) {
  const { t } = useTranslation();
  const failed = isSectionError(section);
  const queues = failed ? [] : section;
  const total = queues.reduce((sum, queue) => sum + (queue.count ?? 0), 0);

  const row = (queue: GmDashboardQueue) => {
    const label = t(`admin.gmDashboard.queues.labels.${queue.key}`);
    const muted = queue.count === 0 || queue.count === null;
    return (
      <li key={queue.key}>
        <Link
          to={getAdminPath(QUEUE_TABS[queue.key])}
          className={muted ? 'gmd-queue gmd-queue--muted' : 'gmd-queue'}
          title={queue.count === null ? t('admin.gmDashboard.queues.queueError') : undefined}
        >
          <span className="gmd-queue__label">{label}</span>
          <span className="gmd-queue__count">{queue.count ?? '—'}</span>
          <ChevronRight aria-hidden="true" size={16} />
        </Link>
      </li>
    );
  };

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.queues.title')}
      count={failed ? undefined : total}
      error={failed}
      isEmpty={queues.length === 0}
      emptyText={t('admin.gmDashboard.queues.empty')}
    >
      <ul className="gmd-list">{queues.map(row)}</ul>
    </DashboardPanel>
  );
}
