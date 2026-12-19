import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { getAdminPath } from '../../../config/navConfig';
import {
  isSectionError,
  type GmDashboardMatchDay,
  type GmDashboardNextEvent,
  type GmDashboardOverdueMatch,
  type GmDashboardSection,
} from '../../../types/gmDashboard';
import { formatCalendarDate, formatMatchDate } from '../../../utils/dateUtils';
import Badge from '../../ui/Badge';
import DashboardPanel, { DashboardSubsection } from './DashboardPanel';

export interface MatchDayPanelProps {
  section: GmDashboardSection<GmDashboardMatchDay>;
}

/** Event matches get their result on the event page; the rest on Standalone Matches. */
export function resultPath(match: GmDashboardOverdueMatch): string {
  return match.eventId ? `/events/${encodeURIComponent(match.eventId)}` : getAdminPath('standalone-matches');
}

const CHECK_IN_BUCKETS = ['available', 'tentative', 'unavailable', 'noResponse'] as const;

/** Overdue results and the next event's check-ins. */
export default function MatchDayPanel({ section }: MatchDayPanelProps) {
  const { t, i18n } = useTranslation();
  const failed = isSectionError(section);
  const matchDay = failed ? null : section;

  const overdueRow = (match: GmDashboardOverdueMatch) => {
    const participants = match.participants.length > 0
      ? match.participants.map((participant) => participant.name).join(' vs ')
      : t('admin.gmDashboard.matchDay.noParticipants');
    return (
      <li key={match.matchId} className="gmd-row">
        <div className="gmd-row__main">
          <span className="gmd-row__title">{participants}</span>
          <span className="gmd-row__meta">
            <span>{formatMatchDate(match.date, i18n.language)}</span>
            {match.eventName && <span>{match.eventName}</span>}
            {match.matchType && <span>{match.matchType}</span>}
          </span>
        </div>
        <Link className="gmd-panel__view-all" to={resultPath(match)}>
          {t('admin.gmDashboard.matchDay.recordResult')}
        </Link>
      </li>
    );
  };

  const nextEvent = (event: GmDashboardNextEvent) => (
    <div className="gmd-event">
      <div className="gmd-row__main">
        <Link to={`/events/${encodeURIComponent(event.eventId)}`} className="gmd-player">
          <span className="gmd-player__name">{event.name}</span>
        </Link>
        <span className="gmd-row__meta">
          <span>{formatCalendarDate(event.date, i18n.language)}</span>
          <Badge tone={event.checkInsLocked ? 'neutral' : 'win'}>
            {event.checkInsLocked ? t('admin.gmDashboard.matchDay.locked') : t('admin.gmDashboard.matchDay.open')}
          </Badge>
        </span>
      </div>
      <dl className="gmd-checkins">
        {CHECK_IN_BUCKETS.map((bucket) => (
          <div key={bucket} className="gmd-checkins__item" data-testid={`gmd-checkins-${bucket}`}>
            <dt>{t(`admin.gmDashboard.matchDay.checkIns.${bucket}`)}</dt>
            <dd>{event[bucket]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.matchDay.title')}
      count={matchDay?.overdue.length}
      error={failed}
    >
      {matchDay && (
        <>
          <DashboardSubsection
            title={t('admin.gmDashboard.matchDay.overdue')}
            count={matchDay.overdue.length}
            emptyText={t('admin.gmDashboard.matchDay.overdueEmpty')}
            rows={matchDay.overdue.map(overdueRow)}
            scroll
          />
          <section className="gmd-sub" aria-label={t('admin.gmDashboard.matchDay.nextEvent')}>
            <h3 className="gmd-sub__title">{t('admin.gmDashboard.matchDay.nextEvent')}</h3>
            {matchDay.nextEvent
              ? nextEvent(matchDay.nextEvent)
              : <p className="gmd-panel__empty">{t('admin.gmDashboard.matchDay.noEvent')}</p>}
          </section>
        </>
      )}
    </DashboardPanel>
  );
}
