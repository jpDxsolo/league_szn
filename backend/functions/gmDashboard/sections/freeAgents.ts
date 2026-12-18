import { getRepositories, type LeagueEvent } from '../../../lib/repositories';
import { isFreeAgent } from '../../../lib/policies/contracts';
import {
  ACTIVE_FALLBACK_DAYS,
  activeFreeAgentReasons,
  unavailableReason,
  type CheckInSignal,
} from '../../../lib/policies/gmDashboard';
import { isPlayerVisible } from '../../../lib/needsWrestler';
import { lastMatchDates } from '../../../lib/lastMatchDates';
import { toDashboardPlayer, type DashboardContext } from '../context';
import type { GmDashboardFreeAgent, GmDashboardFreeAgents } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The events whose check-ins can make a player active: every event in the
 * active season, or with no season, events from the fallback window on (a
 * check-in made in the window can be for an event further ahead).
 */
async function candidateEvents(seasonId: string | null, now: Date): Promise<LeagueEvent[]> {
  const { leagueOps: { events } } = getRepositories();
  if (seasonId) return events.listBySeason(seasonId);
  const from = new Date(now.getTime() - ACTIVE_FALLBACK_DAYS * DAY_MS).toISOString();
  return (await events.list()).filter((event) => event.date >= from);
}

/** Check-ins per player, tagged with the event's season. */
async function checkInsByPlayer(events: readonly LeagueEvent[]): Promise<Map<string, CheckInSignal[]>> {
  const { leagueOps } = getRepositories();
  const perEvent = await Promise.all(events.map((event) => leagueOps.events.listCheckIns(event.eventId)));
  const byPlayer = new Map<string, CheckInSignal[]>();
  events.forEach((event, index) => {
    for (const checkIn of perEvent[index]) {
      const signals = byPlayer.get(checkIn.playerId) ?? [];
      signals.push({
        status: checkIn.status,
        checkedInAt: checkIn.checkedInAt,
        ...(event.seasonId && { seasonId: event.seasonId }),
      });
      byPlayer.set(checkIn.playerId, signals);
    }
  });
  return byPlayer;
}

/** Free agents who are active this season, by name (economy). */
export async function buildFreeAgentsSection(ctx: DashboardContext): Promise<GmDashboardFreeAgents> {
  const [players, activeSeason] = await Promise.all([ctx.players(), ctx.activeSeason()]);
  const seasonId = activeSeason?.seasonId ?? null;
  const candidates = players.filter((player) => isFreeAgent(player) && isPlayerVisible(player));

  const [standings, events, completedMatches] = await Promise.all([
    seasonId ? getRepositories().season.standings.listBySeason(seasonId) : [],
    candidateEvents(seasonId, ctx.now),
    ctx.completedMatches(),
  ]);
  const standingByPlayer = new Map(standings.map((row) => [row.playerId, row]));
  const checkIns = await checkInsByPlayer(events);
  const lastMatch = lastMatchDates(completedMatches, new Set(candidates.map((player) => player.playerId)));

  const rows: GmDashboardFreeAgent[] = [];
  for (const player of candidates) {
    const standing = standingByPlayer.get(player.playerId);
    const lastMatchDate = lastMatch.get(player.playerId);
    const reasons = activeFreeAgentReasons(player, {
      hasSeasonStanding: standing !== undefined,
      checkIns: checkIns.get(player.playerId) ?? [],
      ...(lastMatchDate && { lastMatchDate }),
    }, activeSeason, ctx.now);
    if (reasons.length === 0) continue;

    // With the injuries feature off an injury is not shown anywhere, so it is ignored here too.
    const reason = unavailableReason(ctx.features.injuries ? player : { ...player, currentInjury: undefined }, ctx.now);
    rows.push({
      player: toDashboardPlayer(player),
      ...(lastMatchDate && { lastMatchDate }),
      ...(standing && { seasonRecord: { wins: standing.wins ?? 0, losses: standing.losses ?? 0, draws: standing.draws ?? 0 } }),
      reasons,
      unavailableReason: reason,
    });
  }
  rows.sort((a, b) => a.player.name.localeCompare(b.player.name));
  return { seasonId, players: rows };
}
