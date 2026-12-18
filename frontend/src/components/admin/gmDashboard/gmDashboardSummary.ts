import { isSectionError, type GmDashboardResponse } from '../../../types/gmDashboard';

/** A count for the summary strip; null when its section failed to load. */
export type SummaryCount = number | null;

export interface GmDashboardSummary {
  /** Left out (undefined) while the economy feature is off. */
  waitingOnYou?: SummaryCount;
  expiring?: SummaryCount;
  unavailable: SummaryCount;
  queueItems: SummaryCount;
  overdue: SummaryCount;
}

/** The numbers across the top of the GM Dashboard. */
export function summarizeDashboard(data: GmDashboardResponse): GmDashboardSummary {
  const { contracts, unavailable, queues, matchDay } = data;
  const summary: GmDashboardSummary = {
    unavailable: isSectionError(unavailable)
      ? null
      : (unavailable.injured?.length ?? 0) + unavailable.suspended.length,
    // Queues that failed on their own are not counted; the panel shows a dash for them.
    queueItems: isSectionError(queues)
      ? null
      : queues.reduce((total, queue) => total + (queue.count ?? 0), 0),
    overdue: isSectionError(matchDay) ? null : matchDay.overdue.length,
  };
  if (contracts !== undefined) {
    summary.waitingOnYou = isSectionError(contracts) ? null : contracts.waitingOnGm.length;
    summary.expiring = isSectionError(contracts) ? null : contracts.expiringSoon.length;
  }
  return summary;
}
