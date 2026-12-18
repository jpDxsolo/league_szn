import { getRepositories, type LeagueEvent, type Match } from '../../../lib/repositories';
import { FORMER_MEMBER, resolveBilledName } from '../../../lib/needsWrestler';
import { checkInRoster } from '../../events/checkInRoster';
import type { DashboardContext } from '../context';
import type { GmDashboardMatchDay, GmDashboardNextEvent, GmDashboardOverdueMatch } from '../types';

const NEXT_EVENT_STATUSES: readonly LeagueEvent['status'][] = ['upcoming', 'in-progress'];

async function overdueMatches(ctx: DashboardContext): Promise<GmDashboardOverdueMatch[]> {
  const { competition: { matches }, leagueOps: { events } } = getRepositories();
  const nowIso = ctx.now.toISOString();
  const [scheduled, playersById] = await Promise.all([matches.listByStatus('scheduled'), ctx.playersById()]);
  const overdue = scheduled
    .filter((match: Match) => match.date && match.date < nowIso)
    // Most recent first: last show's missing results matter more than old leftovers.
    .sort((a, b) => b.date.localeCompare(a.date));

  const eventIds = [...new Set(overdue.flatMap((match) => (match.eventId ? [match.eventId] : [])))];
  const found = await Promise.all(eventIds.map((eventId) => events.findById(eventId)));
  const eventNames = new Map<string, string>();
  found.forEach((event) => {
    if (event) eventNames.set(event.eventId, event.name);
  });

  return overdue.map((match) => {
    const eventName = match.eventId ? eventNames.get(match.eventId) : undefined;
    return {
      matchId: match.matchId,
      date: match.date,
      ...(match.matchType && { matchType: match.matchType }),
      participants: (match.participants ?? []).map((playerId) => ({
        playerId,
        name: resolveBilledName(undefined, playersById.get(playerId), FORMER_MEMBER),
      })),
      ...(match.eventId && { eventId: match.eventId }),
      ...(eventName && { eventName }),
    };
  });
}

/** The earliest upcoming or in-progress event dated today or later, with its check-in counts. */
async function nextEvent(ctx: DashboardContext): Promise<GmDashboardNextEvent | null> {
  const { leagueOps: { events } } = getRepositories();
  const today = ctx.now.toISOString().slice(0, 10);
  const candidates = (await Promise.all(NEXT_EVENT_STATUSES.map((status) => events.listByStatus(status))))
    .flat()
    .filter((event) => event.date && event.date.slice(0, 10) >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const event = candidates[0];
  if (!event) return null;

  const [checkIns, players] = await Promise.all([events.listCheckIns(event.eventId), ctx.players()]);
  const roster = checkInRoster(players, checkIns);
  return {
    eventId: event.eventId,
    name: event.name,
    date: event.date,
    checkInsLocked: event.checkInsLocked === true,
    available: roster.available.length,
    tentative: roster.tentative.length,
    unavailable: roster.unavailable.length,
    noResponse: roster.noResponse.length,
  };
}

/** Overdue scheduled matches and the next event's check-ins. */
export async function buildMatchDaySection(ctx: DashboardContext): Promise<GmDashboardMatchDay> {
  const [overdue, next] = await Promise.all([overdueMatches(ctx), nextEvent(ctx)]);
  return { overdue, nextEvent: next };
}
