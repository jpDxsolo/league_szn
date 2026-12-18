import { useTranslation } from 'react-i18next';
import { getAdminPath } from '../../../config/navConfig';
import {
  isSectionError,
  type GmDashboardInjured,
  type GmDashboardSection,
  type GmDashboardSuspended,
  type GmDashboardUnavailable,
} from '../../../types/gmDashboard';
import { formatInstant } from '../../../utils/dateUtils';
import { formatReturnDate } from '../../../utils/injuryBooking';
import { DISCIPLINE_STATUS_KEYS, DISCIPLINE_STATUS_TONES } from '../../discipline/disciplineStatus';
import Badge from '../../ui/Badge';
import DashboardPanel, { DashboardSubsection } from './DashboardPanel';
import PlayerCell from './PlayerCell';

export interface UnavailablePanelProps {
  section: GmDashboardSection<GmDashboardUnavailable>;
}

/** Injured and suspended players: who can't be booked, and until when. */
export default function UnavailablePanel({ section }: UnavailablePanelProps) {
  const { t, i18n } = useTranslation();
  const failed = isSectionError(section);
  const unavailable = failed ? null : section;
  const count = unavailable ? (unavailable.injured?.length ?? 0) + unavailable.suspended.length : 0;

  const injuredRow = (injury: GmDashboardInjured) => (
    <li key={injury.injuryId} className={injury.pastReturnDate ? 'gmd-row gmd-row--urgent' : 'gmd-row'}>
      <div className="gmd-row__main">
        <PlayerCell player={injury.player} />
        <span className="gmd-row__meta">
          <span>{t(`injuryReport.severity.${injury.severity}`, { defaultValue: injury.severity })}</span>
          <span>{t('admin.gmDashboard.unavailable.returns', { date: formatReturnDate(injury.returnsAt, i18n.language) })}</span>
        </span>
      </div>
      {injury.pastReturnDate && <Badge tone="warning">{t('admin.gmDashboard.unavailable.pastReturn')}</Badge>}
    </li>
  );

  const suspensionEnd = (suspension: GmDashboardSuspended): string | null => {
    if (suspension.status === 'deactivated') {
      return suspension.deactivatedAt
        ? t('admin.gmDashboard.unavailable.deactivatedOn', { date: formatInstant(suspension.deactivatedAt, i18n.language) })
        : null;
    }
    const endsAt = suspension.status === 'cooldown' ? suspension.cooldownEndsAt : suspension.signupBlockedUntil;
    return endsAt ? t('admin.gmDashboard.unavailable.until', { date: formatInstant(endsAt, i18n.language) }) : null;
  };

  const suspendedRow = (suspension: GmDashboardSuspended) => {
    const end = suspensionEnd(suspension);
    return (
      <li key={suspension.player.playerId} className="gmd-row">
        <div className="gmd-row__main">
          <PlayerCell player={suspension.player} />
          <span className="gmd-row__meta">
            <Badge tone={DISCIPLINE_STATUS_TONES[suspension.status]}>{t(DISCIPLINE_STATUS_KEYS[suspension.status])}</Badge>
            {end && <span>{end}</span>}
            <span>{t('admin.gmDashboard.unavailable.strikes', { count: suspension.activeStrikeCount })}</span>
          </span>
        </div>
      </li>
    );
  };

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.unavailable.title')}
      count={unavailable ? count : undefined}
      error={failed}
      isEmpty={count === 0}
      emptyText={t('admin.gmDashboard.unavailable.empty')}
    >
      {unavailable?.injured !== undefined && (
        <DashboardSubsection
          title={t('admin.gmDashboard.unavailable.injured')}
          count={unavailable.injured.length}
          emptyText={t('admin.gmDashboard.unavailable.injuredEmpty')}
          viewAllTo={getAdminPath('injury-report')}
          viewAllLabel={t('admin.panel.tabs.injuryReport')}
          rows={unavailable.injured.map(injuredRow)}
        />
      )}
      {unavailable && (
        <DashboardSubsection
          title={t('admin.gmDashboard.unavailable.suspended')}
          count={unavailable.suspended.length}
          emptyText={t('admin.gmDashboard.unavailable.suspendedEmpty')}
          viewAllTo={getAdminPath('players')}
          viewAllLabel={t('admin.panel.tabs.managePlayers')}
          rows={unavailable.suspended.map(suspendedRow)}
        />
      )}
    </DashboardPanel>
  );
}
